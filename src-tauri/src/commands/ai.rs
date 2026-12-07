use std::path::PathBuf;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

use crate::ai::config::{AiConfigView, AiPreferences, UpsertAiProfileInput};
use crate::ai::context::{
    build_diff_context, AiDiffStats, COMMIT_DIFF_CHAR_BUDGET, REVIEW_DIFF_CHAR_BUDGET,
};
use crate::ai::prompt::{
    build_commit_messages, build_followup_messages, build_review_messages, clean_commit_message,
    parse_review_response, AiReviewResult, ChatRole,
};
use crate::ai::providers::{self, AiTestResult, AiUsage};
use crate::ai::{AiRole, AiState, CachedReviewSession};
use crate::error::{AppError, AppResult};
use crate::git::log::get_recent_commit_messages;
use crate::git::partial_commit::{get_last_commit_message, FileCommitSelection};

/// Every window shows the same profiles and preferences, so mutations are
/// broadcast rather than left for the other windows to discover on next open.
const CONFIG_CHANGED_EVENT: &str = "ai:config-changed";

/// Streamed progress for one AI request. Serialized with an `event` tag so the
/// frontend union in `src/types/ipc.ts` discriminates on the same field.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Meta {
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(rename = "profileName")]
        profile_name: String,
        model: String,
        #[serde(rename = "diffStats", skip_serializing_if = "Option::is_none")]
        diff_stats: Option<AiDiffStats>,
    },
    Delta {
        #[serde(rename = "requestId")]
        request_id: String,
        text: String,
    },
    Done {
        #[serde(rename = "requestId")]
        request_id: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        review: Option<AiReviewResult>,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<AiUsage>,
        #[serde(rename = "latencyMs")]
        latency_ms: u64,
    },
    Error {
        #[serde(rename = "requestId")]
        request_id: String,
        code: String,
        message: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCommitRequest {
    pub request_id: String,
    #[serde(default)]
    pub profile_id: Option<String>,
    pub selections: Vec<FileCommitSelection>,
    #[serde(default)]
    pub amend: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewChatHistoryEntry {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewChatRequest {
    pub request_id: String,
    pub session_id: String,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub history: Vec<AiReviewChatHistoryEntry>,
    pub message: String,
}

/// Removes the cancellation token on every exit path, so a cancelled or failed
/// request never leaves its token behind in the registry.
struct CancelGuard<'a> {
    state: &'a AiState,
    request_id: String,
}

impl<'a> CancelGuard<'a> {
    fn new(state: &'a AiState, request_id: &str) -> Self {
        Self { state, request_id: request_id.to_string() }
    }
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        self.state.finish_cancel(&self.request_id);
    }
}

/// Serializes the error code exactly as `AppError`'s `Serialize` impl does.
fn error_code(error: &AppError) -> String {
    match serde_json::to_value(error) {
        Ok(value) => value
            .get("code")
            .and_then(|code| code.as_str())
            .unwrap_or("AI_PROVIDER_ERROR")
            .to_string(),
        Err(_) => "AI_PROVIDER_ERROR".to_string(),
    }
}

fn emit_error(channel: &Channel<AiStreamEvent>, request_id: &str, error: &AppError) {
    let _ = channel.send(AiStreamEvent::Error {
        request_id: request_id.to_string(),
        code: error_code(error),
        message: error.to_string(),
    });
}

fn emit_meta(
    channel: &Channel<AiStreamEvent>,
    request_id: &str,
    profile: &crate::ai::config::AiModelProfile,
    diff_stats: Option<AiDiffStats>,
) {
    let _ = channel.send(AiStreamEvent::Meta {
        request_id: request_id.to_string(),
        profile_name: profile.name.clone(),
        model: profile.model.clone(),
        diff_stats,
    });
}

fn broadcast_config(app: &AppHandle, view: &AiConfigView) {
    let _ = app.emit(CONFIG_CHANGED_EVENT, view);
}

/// Reads a repo path argument. Git commands work on absolute paths, and a
/// relative one would resolve against the app's own working directory.
fn repo_dir(repo_path: &str) -> AppResult<PathBuf> {
    let path = PathBuf::from(repo_path);
    if repo_path.trim().is_empty() {
        return Err(AppError::InvalidRequest("Repository path is required".into()));
    }
    Ok(path)
}

fn to_chat_history(history: &[AiReviewChatHistoryEntry]) -> Vec<(ChatRole, String)> {
    history
        .iter()
        .map(|entry| {
            let role = match entry.role.as_str() {
                "assistant" => ChatRole::Assistant,
                _ => ChatRole::User,
            };
            (role, entry.content.clone())
        })
        .collect()
}

#[tauri::command]
pub fn ai_get_config(state: State<'_, AiState>) -> AiConfigView {
    state.get_config_view()
}

#[tauri::command]
pub fn ai_upsert_profile(
    app: AppHandle,
    state: State<'_, AiState>,
    input: UpsertAiProfileInput,
) -> AppResult<AiConfigView> {
    let view = state.upsert_profile(input)?;
    broadcast_config(&app, &view);
    Ok(view)
}

#[tauri::command]
pub fn ai_delete_profile(
    app: AppHandle,
    state: State<'_, AiState>,
    profile_id: String,
) -> AppResult<AiConfigView> {
    let view = state.delete_profile(&profile_id)?;
    broadcast_config(&app, &view);
    Ok(view)
}

#[tauri::command]
pub fn ai_update_preferences(
    app: AppHandle,
    state: State<'_, AiState>,
    preferences: AiPreferences,
) -> AppResult<AiConfigView> {
    let view = state.update_preferences(preferences)?;
    broadcast_config(&app, &view);
    Ok(view)
}

#[tauri::command]
pub async fn ai_test_profile(
    state: State<'_, AiState>,
    input: UpsertAiProfileInput,
) -> AppResult<AiTestResult> {
    // The form may be unsaved, so the profile is materialised without storing it.
    let profile = state.resolve_input_profile(&input);
    providers::test_connection(state.client(), &profile).await
}

#[tauri::command]
pub async fn ai_list_models(
    state: State<'_, AiState>,
    input: UpsertAiProfileInput,
) -> AppResult<Vec<String>> {
    let profile = state.resolve_input_profile(&input);
    providers::list_models(state.client(), &profile).await
}

#[tauri::command]
pub async fn ai_compute_diff_hash(
    state: State<'_, AiState>,
    repo_path: String,
    selections: Vec<FileCommitSelection>,
    amend: bool,
) -> AppResult<String> {
    let _ = &state;
    let repo = repo_dir(&repo_path)?;
    // The review budget is the wider of the two; only the hash is consumed here,
    // and the hash covers the untruncated diff either way.
    let context =
        build_diff_context(&repo, &selections, amend, REVIEW_DIFF_CHAR_BUDGET).await?;
    Ok(context.stats.diff_hash)
}

#[tauri::command]
pub async fn ai_generate_commit(
    state: State<'_, AiState>,
    repo_path: String,
    request: AiCommitRequest,
    on_event: Channel<AiStreamEvent>,
) -> AppResult<()> {
    let request_id = request.request_id.clone();
    let _guard = CancelGuard::new(&state, &request_id);
    let cancel = state.register_cancel(&request_id);

    let run = async {
        let repo = repo_dir(&repo_path)?;
        let profile = state.resolve_profile(request.profile_id.as_deref(), AiRole::Commit)?;
        let preferences = state.get_config_view().preferences;
        let context =
            build_diff_context(&repo, &request.selections, request.amend, COMMIT_DIFF_CHAR_BUDGET)
                .await?;

        emit_meta(&on_event, &request_id, &profile, Some(context.stats.clone()));

        let recent = if preferences.include_recent_commits > 0 {
            get_recent_commit_messages(&repo, preferences.include_recent_commits as usize)
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let previous = if request.amend {
            get_last_commit_message(&repo).await.ok()
        } else {
            None
        };

        let messages = build_commit_messages(&preferences, &context, &recent, previous.as_deref());
        let started = Instant::now();
        let mut streamed = String::new();
        let (text, usage) = providers::stream_chat(
            state.client(),
            &profile,
            &messages,
            &cancel,
            &mut |delta| {
                streamed.push_str(delta);
                let _ = on_event.send(AiStreamEvent::Delta {
                    request_id: request_id.clone(),
                    text: delta.to_string(),
                });
            },
        )
        .await?;

        let final_text = clean_commit_message(&text);
        let _ = on_event.send(AiStreamEvent::Done {
            request_id: request_id.clone(),
            text: final_text,
            review: None,
            usage: Some(usage),
            latency_ms: started.elapsed().as_millis() as u64,
        });
        Ok(())
    }
    .await;

    if let Err(error) = &run {
        // The frontend also receives the rejected command, but sending the error
        // as an event lets it settle the stream without parsing the rejection.
        emit_error(&on_event, &request_id, error);
    }
    run
}

#[tauri::command]
pub async fn ai_review_changes(
    state: State<'_, AiState>,
    repo_path: String,
    request: AiCommitRequest,
    on_event: Channel<AiStreamEvent>,
) -> AppResult<()> {
    let request_id = request.request_id.clone();
    let _guard = CancelGuard::new(&state, &request_id);
    let cancel = state.register_cancel(&request_id);

    let run = async {
        let repo = repo_dir(&repo_path)?;
        let profile = state.resolve_profile(request.profile_id.as_deref(), AiRole::Review)?;
        let preferences = state.get_config_view().preferences;
        let context =
            build_diff_context(&repo, &request.selections, request.amend, REVIEW_DIFF_CHAR_BUDGET)
                .await?;

        emit_meta(&on_event, &request_id, &profile, Some(context.stats.clone()));

        let messages = build_review_messages(&preferences, &context);
        let started = Instant::now();
        let (text, usage) = providers::stream_chat(
            state.client(),
            &profile,
            &messages,
            &cancel,
            &mut |delta| {
                let _ = on_event.send(AiStreamEvent::Delta {
                    request_id: request_id.clone(),
                    text: delta.to_string(),
                });
            },
        )
        .await?;
        let latency_ms = started.elapsed().as_millis() as u64;

        let session_id = new_session_id(&request_id);
        let review = parse_review_response(
            &text,
            session_id.clone(),
            context.stats.clone(),
            profile.name.clone(),
            profile.model.clone(),
            latency_ms,
        );
        // Follow-up questions reuse this diff, so the diff and the summary the
        // model produced are kept together for the lifetime of the session.
        state.put_review_session(CachedReviewSession {
            session_id,
            repo_path: repo.display().to_string(),
            diff_text: context.diff_text.clone(),
            diff_hash: context.stats.diff_hash.clone(),
            review_summary_json: serde_json::to_string(&review)
                .unwrap_or_else(|_| "{}".to_string()),
        });

        let _ = on_event.send(AiStreamEvent::Done {
            request_id: request_id.clone(),
            text: text.clone(),
            review: Some(review),
            usage: Some(usage),
            latency_ms,
        });
        Ok(())
    }
    .await;

    if let Err(error) = &run {
        emit_error(&on_event, &request_id, error);
    }
    run
}

#[tauri::command]
pub async fn ai_review_chat(
    state: State<'_, AiState>,
    repo_path: String,
    request: AiReviewChatRequest,
    on_event: Channel<AiStreamEvent>,
) -> AppResult<()> {
    let request_id = request.request_id.clone();
    let _guard = CancelGuard::new(&state, &request_id);
    let cancel = state.register_cancel(&request_id);

    let run = async {
        let repo = repo_dir(&repo_path)?;
        let profile = state.resolve_profile(request.profile_id.as_deref(), AiRole::Review)?;
        let preferences = state.get_config_view().preferences;
        // The cache is in memory only, so a restart or eviction ends the session.
        let session = state
            .get_review_session(&request.session_id)
            .ok_or(AppError::AiSessionExpired)?;

        emit_meta(&on_event, &request_id, &profile, None);

        let messages = build_followup_messages(
            &preferences,
            &session.diff_text,
            &session.review_summary_json,
            &to_chat_history(&request.history),
            &request.message,
        );
        let started = Instant::now();
        let (text, usage) = providers::stream_chat(
            state.client(),
            &profile,
            &messages,
            &cancel,
            &mut |delta| {
                let _ = on_event.send(AiStreamEvent::Delta {
                    request_id: request_id.clone(),
                    text: delta.to_string(),
                });
            },
        )
        .await?;

        let _ = on_event.send(AiStreamEvent::Done {
            request_id: request_id.clone(),
            text,
            review: None,
            usage: Some(usage),
            latency_ms: started.elapsed().as_millis() as u64,
        });
        let _ = repo;
        Ok(())
    }
    .await;

    if let Err(error) = &run {
        emit_error(&on_event, &request_id, error);
    }
    run
}

#[tauri::command]
pub fn ai_cancel_request(state: State<'_, AiState>, request_id: String) -> bool {
    state.cancel(&request_id)
}

/// Session ids only need to be unique within this process, and they are handed
/// straight back by the frontend, so the request id is already unique enough.
fn new_session_id(request_id: &str) -> String {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("{request_id}-{stamp}")
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_events_serialize_to_the_frontend_union() {
        let meta = serde_json::to_value(AiStreamEvent::Meta {
            request_id: "r1".into(),
            profile_name: "Fast".into(),
            model: "m1".into(),
            diff_stats: None,
        })
        .unwrap();
        assert_eq!(meta["event"], "meta");
        assert_eq!(meta["data"]["requestId"], "r1");
        assert_eq!(meta["data"]["profileName"], "Fast");
        // `diffStats` is omitted rather than null so the optional field stays absent.
        assert!(meta["data"].get("diffStats").is_none());

        let delta = serde_json::to_value(AiStreamEvent::Delta {
            request_id: "r1".into(),
            text: "hi".into(),
        })
        .unwrap();
        assert_eq!(delta["event"], "delta");
        assert_eq!(delta["data"]["text"], "hi");

        let error = serde_json::to_value(AiStreamEvent::Error {
            request_id: "r1".into(),
            code: "AI_CANCELLED".into(),
            message: "cancelled".into(),
        })
        .unwrap();
        assert_eq!(error["event"], "error");
        assert_eq!(error["data"]["code"], "AI_CANCELLED");
    }

    #[test]
    fn error_code_matches_the_serialized_app_error() {
        assert_eq!(error_code(&AppError::AiCancelled), "AI_CANCELLED");
        assert_eq!(error_code(&AppError::AiEmptySelection), "AI_EMPTY_SELECTION");
        assert_eq!(
            error_code(&AppError::AiSessionExpired),
            "AI_SESSION_EXPIRED"
        );
        assert_eq!(
            error_code(&AppError::AiProviderError { status: 500, message: "boom".into() }),
            "AI_PROVIDER_ERROR"
        );
    }

    #[test]
    fn request_dto_deserializes_the_camel_case_payload() {
        let request: AiCommitRequest = serde_json::from_value(serde_json::json!({
            "requestId": "r1",
            "profileId": "p1",
            "amend": true,
            "selections": [{ "path": "a.ts", "oldPath": null, "mode": "full" }],
        }))
        .unwrap();
        assert_eq!(request.request_id, "r1");
        assert_eq!(request.profile_id.as_deref(), Some("p1"));
        assert!(request.amend);
        assert_eq!(request.selections.len(), 1);
    }

    #[test]
    fn chat_history_maps_roles_and_defaults_unknown_ones_to_user() {
        let history = to_chat_history(&[
            AiReviewChatHistoryEntry { role: "user".into(), content: "why?".into() },
            AiReviewChatHistoryEntry { role: "assistant".into(), content: "because".into() },
            AiReviewChatHistoryEntry { role: "system".into(), content: "ignored".into() },
        ]);
        assert!(matches!(history[0].0, ChatRole::User));
        assert!(matches!(history[1].0, ChatRole::Assistant));
        assert!(matches!(history[2].0, ChatRole::User));
    }

    #[test]
    fn repo_dir_rejects_an_empty_path_and_keeps_a_real_one() {
        assert!(repo_dir("   ").is_err());
        assert_eq!(repo_dir("/tmp/repo").unwrap(), PathBuf::from("/tmp/repo"));
    }

    #[test]
    fn session_ids_are_unique_per_request() {
        let first = new_session_id("review-1");
        let second = new_session_id("review-2");
        assert_ne!(first, second);
        assert!(first.starts_with("review-1-"));
    }
}
