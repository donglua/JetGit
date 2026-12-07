//! Anthropic Messages dialect: a hoisted `system` field, `x-api-key` auth and a
//! frame-per-delta event stream.

use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{
    frame_error, run_model_list_request, run_test_request, send_checked_cancellable,
    strip_version_segment, stream_sse, token_count, AiTestResult, AiUsage, LineOutcome, ReplySink,
};
use crate::ai::config::AiModelProfile;
use crate::ai::prompt::{ChatMessage, ChatRole};
use crate::error::AppResult;

const ANTHROPIC_VERSION: &str = "2023-06-01";
const TEST_PROMPT: &str = "Reply with OK";
/// Anthropic rejects a `max_tokens` below 1 but treats 8 as a normal cap.
const TEST_MAX_TOKENS: u32 = 8;
/// Used when the profile sets none: the Messages API has no default of its own,
/// and structured review JSON can exceed 2048 tokens on multi-file diffs.
const DEFAULT_MAX_TOKENS: u32 = 4096;

/// `{base}/v1/messages`, de-duplicating a base URL that already ends in `/v1`
/// (the Anthropic preset stops at the host, so both forms reach users).
pub(crate) fn build_messages_endpoint(base_url: &str) -> String {
    format!("{}/v1/messages", messages_root(base_url))
}

pub(crate) fn build_models_endpoint(base_url: &str) -> String {
    format!("{}/v1/models", messages_root(base_url))
}

fn messages_root(base_url: &str) -> String {
    let base = strip_version_segment(base_url, "/v1");
    base.strip_suffix("/v1/messages")
        .map(|rest| rest.trim_end_matches('/').to_string())
        .unwrap_or(base)
}

fn base_headers(profile: &AiModelProfile) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert("anthropic-version", HeaderValue::from_static(ANTHROPIC_VERSION));
    if let Ok(value) = HeaderValue::from_str(profile.api_key.trim()) {
        headers.insert("x-api-key", value);
    }
    headers
}

/// Splits a conversation into the top-level `system` string Anthropic requires
/// and the alternating `user`/`assistant` turns it accepts.
fn split_system(messages: &[ChatMessage]) -> (Option<String>, Vec<Value>) {
    let mut system_parts: Vec<&str> = Vec::new();
    let mut turns: Vec<Value> = Vec::new();

    for message in messages {
        let content = message.content.trim();
        if content.is_empty() {
            continue;
        }
        if message.role == ChatRole::System {
            system_parts.push(content);
            continue;
        }
        let role = if message.role == ChatRole::Assistant {
            "assistant"
        } else {
            "user"
        };
        // Consecutive same-role turns are rejected outright, and the follow-up
        // conversation can produce them after a failed turn is retried.
        match turns.last_mut() {
            Some(last) if last["role"] == role => {
                let merged = format!(
                    "{}\n\n{}",
                    last["content"].as_str().unwrap_or_default(),
                    content
                );
                last["content"] = json!(merged);
            }
            _ => turns.push(json!({ "role": role, "content": content })),
        }
    }

    // The API needs at least one turn, and the first must come from the user.
    if turns.first().map(|turn| turn["role"] == "user") != Some(true) {
        turns.insert(0, json!({ "role": "user", "content": "(continue)" }));
    }

    let system = (!system_parts.is_empty()).then(|| system_parts.join("\n\n"));
    (system, turns)
}

fn messages_body(
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    stream: bool,
    max_tokens: u32,
) -> Value {
    let (system, turns) = split_system(messages);
    let mut body = json!({
        "model": profile.model,
        "messages": turns,
        "max_tokens": max_tokens,
        "stream": stream,
    });
    if let Some(system) = system {
        body["system"] = json!(system);
    }
    if let Some(temperature) = profile.temperature {
        body["temperature"] = json!(temperature);
    }
    body
}

fn stream_request(
    client: &reqwest::Client,
    profile: &AiModelProfile,
    messages: &[ChatMessage],
) -> reqwest::RequestBuilder {
    client
        .post(build_messages_endpoint(&profile.base_url))
        .headers(base_headers(profile))
        .json(&messages_body(
            profile,
            messages,
            true,
            profile.max_tokens.unwrap_or(DEFAULT_MAX_TOKENS),
        ))
}

/// Interprets one `data:` payload of a streamed Messages reply.
pub(crate) fn parse_stream_frame(data: &str, sink: &mut ReplySink<'_>) -> LineOutcome {
    let Ok(value) = serde_json::from_str::<Value>(data) else {
        return LineOutcome::Continue;
    };
    if let Some(error) = frame_error(&value) {
        return LineOutcome::Failed(error);
    }

    match value.get("type").and_then(Value::as_str) {
        // Input tokens are reported once, at the start of the message.
        Some("message_start") => {
            if let Some(usage) = value.pointer("/message/usage") {
                sink.usage(AiUsage {
                    prompt_tokens: token_count(usage, "input_tokens"),
                    completion_tokens: token_count(usage, "output_tokens"),
                });
            }
        }
        // Output tokens arrive cumulatively, so the last value wins.
        Some("message_delta") => {
            if let Some(usage) = value.get("usage") {
                sink.usage(AiUsage {
                    prompt_tokens: token_count(usage, "input_tokens"),
                    completion_tokens: token_count(usage, "output_tokens"),
                });
            }
        }
        Some("content_block_delta") => {
            let delta = value.get("delta");
            // `thinking_delta` and `input_json_delta` share this event type and
            // must not reach the reply text.
            if delta.and_then(|delta| delta.get("type")).and_then(Value::as_str)
                == Some("text_delta")
            {
                if let Some(text) = delta.and_then(|delta| delta.get("text")).and_then(Value::as_str) {
                    sink.delta(text);
                }
            }
        }
        Some("error") => {
            let message = value
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("Provider reported an error mid-stream");
            return LineOutcome::Failed(crate::error::AppError::AiProviderError {
                status: 0,
                message: message.to_string(),
            });
        }
        Some("message_stop") => return LineOutcome::Done,
        _ => {}
    }
    LineOutcome::Continue
}

pub(crate) async fn stream_chat(
    client: &reqwest::Client,
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    cancel: &CancellationToken,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> AppResult<(String, AiUsage)> {
    let response = send_checked_cancellable(stream_request(client, profile, messages), profile, cancel).await?;
    stream_sse(response, profile, cancel, on_delta, parse_stream_frame).await
}

pub(crate) async fn test_connection(
    client: &reqwest::Client,
    profile: &AiModelProfile,
) -> AppResult<AiTestResult> {
    let messages = vec![ChatMessage {
        role: ChatRole::User,
        content: TEST_PROMPT.to_string(),
    }];
    let request = client
        .post(build_messages_endpoint(&profile.base_url))
        .headers(base_headers(profile))
        .json(&messages_body(profile, &messages, false, TEST_MAX_TOKENS));
    run_test_request(request, profile, |value| {
        value
            .get("content")
            .and_then(Value::as_array)
            .and_then(|blocks| {
                blocks
                    .iter()
                    .find(|block| block["type"] == "text")
                    .and_then(|block| block["text"].as_str())
                    .map(str::to_string)
            })
    })
    .await
}

pub(crate) async fn list_models(
    client: &reqwest::Client,
    profile: &AiModelProfile,
) -> AppResult<Vec<String>> {
    let request = client
        .get(build_models_endpoint(&profile.base_url))
        .headers(base_headers(profile));
    run_model_list_request(request, profile, |value| {
        value
            .get("data")
            .and_then(Value::as_array)
            .map(|data| {
                data.iter()
                    .filter_map(|model| model.get("id").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(base_url: &str) -> AiModelProfile {
        AiModelProfile {
            id: "anthropic".into(),
            name: "Anthropic".into(),
            provider: crate::ai::config::AiProviderKind::Anthropic,
            base_url: base_url.into(),
            model: "claude-sonnet-4-5".into(),
            api_key: "sk-ant-test".into(),
            temperature: None,
            max_tokens: None,
            timeout_secs: None,
        }
    }

    fn message(role: ChatRole, content: &str) -> ChatMessage {
        ChatMessage {
            role,
            content: content.into(),
        }
    }

    #[test]
    fn anthropic_parses_content_block_delta_and_usage() {
        let recorder = crate::ai::providers::Recorder::default();
        let mut push = recorder.delta_callback();
        let mut sink = ReplySink::new(&mut push);

        let start = r#"{"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1}}}"#;
        assert!(matches!(parse_stream_frame(start, &mut sink), LineOutcome::Continue));
        assert_eq!(sink.usage.prompt_tokens, Some(25));

        let first = r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}"#;
        let second = r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":", world"}}"#;
        let thinking = r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}"#;
        for frame in [first, thinking, second] {
            assert!(matches!(parse_stream_frame(frame, &mut sink), LineOutcome::Continue));
        }
        assert_eq!(sink.text, "Hello, world");
        assert_eq!(recorder.joined(), "Hello, world");

        let delta = r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}"#;
        assert!(matches!(parse_stream_frame(delta, &mut sink), LineOutcome::Continue));
        // The cumulative output count replaces the placeholder from message_start,
        // and the input count it did not repeat is kept.
        assert_eq!(sink.usage.prompt_tokens, Some(25));
        assert_eq!(sink.usage.completion_tokens, Some(12));

        assert!(matches!(
            parse_stream_frame(r#"{"type":"message_stop"}"#, &mut sink),
            LineOutcome::Done
        ));

        assert_eq!(
            build_messages_endpoint("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_messages_endpoint("https://api.anthropic.com/"),
            "https://api.anthropic.com/v1/messages"
        );
        // A base URL that already ends in /v1 must not become /v1/v1/messages.
        assert_eq!(
            build_messages_endpoint("https://api.anthropic.com/v1"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_messages_endpoint("https://api.anthropic.com/v1/"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_models_endpoint("https://api.anthropic.com/v1"),
            "https://api.anthropic.com/v1/models"
        );

        // System prompts are hoisted out of the turn list, as the API requires.
        let body = messages_body(
            &profile("https://api.anthropic.com"),
            &[
                message(ChatRole::System, "be terse"),
                message(ChatRole::User, "hi"),
            ],
            true,
            2048,
        );
        assert_eq!(body["system"], "be terse");
        assert_eq!(body["messages"].as_array().unwrap().len(), 1);
        assert_eq!(body["messages"][0]["role"], "user");
        assert_eq!(body["stream"], true);
        assert_eq!(body["max_tokens"], 2048);
        assert!(
            messages_body(&profile("https://api.anthropic.com"), &[
                message(ChatRole::User, "hi"),
            ], true, 2048)
            .get("system")
            .is_none(),
            "no system key when there is no system message"
        );
    }
}
