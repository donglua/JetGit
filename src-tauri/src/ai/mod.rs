pub mod config;
pub mod context;
pub mod prompt;
pub mod providers;

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use tokio_util::sync::CancellationToken;

use crate::error::{AppError, AppResult};
use config::{
    AiConfigFile, AiConfigView, AiModelProfile, AiPreferences, UpsertAiProfileInput,
};

/// Old review sessions are dropped beyond this many: a follow-up question only
/// ever refers to the most recent reviews, and each entry holds a full diff.
pub const MAX_REVIEW_SESSIONS: usize = 3;

/// The diff context of one finished review, kept so follow-up questions do not
/// have to rebuild and re-pay for the same diff.
#[derive(Debug, Clone)]
pub struct CachedReviewSession {
    pub session_id: String,
    pub repo_path: String,
    pub diff_text: String,
    pub diff_hash: String,
    pub review_summary_json: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiRole {
    Commit,
    Review,
}

fn lock_mutex<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct AiState {
    client: reqwest::Client,
    config_path: PathBuf,
    config: Mutex<AiConfigFile>,
    active_requests: Mutex<HashMap<String, CancellationToken>>,
    review_sessions: Mutex<VecDeque<CachedReviewSession>>,
}

impl AiState {
    pub fn new(config_path: PathBuf) -> Self {
        let config = AiConfigFile::load(&config_path);
        // No global timeout: each provider request carries its own, because a
        // streaming reply legitimately outlives any single fixed budget.
        let client = reqwest::Client::builder()
            .build()
            .unwrap_or_default();
        Self {
            client,
            config_path,
            config: Mutex::new(config),
            active_requests: Mutex::new(HashMap::new()),
            review_sessions: Mutex::new(VecDeque::new()),
        }
    }

    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    pub fn get_config_view(&self) -> AiConfigView {
        lock_mutex(&self.config).view()
    }

    pub fn resolve_profile(
        &self,
        profile_id: Option<&str>,
        role: AiRole,
    ) -> AppResult<AiModelProfile> {
        let config = lock_mutex(&self.config);
        let explicit = profile_id
            .map(str::trim)
            .filter(|id| !id.is_empty());
        let role_default = match role {
            AiRole::Commit => config.preferences.default_commit_profile_id.as_deref(),
            AiRole::Review => config.preferences.default_review_profile_id.as_deref(),
        };
        let found = explicit
            .and_then(|id| config.profiles.iter().find(|profile| profile.id == id))
            .or_else(|| {
                role_default.and_then(|id| {
                    config
                        .profiles
                        .iter()
                        .find(|profile| profile.id == id)
                })
            })
            .or_else(|| config.profiles.first());

        match found {
            Some(profile) => Ok(profile.clone()),
            // Only reachable with an empty profile list, where an explicit id
            // tells the user which model their saved choice referred to.
            None => Err(AppError::AiNotConfigured(match explicit {
                Some(id) => format!(
                    "AI profile '{id}' no longer exists; pick another model in Settings"
                ),
                None => "No AI model profile configured; add one in Settings > AI Models".into(),
            })),
        }
    }

    pub fn upsert_profile(&self, input: UpsertAiProfileInput) -> AppResult<AiConfigView> {
        let mut config = lock_mutex(&self.config);
        config.upsert_profile(input)?;
        config.save(&self.config_path)?;
        Ok(config.view())
    }

    /// Resolves an *unsaved* form payload into a ready-to-use profile, so
    /// `ai_test_profile` and `ai_list_models` can work before the user saves.
    /// A `keep` key is filled in from the stored profile named by `input.id`.
    pub fn resolve_input_profile(&self, input: &UpsertAiProfileInput) -> AiModelProfile {
        lock_mutex(&self.config).resolved_profile(input)
    }

    pub fn delete_profile(&self, id: &str) -> AppResult<AiConfigView> {
        let mut config = lock_mutex(&self.config);
        config.delete_profile(id);
        config.save(&self.config_path)?;
        Ok(config.view())
    }

    pub fn update_preferences(&self, prefs: AiPreferences) -> AppResult<AiConfigView> {
        let mut config = lock_mutex(&self.config);
        config.preferences = prefs;
        config.save(&self.config_path)?;
        Ok(config.view())
    }

    /// Registers a cancellation token for an in-flight request. An existing
    /// token is replaced, which also detaches any earlier request with the same
    /// id rather than letting two writers share one token.
    pub fn register_cancel(&self, request_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        lock_mutex(&self.active_requests).insert(request_id.to_string(), token.clone());
        token
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        let token = lock_mutex(&self.active_requests).get(request_id).cloned();
        match token {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    pub fn finish_cancel(&self, request_id: &str) {
        lock_mutex(&self.active_requests).remove(request_id);
    }

    pub fn put_review_session(&self, session: CachedReviewSession) {
        let mut sessions = lock_mutex(&self.review_sessions);
        sessions.retain(|existing| existing.session_id != session.session_id);
        sessions.push_front(session);
        sessions.truncate(MAX_REVIEW_SESSIONS);
    }

    pub fn get_review_session(&self, session_id: &str) -> Option<CachedReviewSession> {
        let sessions = lock_mutex(&self.review_sessions);
        sessions
            .iter()
            .find(|session| session.session_id == session_id)
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use config::{AiProviderKind, ApiKeyUpdate};
    use tempfile::TempDir;

    fn state() -> (AiState, TempDir) {
        let dir = TempDir::new().unwrap();
        let state = AiState::new(dir.path().join("ai-config.json"));
        (state, dir)
    }

    fn add_profile(state: &AiState, name: &str) -> String {
        state
            .upsert_profile(UpsertAiProfileInput {
                id: None,
                name: name.into(),
                provider: AiProviderKind::Anthropic,
                base_url: "https://api.anthropic.com".into(),
                model: "claude-sonnet-4".into(),
                api_key: ApiKeyUpdate::Set {
                    value: format!("sk-{name}-0123456789"),
                },
                temperature: None,
                max_tokens: None,
                timeout_secs: None,
            })
            .unwrap()
            .profiles
            .last()
            .unwrap()
            .id
            .clone()
    }

    fn session(session_id: &str) -> CachedReviewSession {
        CachedReviewSession {
            session_id: session_id.into(),
            repo_path: "/repo".into(),
            diff_text: "diff".into(),
            diff_hash: "hash".into(),
            review_summary_json: "{}".into(),
        }
    }

    #[test]
    fn resolve_profile_prefers_explicit_then_role_then_first() {
        let (state, _dir) = state();
        let first = add_profile(&state, "first");
        let role = add_profile(&state, "role");

        let mut prefs = state.get_config_view().preferences;
        prefs.default_commit_profile_id = Some(role.clone());
        state.update_preferences(prefs).unwrap();

        let explicit = state.resolve_profile(Some(&first), AiRole::Commit).unwrap();
        assert_eq!(explicit.id, first);

        let from_role = state.resolve_profile(None, AiRole::Commit).unwrap();
        assert_eq!(from_role.id, role);

        // Review has no default of its own, so it falls back to the first profile.
        let from_first = state.resolve_profile(None, AiRole::Review).unwrap();
        assert_eq!(from_first.id, first);
    }

    #[test]
    fn resolve_profile_without_any_profile_is_not_configured() {
        let (state, _dir) = state();
        let error = state.resolve_profile(None, AiRole::Commit).unwrap_err();
        assert!(matches!(error, AppError::AiNotConfigured(_)));
        assert!(error.to_string().contains("Settings"));
    }

    #[test]
    fn resolve_profile_with_stale_explicit_id_falls_back_to_first() {
        let (state, _dir) = state();
        let only = add_profile(&state, "only");
        // A profile deleted in another window must not fail the request; the
        // documented chain is explicit id -> role default -> first profile.
        let resolved = state.resolve_profile(Some("missing-id"), AiRole::Commit).unwrap();
        assert_eq!(resolved.id, only);
    }

    #[test]
    fn cancel_registers_cancels_and_finishes() {
        let (state, _dir) = state();
        let token = state.register_cancel("req-1");
        assert!(!token.is_cancelled());
        assert!(!state.cancel("unknown"));
        assert!(state.cancel("req-1"));
        assert!(token.is_cancelled());
        state.finish_cancel("req-1");
        assert!(!state.cancel("req-1"));
    }

    #[test]
    fn register_cancel_replaces_an_existing_token() {
        let (state, _dir) = state();
        let first = state.register_cancel("req-1");
        let second = state.register_cancel("req-1");
        assert!(!first.is_cancelled());
        assert!(state.cancel("req-1"));
        assert!(second.is_cancelled());
        assert!(!first.is_cancelled());
    }

    #[test]
    fn review_sessions_evict_the_oldest_beyond_the_cap() {
        let (state, _dir) = state();
        for id in ["s1", "s2", "s3", "s4"] {
            state.put_review_session(session(id));
        }

        assert!(state.get_review_session("s1").is_none());
        assert!(state.get_review_session("s2").is_some());
        assert!(state.get_review_session("s4").is_some());

        let sessions = lock_mutex(&state.review_sessions);
        let order: Vec<&str> = sessions
            .iter()
            .map(|session| session.session_id.as_str())
            .collect();
        assert_eq!(order, vec!["s4", "s3", "s2"]);
    }

    #[test]
    fn get_review_session_does_not_reorder() {
        let (state, _dir) = state();
        for id in ["s1", "s2", "s3"] {
            state.put_review_session(session(id));
        }
        assert!(state.get_review_session("s1").is_some());

        let sessions = lock_mutex(&state.review_sessions);
        let order: Vec<&str> = sessions
            .iter()
            .map(|session| session.session_id.as_str())
            .collect();
        assert_eq!(order, vec!["s3", "s2", "s1"]);
    }

    #[test]
    fn put_review_session_replaces_a_duplicate_without_growing() {
        let (state, _dir) = state();
        state.put_review_session(session("s1"));
        state.put_review_session(session("s1"));
        assert_eq!(lock_mutex(&state.review_sessions).len(), 1);
    }

    #[test]
    fn missing_session_returns_none() {
        let (state, _dir) = state();
        assert!(state.get_review_session("nope").is_none());
    }

    #[test]
    fn mutations_persist_to_disk_and_return_a_fresh_view() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("ai-config.json");
        let state = AiState::new(path.clone());
        let id = add_profile(&state, "persisted");

        assert!(path.exists());
        assert_eq!(AiConfigFile::load(&path).profiles[0].id, id);

        let mut prefs = state.get_config_view().preferences;
        prefs.review_before_commit = true;
        state.update_preferences(prefs).unwrap();
        assert!(AiConfigFile::load(&path).preferences.review_before_commit);

        state.delete_profile(&id).unwrap();
        assert!(AiConfigFile::load(&path).profiles.is_empty());
        assert!(state.get_config_view().profiles.is_empty());
    }

    #[test]
    fn view_never_contains_the_plaintext_key() {
        let (state, _dir) = state();
        add_profile(&state, "secret");
        let json = serde_json::to_string(&state.get_config_view()).unwrap();
        assert!(!json.contains("sk-secret"));
        assert!(json.contains("hasApiKey"));
    }
}
