//! Google Gemini `generateContent` dialect: the model travels in the URL path,
//! the key travels in a header, and text arrives as candidate parts.

use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{
    frame_error, normalize_base, strip_version_segment, token_count, AiTestResult, AiUsage,
    LineOutcome, ReplySink, run_model_list_request, run_test_request, send_checked_cancellable,
    stream_sse,
};
use crate::ai::config::AiModelProfile;
use crate::ai::prompt::{ChatMessage, ChatRole};
use crate::error::AppResult;

const TEST_PROMPT: &str = "Reply with OK";
const TEST_MAX_TOKENS: u32 = 8;

/// The Gemini host with no version segment, so `/v1beta` is appended exactly once.
fn api_root(base_url: &str) -> String {
    let base = strip_version_segment(base_url, "/v1beta");
    normalize_base(&base)
}

/// `{base}/v1beta/models/{model}:streamGenerateContent?alt=sse`.
///
/// `alt=sse` is what makes the response a frame stream instead of one buffered
/// JSON array; `model` is percent-encoded because it may carry a `models/`
/// prefix or a `:latest` suffix straight from the user.
pub(crate) fn build_stream_endpoint(base_url: &str, model: &str) -> String {
    format!(
        "{}/v1beta/models/{}:streamGenerateContent?alt=sse",
        api_root(base_url),
        model_path(model)
    )
}

pub(crate) fn build_generate_endpoint(base_url: &str, model: &str) -> String {
    format!("{}/v1beta/models/{}:generateContent", api_root(base_url), model_path(model))
}

pub(crate) fn build_models_endpoint(base_url: &str) -> String {
    format!("{}/v1beta/models", api_root(base_url))
}

/// Strips a `models/` prefix the user may have pasted from a docs page.
fn model_path(model: &str) -> String {
    let trimmed = model.trim().trim_start_matches("models/");
    encode_path_segment(trimmed)
}

fn encode_path_segment(segment: &str) -> String {
    segment
        .chars()
        .map(|character| match character {
            ':' => "%3A".to_string(),
            '/' => "%2F".to_string(),
            other => other.to_string(),
        })
        .collect()
}

fn base_headers(profile: &AiModelProfile) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    // Never appended to the query string: this header keeps the key out of any
    // URL that ends up in a log line or an error toast.
    if let Ok(value) = HeaderValue::from_str(profile.api_key.trim()) {
        headers.insert("x-goog-api-key", value);
    }
    headers
}

/// Builds the `systemInstruction` / `contents` / `generationConfig` body.
fn generate_body(
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    max_tokens: Option<u32>,
) -> Value {
    let mut system_parts: Vec<Value> = Vec::new();
    let mut contents: Vec<Value> = Vec::new();

    for message in messages {
        let text = message.content.trim();
        if text.is_empty() {
            continue;
        }
        if message.role == ChatRole::System {
            system_parts.push(json!({ "text": text }));
            continue;
        }
        // Gemini names the assistant side "model" and rejects two turns of the
        // same author in a row, which a retried follow-up can produce.
        let role = if message.role == ChatRole::Assistant {
            "model"
        } else {
            "user"
        };
        match contents.last_mut() {
            Some(last) if last["role"] == role => {
                last["parts"].as_array_mut().unwrap().push(json!({ "text": text }));
            }
            _ => contents.push(json!({ "role": role, "parts": [{ "text": text }] })),
        }
    }

    let mut body = json!({ "contents": contents });
    if !system_parts.is_empty() {
        body["systemInstruction"] = json!({ "parts": system_parts });
    }

    let mut config = serde_json::Map::new();
    if let Some(temperature) = profile.temperature {
        config.insert("temperature".into(), json!(temperature));
    }
    if let Some(max_tokens) = max_tokens {
        config.insert("maxOutputTokens".into(), json!(max_tokens));
    }
    if !config.is_empty() {
        body["generationConfig"] = Value::Object(config);
    }
    body
}

/// Interprets one `data:` payload of a streamed `generateContent` reply.
pub(crate) fn parse_stream_frame(data: &str, sink: &mut ReplySink<'_>) -> LineOutcome {
    let Ok(value) = serde_json::from_str::<Value>(data) else {
        return LineOutcome::Continue;
    };
    if let Some(error) = frame_error(&value) {
        return LineOutcome::Failed(error);
    }

    if let Some(usage) = value.get("usageMetadata") {
        sink.usage(AiUsage {
            prompt_tokens: token_count(usage, "promptTokenCount"),
            completion_tokens: token_count(usage, "candidatesTokenCount"),
        });
    }

    if let Some(parts) = value
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
    {
        for part in parts {
            // Gemini 2.5 thinking models emit parts with `thought: true` before
            // the actual answer; keep them out of commit messages and JSON.
            if part.get("thought").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            // A candidate can mix text parts with function-call parts; only the
            // text ones belong in the reply.
            if let Some(text) = part.get("text").and_then(Value::as_str) {
                sink.delta(text);
            }
        }
    }

    // A prompt blocked by a safety filter returns a candidate with no content
    // and no error, so the reason has to be surfaced here or the reply is empty.
    if let Some(reason) = value
        .pointer("/candidates/0/finishReason")
        .and_then(Value::as_str)
    {
        if matches!(reason, "SAFETY" | "RECITATION" | "PROHIBITED_CONTENT" | "BLOCKLIST") {
            return LineOutcome::Failed(crate::error::AppError::AiProviderError {
                status: 200,
                message: format!("Gemini blocked the reply ({reason})"),
            });
        }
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
    let request = client
        .post(build_stream_endpoint(&profile.base_url, &profile.model))
        .headers(base_headers(profile))
        .json(&generate_body(profile, messages, profile.max_tokens));
    let response = send_checked_cancellable(request, profile, cancel).await?;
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
        .post(build_generate_endpoint(&profile.base_url, &profile.model))
        .headers(base_headers(profile))
        .json(&generate_body(profile, &messages, Some(TEST_MAX_TOKENS)));
    run_test_request(request, profile, reply_text).await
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
            .get("models")
            .and_then(Value::as_array)
            .map(|models| {
                models
                    .iter()
                    .filter(|model| supports_generate_content(model))
                    .filter_map(|model| model.get("name").and_then(Value::as_str))
                    .map(|name| name.trim_start_matches("models/").to_string())
                    .collect()
            })
            .unwrap_or_default()
    })
    .await
}

/// Concatenates every non-thought text part of the first candidate.
fn reply_text(value: &Value) -> Option<String> {
    let parts = value
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)?;
    let text: String = parts
        .iter()
        .filter(|part| part.get("thought").and_then(Value::as_bool) != Some(true))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect();
    (!text.is_empty()).then_some(text)
}

fn supports_generate_content(model: &Value) -> bool {
    model
        .get("supportedGenerationMethods")
        .and_then(Value::as_array)
        .map(|methods| methods.iter().any(|method| method == "generateContent"))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> AiModelProfile {
        AiModelProfile {
            id: "gemini".into(),
            name: "Gemini".into(),
            provider: crate::ai::config::AiProviderKind::Gemini,
            base_url: "https://generativelanguage.googleapis.com".into(),
            model: "gemini-2.0-flash".into(),
            api_key: "AIza-test".into(),
            temperature: None,
            max_tokens: None,
            timeout_secs: None,
        }
    }

    #[test]
    fn gemini_parses_candidates_text_and_strips_models_prefix() {
        let recorder = crate::ai::providers::Recorder::default();
        let mut push = recorder.delta_callback();
        let mut sink = ReplySink::new(&mut push);

        let first = r#"{"candidates":[{"content":{"parts":[{"text":"internal reasoning","thought":true},{"text":"你好"}],"role":"model"}}]}"#;
        let second = r#"{"candidates":[{"content":{"parts":[{"text":"世界"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":3}}"#;
        for frame in [first, second] {
            assert!(matches!(parse_stream_frame(frame, &mut sink), LineOutcome::Continue));
        }
        assert_eq!(sink.text, "你好世界");
        assert_eq!(recorder.joined(), "你好世界");
        assert_eq!(
            reply_text(&serde_json::json!({
                "candidates": [{
                    "content": {
                        "parts": [
                            {"text": "hidden thought", "thought": true},
                            {"text": "OK", "thought": false}
                        ]
                    }
                }]
            })).as_deref(),
            Some("OK")
        );
        assert_eq!(sink.usage.prompt_tokens, Some(9));
        assert_eq!(sink.usage.completion_tokens, Some(3));

        // A blocked reply must not silently render as an empty result.
        assert!(matches!(
            parse_stream_frame(
                r#"{"candidates":[{"finishReason":"SAFETY"}]}"#,
                &mut sink
            ),
            LineOutcome::Failed(crate::error::AppError::AiProviderError { status: 200, .. })
        ));

        assert_eq!(
            build_stream_endpoint("https://generativelanguage.googleapis.com", "gemini-2.0-flash"),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse"
        );
        // A trailing slash, an existing /v1beta, and a pasted `models/` prefix
        // all have to normalize to one URL.
        assert_eq!(
            build_stream_endpoint("https://generativelanguage.googleapis.com/", "gemini-2.0-flash"),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            build_stream_endpoint("https://generativelanguage.googleapis.com/v1beta", "gemini-2.0-flash"),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            build_models_endpoint("https://generativelanguage.googleapis.com/v1beta"),
            "https://generativelanguage.googleapis.com/v1beta/models"
        );

        // The key belongs in the header, never in the URL.
        let stream_url = build_stream_endpoint(&profile().base_url, &profile().model);
        assert!(!stream_url.contains("AIza"), "key must not enter the URL");
        assert!(!stream_url.contains("key="), "key must not enter the query");

        let body = generate_body(
            &profile(),
            &[
                ChatMessage {
                    role: ChatRole::System,
                    content: "be terse".into(),
                },
                ChatMessage {
                    role: ChatRole::User,
                    content: "hi".into(),
                },
                ChatMessage {
                    role: ChatRole::Assistant,
                    content: "hello".into(),
                },
                ChatMessage {
                    role: ChatRole::User,
                    content: "again".into(),
                },
            ],
            Some(8),
        );
        assert_eq!(body["systemInstruction"]["parts"][0]["text"], "be terse");
        assert_eq!(body["contents"][0]["role"], "user");
        assert_eq!(body["contents"][1]["role"], "model");
        assert_eq!(body["contents"].as_array().unwrap().len(), 3);
        assert_eq!(body["generationConfig"]["maxOutputTokens"], 8);

        // Model listing keeps only generateContent models and drops the prefix.
        let listing = serde_json::json!({
            "models": [
                {"name": "models/gemini-2.0-flash", "supportedGenerationMethods": ["generateContent", "countTokens"]},
                {"name": "models/gemini-embedding-001", "supportedGenerationMethods": ["embedContent"]},
                {"name": "models/gemini-2.0-pro", "supportedGenerationMethods": ["generateContent"]}
            ]
        });
        let listed: Vec<String> = listing["models"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|model| supports_generate_content(model))
            .filter_map(|model| model["name"].as_str())
            .map(|name| name.trim_start_matches("models/").to_string())
            .collect();
        assert_eq!(listed, vec!["gemini-2.0-flash", "gemini-2.0-pro"]);
    }
}
