//! Protocol adapters for the three supported LLM wire formats.
//!
//! The dialects differ only in request shape and frame payloads, so everything
//! around them is shared: one bounded request helper, one UTF-8-safe SSE line
//! splitter, one error classifier. That keeps the Stop button, the timeout and
//! the error toasts identical no matter which provider is configured.

pub(crate) mod anthropic;
pub(crate) mod gemini;
pub(crate) mod openai;

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::ai::config::{AiModelProfile, AiProviderKind};
use crate::ai::prompt::{ChatMessage, ChatRole};
use crate::error::{AppError, AppResult};

/// Token accounting reported for one reply. Both halves are optional because
/// providers report usage unevenly — Anthropic splits it across two frames and
/// local runtimes usually send none at all.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsage {
    pub prompt_tokens: Option<u32>,
    pub completion_tokens: Option<u32>,
}

impl AiUsage {
    /// Merges usage from another frame. A frame that carries only one half must
    /// not erase the half an earlier frame already reported.
    pub(crate) fn merge(&mut self, other: AiUsage) {
        if other.prompt_tokens.is_some() {
            self.prompt_tokens = other.prompt_tokens;
        }
        if other.completion_tokens.is_some() {
            self.completion_tokens = other.completion_tokens;
        }
    }
}

/// Result of the Settings "Test" button.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub message: String,
}

/// Splits a byte stream into text lines without ever decoding half a character.
///
/// A chunk boundary can fall inside a multi-byte UTF-8 sequence; decoding such a
/// chunk directly is what produces `�` in streamed Chinese replies. Lines are
/// therefore cut on the raw `\n` byte — which never appears inside a multi-byte
/// sequence — and only a complete line is decoded.
#[derive(Debug, Default)]
pub struct SseLineParser {
    buffer: Vec<u8>,
}

impl SseLineParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends a chunk, returning every line it completed.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(chunk);

        let mut lines = Vec::new();
        let mut consumed = 0;
        while let Some(offset) = self.buffer[consumed..]
            .iter()
            .position(|byte| *byte == b'\n')
        {
            let end = consumed + offset;
            lines.push(decode_line(&self.buffer[consumed..end]));
            consumed = end + 1;
        }
        if consumed > 0 {
            self.buffer.drain(..consumed);
        }
        lines
    }

    /// Returns the trailing line left over at end of stream, if it carries text.
    pub fn finish(&mut self) -> Option<String> {
        if self.buffer.is_empty() {
            return None;
        }
        let line = decode_line(&self.buffer);
        self.buffer.clear();
        (!line.trim().is_empty()).then_some(line)
    }
}

fn decode_line(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .trim_end_matches('\r')
        .to_string()
}

/// Collects streamed fragments while forwarding each one to the UI.
pub(crate) struct ReplySink<'a> {
    pub(crate) text: String,
    pub(crate) usage: AiUsage,
    pub(crate) on_delta: &'a mut (dyn FnMut(&str) + Send),
}

impl<'a> ReplySink<'a> {
    pub(crate) fn new(on_delta: &'a mut (dyn FnMut(&str) + Send)) -> Self {
        Self {
            text: String::new(),
            usage: AiUsage::default(),
            on_delta,
        }
    }

    pub(crate) fn delta(&mut self, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.text.push_str(delta);
        (self.on_delta)(delta);
    }

    pub(crate) fn usage(&mut self, usage: AiUsage) {
        self.usage.merge(usage);
    }
}

/// What one stream frame asks the shared reader to do next.
pub(crate) enum LineOutcome {
    Continue,
    Done,
    Failed(AppError),
}

/// Per-protocol frame interpreter: `data` is the payload after `data: `.
pub(crate) type LineHandler = fn(&str, &mut ReplySink<'_>) -> LineOutcome;

fn handle_line(line: &str, handler: LineHandler, sink: &mut ReplySink<'_>) -> LineOutcome {
    match parse_sse_data(line) {
        Some(data) => handler(data, sink),
        None => LineOutcome::Continue,
    }
}

/// Extracts the payload of an SSE `data:` line. Comments (`:` keep-alives) and
/// `event:` lines yield nothing; trimming is safe because a JSON payload never
/// starts or ends with significant whitespace.
pub(crate) fn parse_sse_data(line: &str) -> Option<&str> {
    let rest = line.trim_start().strip_prefix("data:")?;
    let data = rest.strip_prefix(' ').unwrap_or(rest).trim();
    (!data.is_empty()).then_some(data)
}

/// How long one provider exchange may take. A stream re-arms this budget on
/// every arriving chunk: a long reply legitimately outlives any fixed window,
/// while a stalled stream must not leave the panel spinning forever.
pub(crate) fn request_budget(profile: &AiModelProfile) -> Duration {
    Duration::from_secs(profile.timeout_secs.unwrap_or(60).max(1))
}

fn timeout_error(profile: &AiModelProfile, waiting_for: &str) -> AppError {
    AppError::AiTimeout(format!(
        "No response from {} within {}s ({waiting_for})",
        profile.model,
        profile.timeout_secs.unwrap_or(60)
    ))
}

fn is_local_endpoint(base_url: &str) -> bool {
    let lower = base_url.to_ascii_lowercase();
    lower.contains("127.0.0.1") || lower.contains("localhost") || lower.contains("[::1]")
}

fn network_error(profile: &AiModelProfile, error: &reqwest::Error) -> AppError {
    let mut message = error.to_string();
    if is_local_endpoint(&profile.base_url) {
        message.push_str(
            " — the local model server is not answering; start it and check the Base URL port",
        );
    }
    AppError::AiNetwork(message)
}

/// Sends the request under the profile's budget and turns any non-2xx reply
/// into the matching [`AppError`].
pub(crate) async fn send_checked(
    request: reqwest::RequestBuilder,
    profile: &AiModelProfile,
) -> AppResult<reqwest::Response> {
    send_checked_with_cancel(request, profile, None).await
}

/// Sends a request that can be interrupted by `cancel` while still waiting for
/// the response headers (TTFB), so Stop cancels immediately even on slow APIs.
pub(crate) async fn send_checked_cancellable(
    request: reqwest::RequestBuilder,
    profile: &AiModelProfile,
    cancel: &CancellationToken,
) -> AppResult<reqwest::Response> {
    send_checked_with_cancel(request, profile, Some(cancel)).await
}

async fn send_checked_with_cancel(
    request: reqwest::RequestBuilder,
    profile: &AiModelProfile,
    cancel: Option<&CancellationToken>,
) -> AppResult<reqwest::Response> {
    let budget = request_budget(profile);
    let response = match cancel {
        Some(token) => tokio::select! {
            biased;
            _ = token.cancelled() => return Err(AppError::AiCancelled),
            res = tokio::time::timeout(budget, request.send()) => res
                .map_err(|_| timeout_error(profile, "waiting for the provider to answer"))?
                .map_err(|error| network_error(profile, &error))?,
        },
        None => tokio::time::timeout(budget, request.send())
            .await
            .map_err(|_| timeout_error(profile, "waiting for the provider to answer"))?
            .map_err(|error| network_error(profile, &error))?,
    };

    if response.status().is_success() {
        return Ok(response);
    }

    let status = response.status().as_u16();
    // An error body explains far more than the status code, but a provider that
    // never finishes it must not hang the request.
    let body = match cancel {
        Some(token) => tokio::select! {
            biased;
            _ = token.cancelled() => return Err(AppError::AiCancelled),
            res = tokio::time::timeout(budget, response.text()) => match res {
                Ok(Ok(text)) => text,
                Ok(Err(_)) | Err(_) => String::new(),
            },
        },
        None => match tokio::time::timeout(budget, response.text()).await {
            Ok(Ok(text)) => text,
            Ok(Err(_)) | Err(_) => String::new(),
        },
    };
    Err(map_http_error(status, &body))
}

async fn read_json_body(
    response: reqwest::Response,
    profile: &AiModelProfile,
) -> AppResult<Value> {
    let budget = request_budget(profile);
    let text = tokio::time::timeout(budget, response.text())
        .await
        .map_err(|_| timeout_error(profile, "reading the response body"))?
        .map_err(|error| network_error(profile, &error))?;

    serde_json::from_str(&text).map_err(|_| AppError::AiProviderError {
        // The provider answered, it just did not answer in JSON — a wrong Base
        // URL typically returns an HTML error or login page here.
        status: 200,
        message: format!("Unexpected non-JSON response: {}", truncate(text.trim(), 300)),
    })
}

/// DRY for the three protocols: one minimal non-streaming request, timed.
pub(crate) async fn run_test_request(
    request: reqwest::RequestBuilder,
    profile: &AiModelProfile,
    extract_text: fn(&Value) -> Option<String>,
) -> AppResult<AiTestResult> {
    let started = Instant::now();
    let response = send_checked(request, profile).await?;
    let value = read_json_body(response, profile).await?;
    let latency_ms = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;

    let message = extract_text(&value)
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "Connected".to_string());

    Ok(AiTestResult {
        ok: true,
        latency_ms,
        model: profile.model.clone(),
        message,
    })
}

/// DRY for the three protocols: one model listing request, normalized.
pub(crate) async fn run_model_list_request(
    request: reqwest::RequestBuilder,
    profile: &AiModelProfile,
    extract_ids: fn(&Value) -> Vec<String>,
) -> AppResult<Vec<String>> {
    let response = send_checked(request, profile).await?;
    let value = read_json_body(response, profile).await?;
    let ids = normalize_model_ids(extract_ids(&value));
    if ids.is_empty() {
        // An empty dropdown is indistinguishable from a broken one, so say what
        // happened instead of handing the UI nothing to show.
        return Err(AppError::AiProviderError {
            status: 200,
            message: format!(
                "No models available for this API key at {}",
                profile.base_url
            ),
        });
    }
    Ok(ids)
}

fn normalize_model_ids(ids: Vec<String>) -> Vec<String> {
    let mut cleaned: Vec<String> = ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect();
    cleaned.sort();
    cleaned.dedup();
    cleaned
}

/// Test-only stand-in for the UI's delta callback: records every fragment so a
/// test can prove each one was forwarded as it arrived, not only the total.
#[cfg(test)]
#[derive(Clone, Default)]
pub(crate) struct Recorder(std::sync::Arc<std::sync::Mutex<Vec<String>>>);

#[cfg(test)]
impl Recorder {
    pub(crate) fn delta_callback(&self) -> impl FnMut(&str) + Send + 'static {
        let sink = self.0.clone();
        move |text: &str| {
            if let Ok(mut fragments) = sink.lock() {
                fragments.push(text.to_string());
            }
        }
    }

    pub(crate) fn joined(&self) -> String {
        self.0
            .lock()
            .map(|fragments| fragments.concat())
            .unwrap_or_default()
    }
}

/// Classifies a failed HTTP response into the error the UI knows how to explain.
pub fn map_http_error(status: u16, body: &str) -> AppError {
    let detail = error_message_from_body(body).unwrap_or_else(|| {
        let trimmed = body.trim();
        if trimmed.is_empty() {
            format!("HTTP {status}")
        } else {
            truncate(trimmed, 400)
        }
    });

    match status {
        401 | 403 => AppError::AiAuthFailed(detail),
        429 => AppError::AiRateLimited(detail),
        _ => AppError::AiProviderError {
            status,
            message: detail,
        },
    }
}

/// A provider that answered `200` and then failed mid-stream: no HTTP status is
/// left to classify, only the frame itself.
pub(crate) fn frame_error(value: &Value) -> Option<AppError> {
    value.get("error")?;
    Some(AppError::AiProviderError {
        status: 0,
        message: message_in_error(value)
            .unwrap_or_else(|| "Provider reported an error mid-stream".to_string()),
    })
}

fn error_message_from_body(body: &str) -> Option<String> {
    serde_json::from_str::<Value>(body)
        .ok()
        .as_ref()
        .and_then(message_in_error)
}

fn message_in_error(value: &Value) -> Option<String> {
    [
        value.get("error").and_then(|error| error.get("message")),
        value.get("error").filter(|error| error.is_string()),
        value.get("message"),
        value.get("detail"),
    ]
    .into_iter()
    .flatten()
    .filter_map(Value::as_str)
    .map(str::trim)
    .find(|text| !text.is_empty())
    .map(|text| truncate(text, 400))
}

/// Cuts on a character boundary — a naive byte slice panics on CJK error text.
fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut shortened: String = text.chars().take(max_chars).collect();
    shortened.push('…');
    shortened
}

/// Reads one provider stream to the end, feeding every frame to `handler`.
///
/// Returns early on cancellation, which also drops the response and closes the
/// socket, so Stop costs nothing more than the pending byte chunk.
pub(crate) async fn stream_sse(
    response: reqwest::Response,
    profile: &AiModelProfile,
    cancel: &CancellationToken,
    on_delta: &mut (dyn FnMut(&str) + Send),
    handler: LineHandler,
) -> AppResult<(String, AiUsage)> {
    let budget = request_budget(profile);
    let mut parser = SseLineParser::new();
    let mut sink = ReplySink::new(on_delta);
    let mut stream = Box::pin(response.bytes_stream());

    'read: loop {
        let chunk = tokio::select! {
            // Bias to cancellation so Stop wins even when a chunk is ready.
            biased;
            _ = cancel.cancelled() => return Err(AppError::AiCancelled),
            next = tokio::time::timeout(budget, stream.next()) => match next {
                Err(_) => return Err(timeout_error(profile, "the reply stalled")),
                Ok(None) => break 'read,
                Ok(Some(chunk)) => chunk.map_err(|error| network_error(profile, &error))?,
            },
        };

        for line in parser.push(&chunk) {
            match handle_line(&line, handler, &mut sink) {
                LineOutcome::Continue => {}
                LineOutcome::Done => break 'read,
                LineOutcome::Failed(error) => return Err(error),
            }
        }
    }

    if let Some(line) = parser.finish() {
        if let LineOutcome::Failed(error) = handle_line(&line, handler, &mut sink) {
            return Err(error);
        }
    }

    Ok((sink.text, sink.usage))
}

/// Trims a user-typed base URL into the form every endpoint builder appends to,
/// so `https://x/v1` and `https://x/v1/` cannot produce two different URLs.
pub(crate) fn normalize_base(base_url: &str) -> String {
    base_url.trim().trim_end_matches('/').to_string()
}

/// Reads a token count from a usage object. Providers report these as plain
/// integers, but a negative or non-numeric value must not panic a request.
pub(crate) fn token_count(value: &Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .map(|count| count.min(u64::from(u32::MAX)) as u32)
}

/// Removes the trailing path segment when the user already typed the version
/// prefix themselves, so appending `/v1/messages` cannot yield `/v1/v1/messages`.
pub(crate) fn strip_version_segment(base_url: &str, segment: &str) -> String {
    let base = normalize_base(base_url);
    match base.strip_suffix(segment) {
        Some(rest) => rest.trim_end_matches('/').to_string(),
        None => base,
    }
}

/// The wire name of a chat role. Shared so no adapter spells a role differently.
pub(crate) fn role_tag(role: &ChatRole) -> &'static str {
    match role {
        ChatRole::System => "system",
        ChatRole::User => "user",
        ChatRole::Assistant => "assistant",
    }
}

pub async fn stream_chat(
    client: &reqwest::Client,
    profile: &AiModelProfile,
    messages: &[ChatMessage],
    cancel: &CancellationToken,
    on_delta: &mut (dyn FnMut(&str) + Send),
) -> AppResult<(String, AiUsage)> {
    match profile.provider {
        AiProviderKind::OpenaiCompatible => {
            openai::stream_chat(client, profile, messages, cancel, on_delta).await
        }
        AiProviderKind::Anthropic => {
            anthropic::stream_chat(client, profile, messages, cancel, on_delta).await
        }
        AiProviderKind::Gemini => {
            gemini::stream_chat(client, profile, messages, cancel, on_delta).await
        }
    }
}

pub async fn test_connection(
    client: &reqwest::Client,
    profile: &AiModelProfile,
) -> AppResult<AiTestResult> {
    match profile.provider {
        AiProviderKind::OpenaiCompatible => openai::test_connection(client, profile).await,
        AiProviderKind::Anthropic => anthropic::test_connection(client, profile).await,
        AiProviderKind::Gemini => gemini::test_connection(client, profile).await,
    }
}

pub async fn list_models(
    client: &reqwest::Client,
    profile: &AiModelProfile,
) -> AppResult<Vec<String>> {
    match profile.provider {
        AiProviderKind::OpenaiCompatible => openai::list_models(client, profile).await,
        AiProviderKind::Anthropic => anthropic::list_models(client, profile).await,
        AiProviderKind::Gemini => gemini::list_models(client, profile).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_parser_handles_split_utf8_and_crlf() {
        let mut parser = SseLineParser::new();
        let payload = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好世界\"}}]}\r\n",
            "\r\n",
            "data: [DONE]\n"
        );
        let bytes = payload.as_bytes();

        // Cut inside the first CJK character and again inside the JSON payload,
        // so both a character and an escape-free body straddle chunk borders.
        let cut_one = payload.find('好').expect("fixture contains CJK") + 1;
        let cut_two = payload.find("[DONE]").expect("fixture contains the terminator") + 2;
        assert!(!payload.is_char_boundary(cut_one), "must split mid-character");

        let mut lines = parser.push(&bytes[..cut_one]);
        assert!(lines.is_empty(), "a partial line must not be decoded yet");

        lines.extend(parser.push(&bytes[cut_one..cut_two]));
        lines.extend(parser.push(&bytes[cut_two..]));

        // Multiple events arrived in one chunk, CRLF was stripped, and the blank
        // separator line survived as an empty line the framer can ignore.
        assert_eq!(
            lines,
            vec![
                "data: {\"choices\":[{\"delta\":{\"content\":\"你好世界\"}}]}",
                "",
                "data: [DONE]",
            ]
        );
        assert_eq!(parser.finish(), None);

        // A stream that ends without a trailing newline still yields its last line.
        parser.push("data: {\"last\":true}".as_bytes());
        assert_eq!(parser.finish(), Some("data: {\"last\":true}".to_string()));
        assert_eq!(parser.finish(), None);
    }

    #[test]
    fn map_http_error_classifies_401_429_500() {
        let body = r#"{"error":{"message":"Invalid API key provided","type":"invalid_request_error"}}"#;

        let auth = map_http_error(401, body);
        assert!(
            matches!(auth, AppError::AiAuthFailed(ref message) if message.contains("Invalid API key")),
            "401 must be an auth failure: {auth:?}"
        );
        assert_eq!(
            serde_json::to_value(&auth).unwrap()["code"],
            "AI_AUTH_FAILED"
        );
        assert!(matches!(map_http_error(403, body), AppError::AiAuthFailed(_)));

        let limited = map_http_error(429, r#"{"error":{"message":"Rate limit reached"}}"#);
        assert!(
            matches!(limited, AppError::AiRateLimited(ref message) if message.contains("Rate limit")),
            "429 must be a rate limit: {limited:?}"
        );
        assert_eq!(
            serde_json::to_value(&limited).unwrap()["code"],
            "AI_RATE_LIMITED"
        );

        match map_http_error(500, body) {
            AppError::AiProviderError { status, message } => {
                assert_eq!(status, 500);
                assert_eq!(message, "Invalid API key provided");
            }
            other => panic!("500 must stay a provider error, got {other:?}"),
        }

        // A gateway that answers HTML must still produce a readable message.
        match map_http_error(502, "<html>bad gateway</html>") {
            AppError::AiProviderError { status, message } => {
                assert_eq!(status, 502);
                assert!(message.contains("bad gateway"), "kept the body: {message}");
            }
            other => panic!("502 must stay a provider error, got {other:?}"),
        }

        // An empty body falls back to the status alone instead of an empty message.
        assert!(matches!(
            map_http_error(503, "   "),
            AppError::AiProviderError { message, .. } if message == "HTTP 503"
        ));
    }
}
