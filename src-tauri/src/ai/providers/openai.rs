//! OpenAI Chat Completions dialect, which most vendors clone — OpenAI itself,
//! DeepSeek, OpenRouter, Groq, Ollama and LM Studio all speak it verbatim.

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{
    frame_error, normalize_base, role_tag, run_model_list_request,
    run_test_request, send_checked_cancellable, stream_sse, token_count, AiTestResult, AiUsage,
    LineOutcome, ReplySink,
};
use crate::ai::config::AiModelProfile;
use crate::ai::prompt::{ChatMessage, ChatRole};
use crate::error::{AppError, AppResult};

/// The probe prompt for the Settings "Test" button: short enough that even a
/// 8-token cap completes it.
const TEST_PROMPT: &str = "Reply with OK";
const TEST_MAX_TOKENS: u32 = 8;

/// `{base}/chat/completions`, tolerating a trailing slash and a base URL that
/// already ends in `/v1` (the preset for OpenAI and DeepSeek both include it).
pub(crate) fn build_endpoint(base_url: &str) -> String {
    format!("{}/chat/completions", strip_chat_prefix(base_url))
}

fn strip_chat_prefix(base_url: &str) -> String {
    let base = normalize_base(base_url);
    let trimmed = base.strip_suffix("/chat/completions").unwrap_or(&base);
    trimmed.trim_end_matches('/').to_string()
}

pub(crate) fn build_models_endpoint(base_url: &str) -> String {
    format!("{}/models", strip_chat_prefix(base_url))
}

fn base_headers(profile: &AiModelProfile) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    // Local runtimes (Ollama, LM Studio) accept — and some reject — an empty
    // bearer token, so the header is only sent when there is a key.
    let key = profile.api_key.trim();
    if !key.is_empty() {
        if let Ok(value) = HeaderValue::from_str(&format!("Bearer {key}")) {
            headers.insert(AUTHORIZATION, value);
        }
    }
    headers
}

fn chat_body(
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    stream: bool,
    max_tokens: Option<u32>,
    include_stream_usage: bool,
) -> Value {
    let mut body = json!({
        "model": profile.model,
        "messages": messages
            .iter()
            .map(|message| json!({
                "role": role_tag(&message.role),
                "content": message.content,
            }))
            .collect::<Vec<Value>>(),
        "stream": stream,
    });
    if let Some(max_tokens) = max_tokens {
        body["max_tokens"] = json!(max_tokens);
    }
    if let Some(temperature) = profile.temperature {
        body["temperature"] = json!(temperature);
    }
    // Streaming usage is opt-in on the OpenAI protocol; without this the final
    // chunk carries no token counts at all.
    if stream && include_stream_usage {
        body["stream_options"] = json!({ "include_usage": true });
    }
    body
}

fn stream_request(
    client: &reqwest::Client,
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    include_stream_usage: bool,
) -> reqwest::RequestBuilder {
    client
        .post(build_endpoint(&profile.base_url))
        .headers(base_headers(profile))
        .json(&chat_body(
            profile,
            messages,
            true,
            profile.max_tokens,
            include_stream_usage,
        ))
}

/// Interprets one `data:` payload of a streamed chat completion.
pub(crate) fn parse_stream_frame(data: &str, sink: &mut ReplySink<'_>) -> LineOutcome {
    if data.trim() == "[DONE]" {
        return LineOutcome::Done;
    }
    let Ok(value) = serde_json::from_str::<Value>(data) else {
        // A keep-alive or a vendor-specific frame must not abort a good reply.
        return LineOutcome::Continue;
    };
    if let Some(error) = frame_error(&value) {
        return LineOutcome::Failed(error);
    }

    if let Some(usage) = usage_from(&value) {
        sink.usage(usage);
    }
    // `reasoning_content` (DeepSeek R1 and friends) is deliberately not read:
    // the thinking must never leak into a commit message.
    if let Some(delta) = value
        .pointer("/choices/0/delta/content")
        .and_then(Value::as_str)
    {
        sink.delta(delta);
    }
    LineOutcome::Continue
}

fn usage_from(value: &Value) -> Option<AiUsage> {
    let usage = value.get("usage").filter(|usage| usage.is_object())?;
    Some(AiUsage {
        prompt_tokens: token_count(usage, "prompt_tokens"),
        completion_tokens: token_count(usage, "completion_tokens"),
    })
}

fn should_retry_without_stream_options(error: &AppError) -> bool {
    matches!(
        error,
        AppError::AiProviderError { status: 400 | 422, message }
            if message.to_ascii_lowercase().contains("stream_options")
                || message.to_ascii_lowercase().contains("unrecognized request argument")
    )
}

pub(crate) async fn stream_chat(
    client: &reqwest::Client,
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    cancel: &CancellationToken,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> AppResult<(String, AiUsage)> {
    let response = match send_checked_cancellable(
        stream_request(client, profile, messages, true),
        profile,
        cancel,
    )
    .await
    {
        Ok(response) => response,
        Err(error) if should_retry_without_stream_options(&error) => {
            send_checked_cancellable(stream_request(client, profile, messages, false), profile, cancel)
                .await?
        }
        Err(error) => return Err(error),
    };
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
        .post(build_endpoint(&profile.base_url))
        .headers(base_headers(profile))
        .json(&chat_body(profile, &messages, false, Some(TEST_MAX_TOKENS), false));
    run_test_request(request, profile, |value| {
        value
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .map(str::to_string)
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
    use super::super::parse_sse_data;
    use super::*;

    fn profile(base_url: &str) -> AiModelProfile {
        AiModelProfile {
            id: "openai".into(),
            name: "OpenAI".into(),
            provider: crate::ai::config::AiProviderKind::OpenaiCompatible,
            base_url: base_url.into(),
            model: "gpt-4o-mini".into(),
            api_key: "sk-test".into(),
            temperature: None,
            max_tokens: None,
            timeout_secs: None,
        }
    }

    #[test]
    fn openai_parses_stream_delta_and_ignores_done() {
        let data = r#"{"choices":[{"delta":{"content":"hi"}}]}"#;
        assert_eq!(parse_sse_data(&format!("data: {data}")), Some(data));
        assert_eq!(parse_sse_data("event: ping"), None);
        assert_eq!(parse_sse_data(": keep-alive"), None);
        assert_eq!(parse_sse_data("data:"), None);

        let thinking = r#"{"choices":[{"delta":{"reasoning_content":"let me think"}}]}"#;
        let second = r#"{"choices":[{"delta":{"content":" there"}}]}"#;
        let usage = r#"{"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4}}"#;

        let recorder = crate::ai::providers::Recorder::default();
        let mut push = recorder.delta_callback();
        let mut sink = ReplySink::new(&mut push);
        for frame in [data, thinking, second, usage] {
            assert!(matches!(
                parse_stream_frame(frame, &mut sink),
                LineOutcome::Continue
            ));
        }
        assert_eq!(sink.text, "hi there");
        // Every delta reached the UI as it arrived, not just the final total,
        // and the reasoning frame was never forwarded.
        assert_eq!(recorder.joined(), "hi there");
        assert_eq!(
            sink.usage,
            AiUsage {
                prompt_tokens: Some(11),
                completion_tokens: Some(4),
            }
        );
        // `[DONE]` terminates the loop instead of parsing as JSON.
        assert!(matches!(
            parse_stream_frame("[DONE]", &mut sink),
            LineOutcome::Done
        ));
        assert_eq!(sink.text, "hi there");

        assert_eq!(build_endpoint("https://api.deepseek.com/v1/"), "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(build_endpoint("https://api.deepseek.com/v1"), "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(build_endpoint("http://127.0.0.1:11434/v1/"), "http://127.0.0.1:11434/v1/chat/completions");
        assert_eq!(
            build_endpoint("https://api.deepseek.com/v1/chat/completions"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(build_models_endpoint("https://api.openai.com/v1/"), "https://api.openai.com/v1/models");

        let body = chat_body(&profile("https://api.openai.com/v1"), &[], true, None, true);
        assert_eq!(body["model"], "gpt-4o-mini");
        assert_eq!(body["stream"], true);
        assert_eq!(body["stream_options"]["include_usage"], true);
        assert!(body.get("temperature").is_none(), "unset temperature is omitted");
        assert!(body.get("max_tokens").is_none(), "unset max_tokens is omitted for reasoning models");
        assert!(should_retry_without_stream_options(&AppError::AiProviderError {
            status: 400,
            message: "Extra inputs are not permitted: stream_options".into(),
        }));
    }
}
