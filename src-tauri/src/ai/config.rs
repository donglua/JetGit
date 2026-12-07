use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Defaults used whenever `ai-config.json` is missing or unreadable. The
/// strings are intentionally empty so the UI can show its own placeholders.
const DEFAULT_INCLUDE_RECENT_COMMITS: u32 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AiProviderKind {
    OpenaiCompatible,
    Anthropic,
    Gemini,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitLanguage {
    Auto,
    Zh,
    En,
}

/// Turns a stored key into something safe to send to the frontend. Short keys
/// are masked entirely because the surviving characters would dominate them.
pub fn mask_api_key(key: &str) -> Option<String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return Some("····".to_string());
    }
    let prefix: String = chars[..3].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    Some(format!("{prefix}···{suffix}"))
}

/// The persisted form of a profile, including the plaintext API key. It never
/// crosses the IPC boundary; [`AiModelProfile::view`] produces the redacted DTO.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelProfile {
    pub id: String,
    pub name: String,
    pub provider: AiProviderKind,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelProfileView {
    pub id: String,
    pub name: String,
    pub provider: AiProviderKind,
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
    pub api_key_preview: Option<String>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
    pub timeout_secs: Option<u64>,
}

impl AiModelProfile {
    pub fn view(&self) -> AiModelProfileView {
        AiModelProfileView {
            id: self.id.clone(),
            name: self.name.clone(),
            provider: self.provider,
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            has_api_key: !self.api_key.trim().is_empty(),
            api_key_preview: mask_api_key(&self.api_key),
            temperature: self.temperature,
            max_tokens: self.max_tokens,
            timeout_secs: self.timeout_secs,
        }
    }
}

// Container-level `default` makes every missing field fall back to
// `AiPreferences::default()` rather than `bool::default()` / `u32::default()`,
// so a renamed or newly added key cannot make the whole file unreadable and let
// the next save erase every stored profile and API key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiPreferences {
    pub default_commit_profile_id: Option<String>,
    pub default_review_profile_id: Option<String>,
    pub commit_language: CommitLanguage,
    pub conventional_commits: bool,
    pub include_recent_commits: u32,
    pub review_before_commit: bool,
    pub custom_commit_instructions: String,
    pub custom_review_instructions: String,
}

impl Default for AiPreferences {
    fn default() -> Self {
        Self {
            default_commit_profile_id: None,
            default_review_profile_id: None,
            commit_language: CommitLanguage::Auto,
            conventional_commits: true,
            include_recent_commits: DEFAULT_INCLUDE_RECENT_COMMITS,
            review_before_commit: false,
            custom_commit_instructions: String::new(),
            custom_review_instructions: String::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigFile {
    #[serde(default)]
    pub profiles: Vec<AiModelProfile>,
    #[serde(default)]
    pub preferences: AiPreferences,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigView {
    pub profiles: Vec<AiModelProfileView>,
    pub preferences: AiPreferences,
}

/// How an upsert treats the stored key. The frontend never holds the plaintext
/// key, so editing a profile must be able to say "leave it alone".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum ApiKeyUpdate {
    Keep,
    Set { value: String },
    Clear,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAiProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub provider: AiProviderKind,
    pub base_url: String,
    pub model: String,
    pub api_key: ApiKeyUpdate,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

static NEXT_PROFILE_SEQ: AtomicU64 = AtomicU64::new(1);

/// Stable short id: milliseconds plus a process-local counter, so two profiles
/// created in the same millisecond still differ.
fn next_profile_id() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0);
    let seq = NEXT_PROFILE_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("p{millis:x}{seq:x}")
}

impl AiConfigFile {
    pub fn view(&self) -> AiConfigView {
        AiConfigView {
            profiles: self.profiles.iter().map(AiModelProfile::view).collect(),
            preferences: self.preferences.clone(),
        }
    }

    pub fn find_profile(&self, id: &str) -> Option<&AiModelProfile> {
        self.profiles.iter().find(|profile| profile.id == id)
    }

    /// Materialises an upsert payload into a profile without storing it, which
    /// is what `ai_test_profile` / `ai_list_models` need for an unsaved form.
    /// `ApiKeyUpdate::Keep` borrows the stored key of `id`, if it still exists.
    pub fn resolved_profile(&self, input: &UpsertAiProfileInput) -> AiModelProfile {
        let stored_key = input
            .id
            .as_deref()
            .and_then(|id| self.find_profile(id))
            .map(|profile| profile.api_key.clone())
            .unwrap_or_default();
        let api_key = match &input.api_key {
            ApiKeyUpdate::Keep => stored_key,
            ApiKeyUpdate::Set { value } => value.clone(),
            ApiKeyUpdate::Clear => String::new(),
        };
        AiModelProfile {
            id: input.id.clone().unwrap_or_default(),
            name: input.name.trim().to_string(),
            provider: input.provider,
            base_url: input.base_url.trim().to_string(),
            model: input.model.trim().to_string(),
            api_key,
            temperature: input.temperature,
            max_tokens: input.max_tokens,
            timeout_secs: input.timeout_secs,
        }
    }

    /// A missing or corrupt file is normal (first launch, hand-edited JSON), so
    /// both fall back to defaults instead of failing the whole AI feature.
    pub fn load(path: &Path) -> Self {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> AppResult<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|error| AppError::InvalidRequest(format!("Cannot serialize AI config: {error}")))?;

        let mut tmp_name = path.as_os_str().to_os_string();
        tmp_name.push(".tmp");
        let tmp_path = std::path::PathBuf::from(tmp_name);

        // Create the temp file with 0600 up front: `write` would inherit the
        // umask and briefly expose the keys at 0644 before chmod runs.
        write_private(&tmp_path, json.as_bytes())?;
        if let Err(error) = std::fs::rename(&tmp_path, path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(error.into());
        }
        Ok(())
    }

    pub fn upsert_profile(&mut self, input: UpsertAiProfileInput) -> AppResult<String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::InvalidRequest("Profile name is required".into()));
        }
        let base_url = input.base_url.trim();
        if base_url.is_empty() {
            return Err(AppError::InvalidRequest("Base URL is required".into()));
        }
        let model = input.model.trim();
        if model.is_empty() {
            return Err(AppError::InvalidRequest("Model is required".into()));
        }

        let requested_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty());

        match requested_id.and_then(|id| {
            self.profiles
                .iter()
                .position(|profile| profile.id == id)
        }) {
            Some(index) => {
                let existing = &mut self.profiles[index];
                existing.name = name.to_string();
                existing.provider = input.provider;
                existing.base_url = base_url.to_string();
                existing.model = model.to_string();
                existing.temperature = input.temperature;
                existing.max_tokens = input.max_tokens;
                existing.timeout_secs = input.timeout_secs;
                match input.api_key {
                    ApiKeyUpdate::Keep => {}
                    ApiKeyUpdate::Set { value } => existing.api_key = value,
                    ApiKeyUpdate::Clear => existing.api_key.clear(),
                }
                Ok(existing.id.clone())
            }
            None => {
                let id = requested_id
                    .map(str::to_string)
                    .unwrap_or_else(next_profile_id);
                let api_key = match input.api_key {
                    ApiKeyUpdate::Set { value } => value,
                    // `Keep` on a brand-new profile has nothing to preserve.
                    ApiKeyUpdate::Keep | ApiKeyUpdate::Clear => String::new(),
                };
                self.profiles.push(AiModelProfile {
                    id: id.clone(),
                    name: name.to_string(),
                    provider: input.provider,
                    base_url: base_url.to_string(),
                    model: model.to_string(),
                    api_key,
                    temperature: input.temperature,
                    max_tokens: input.max_tokens,
                    timeout_secs: input.timeout_secs,
                });
                Ok(id)
            }
        }
    }

    pub fn delete_profile(&mut self, id: &str) {
        self.profiles.retain(|profile| profile.id != id);
        if self.preferences.default_commit_profile_id.as_deref() == Some(id) {
            self.preferences.default_commit_profile_id = None;
        }
        if self.preferences.default_review_profile_id.as_deref() == Some(id) {
            self.preferences.default_review_profile_id = None;
        }
    }
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    // `mode` is filtered by the umask, so pin the final bits explicitly.
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    std::fs::write(path, bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_input(id: Option<&str>, key: ApiKeyUpdate) -> UpsertAiProfileInput {
        UpsertAiProfileInput {
            id: id.map(str::to_string),
            name: "Work GPT".into(),
            provider: AiProviderKind::OpenaiCompatible,
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-4o-mini".into(),
            api_key: key,
            temperature: Some(0.2),
            max_tokens: Some(1024),
            timeout_secs: Some(60),
        }
    }

    #[test]
    fn preferences_tolerate_missing_and_unknown_keys() {
        // A config written by an older build (or edited by hand) may lack keys;
        // it must still load with the real defaults instead of being discarded.
        let prefs: AiPreferences = serde_json::from_str(r#"{"conventionalCommits":false}"#).unwrap();
        assert!(!prefs.conventional_commits);
        assert_eq!(prefs.include_recent_commits, DEFAULT_INCLUDE_RECENT_COMMITS);
        assert_eq!(prefs.commit_language, CommitLanguage::Auto);

        let all_missing: AiPreferences = serde_json::from_str("{}").unwrap();
        assert_eq!(all_missing, AiPreferences::default());
        // Unknown keys are ignored rather than fatal.
        assert!(serde_json::from_str::<AiPreferences>(r#"{"futureOption":1}"#).is_ok());
    }

    #[test]
    fn profiles_survive_an_unreadable_preferences_block() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("ai-config.json");
        std::fs::write(&path, r#"{"profiles":[{"id":"p1","name":"A","provider":"openaiCompatible",
            "baseUrl":"https://a.test/v1","model":"m","apiKey":"sk-secret"}],
            "preferences":{"conventionalCommits":true}}"#).unwrap();

        let config = AiConfigFile::load(&path);
        assert_eq!(config.profiles.len(), 1);
        assert_eq!(config.profiles[0].api_key, "sk-secret");
        assert!(config.preferences.conventional_commits);
        assert_eq!(config.preferences.include_recent_commits, DEFAULT_INCLUDE_RECENT_COMMITS);
    }

    #[test]
    fn missing_file_loads_defaults() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("ai-config.json");
        let config = AiConfigFile::load(&path);

        assert!(config.profiles.is_empty());
        assert_eq!(config.preferences, AiPreferences::default());
        assert_eq!(config.preferences.commit_language, CommitLanguage::Auto);
        assert!(config.preferences.conventional_commits);
        assert_eq!(config.preferences.include_recent_commits, 8);
        assert!(!config.preferences.review_before_commit);
        assert_eq!(config.preferences.default_commit_profile_id, None);
        assert_eq!(config.preferences.default_review_profile_id, None);
        assert!(config.preferences.custom_commit_instructions.is_empty());
        assert!(config.preferences.custom_review_instructions.is_empty());
    }

    #[test]
    fn corrupt_file_loads_defaults() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("ai-config.json");
        std::fs::write(&path, "{ this is not json").unwrap();

        assert!(AiConfigFile::load(&path).profiles.is_empty());
    }

    #[test]
    fn upsert_update_delete_round_trips_through_disk() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("nested").join("ai-config.json");
        let mut config = AiConfigFile::load(&path);

        let id = config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Set { value: "sk-abcdefghijkl".into() }))
            .unwrap();
        assert!(!id.is_empty());
        config.save(&path).unwrap();

        let mut reloaded = AiConfigFile::load(&path);
        assert_eq!(reloaded.profiles.len(), 1);
        assert_eq!(reloaded.profiles[0].id, id);
        assert_eq!(reloaded.profiles[0].api_key, "sk-abcdefghijkl");
        assert_eq!(reloaded.profiles[0].temperature, Some(0.2));
        assert_eq!(reloaded.profiles[0].max_tokens, Some(1024));
        assert_eq!(reloaded.profiles[0].timeout_secs, Some(60));

        let mut rename = sample_input(Some(&id), ApiKeyUpdate::Keep);
        rename.name = "Renamed".into();
        rename.model = "gpt-4o".into();
        assert_eq!(reloaded.upsert_profile(rename).unwrap(), id);
        reloaded.save(&path).unwrap();

        let mut reloaded = AiConfigFile::load(&path);
        assert_eq!(reloaded.profiles.len(), 1);
        assert_eq!(reloaded.profiles[0].name, "Renamed");
        assert_eq!(reloaded.profiles[0].model, "gpt-4o");
        assert_eq!(reloaded.profiles[0].api_key, "sk-abcdefghijkl");

        reloaded.delete_profile(&id);
        reloaded.save(&path).unwrap();
        assert!(AiConfigFile::load(&path).profiles.is_empty());
    }

    #[test]
    fn upsert_of_unknown_id_creates_that_id() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("ai-config.json");
        let mut config = AiConfigFile::load(&path);

        let id = config
            .upsert_profile(sample_input(Some("given"), ApiKeyUpdate::Keep))
            .unwrap();
        assert_eq!(id, "given");
        assert_eq!(config.profiles[0].api_key, "");
    }

    #[test]
    fn upsert_rejects_blank_name_and_model() {
        let mut config = AiConfigFile::default();

        let mut blank_name = sample_input(None, ApiKeyUpdate::Keep);
        blank_name.name = "   ".into();
        assert!(matches!(
            config.upsert_profile(blank_name),
            Err(AppError::InvalidRequest(_))
        ));

        let mut blank_model = sample_input(None, ApiKeyUpdate::Keep);
        blank_model.model = String::new();
        assert!(matches!(
            config.upsert_profile(blank_model),
            Err(AppError::InvalidRequest(_))
        ));
        assert!(config.profiles.is_empty());
    }

    #[test]
    fn api_key_update_modes_keep_set_and_clear() {
        let mut config = AiConfigFile::default();
        let id = config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Set { value: "sk-original".into() }))
            .unwrap();
        assert_eq!(config.profiles[0].api_key, "sk-original");

        config
            .upsert_profile(sample_input(Some(&id), ApiKeyUpdate::Keep))
            .unwrap();
        assert_eq!(config.profiles[0].api_key, "sk-original");

        config
            .upsert_profile(sample_input(Some(&id), ApiKeyUpdate::Set { value: "sk-replaced".into() }))
            .unwrap();
        assert_eq!(config.profiles[0].api_key, "sk-replaced");

        config
            .upsert_profile(sample_input(Some(&id), ApiKeyUpdate::Clear))
            .unwrap();
        assert_eq!(config.profiles[0].api_key, "");
    }

    #[test]
    fn view_hides_the_plaintext_key() {
        let mut config = AiConfigFile::default();
        config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Set { value: "sk-0123456789abcdef".into() }))
            .unwrap();

        let view = config.view();
        assert!(view.profiles[0].has_api_key);
        assert_eq!(view.profiles[0].api_key_preview.as_deref(), Some("sk-···cdef"));

        let json = serde_json::to_value(&view).unwrap();
        assert!(json["profiles"][0].get("apiKey").is_none());
        assert_eq!(json["profiles"][0]["hasApiKey"], true);
    }

    #[test]
    fn mask_api_key_masks_blank_short_and_multibyte_keys() {
        assert_eq!(mask_api_key(""), None);
        assert_eq!(mask_api_key("   "), None);
        assert_eq!(mask_api_key("short"), Some("····".into()));
        assert_eq!(mask_api_key("12345678"), Some("····".into()));
        assert_eq!(mask_api_key("123456789"), Some("123···6789".into()));
        assert_eq!(mask_api_key("  sk-abcdefghijkl  "), Some("sk-···ijkl".into()));
    }

    #[test]
    fn mask_api_key_is_multibyte_safe() {
        // Slicing happens on a `Vec<char>`, so 3-byte characters must not panic.
        assert_eq!(mask_api_key("中文密钥中文密钥"), Some("····".into()));
        assert_eq!(
            mask_api_key("中文密钥中文密钥中文"),
            Some("中文密···密钥中文".to_string())
        );
    }

    #[test]
    fn delete_profile_clears_default_role_ids() {
        let mut config = AiConfigFile::default();
        let commit_id = config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Keep))
            .unwrap();
        let review_id = config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Keep))
            .unwrap();
        let kept_id = config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Keep))
            .unwrap();
        config.preferences.default_commit_profile_id = Some(commit_id.clone());
        config.preferences.default_review_profile_id = Some(review_id.clone());

        config.delete_profile(&commit_id);
        assert_eq!(config.preferences.default_commit_profile_id, None);
        assert_eq!(
            config.preferences.default_review_profile_id,
            Some(review_id.clone())
        );

        config.delete_profile(&review_id);
        assert_eq!(config.preferences.default_review_profile_id, None);
        assert!(config.profiles.iter().any(|profile| profile.id == kept_id));
    }

    #[cfg(unix)]
    #[test]
    fn saved_config_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("ai-config.json");
        let mut config = AiConfigFile::default();
        config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Set { value: "sk-secret".into() }))
            .unwrap();
        config.save(&path).unwrap();

        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert!(!dir.path().join("ai-config.json.tmp").exists());
    }

    #[test]
    fn resolved_profile_borrows_the_stored_key_for_keep() {
        let mut config = AiConfigFile::default();
        let id = config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Set { value: "sk-stored".into() }))
            .unwrap();

        let keep = config.resolved_profile(&sample_input(Some(&id), ApiKeyUpdate::Keep));
        assert_eq!(keep.api_key, "sk-stored");
        assert_eq!(keep.id, id);

        let clear = config.resolved_profile(&sample_input(Some(&id), ApiKeyUpdate::Clear));
        assert_eq!(clear.api_key, "");

        let set = config.resolved_profile(&sample_input(Some(&id), ApiKeyUpdate::Set { value: "sk-new".into() }));
        assert_eq!(set.api_key, "sk-new");

        // An unsaved form has no stored profile to borrow from.
        let new_form = config.resolved_profile(&sample_input(None, ApiKeyUpdate::Keep));
        assert_eq!(new_form.api_key, "");
        assert_eq!(new_form.id, "");
    }

    #[test]
    fn api_key_update_deserializes_from_tagged_json() {        let keep: ApiKeyUpdate = serde_json::from_str(r#"{"mode":"keep"}"#).unwrap();
        assert_eq!(keep, ApiKeyUpdate::Keep);
        let set: ApiKeyUpdate = serde_json::from_str(r#"{"mode":"set","value":"sk-1"}"#).unwrap();
        assert_eq!(set, ApiKeyUpdate::Set { value: "sk-1".into() });
        let clear: ApiKeyUpdate = serde_json::from_str(r#"{"mode":"clear"}"#).unwrap();
        assert_eq!(clear, ApiKeyUpdate::Clear);
    }

    /// The frontend DTOs in `src/types/ipc.ts` are camelCase, so any renamed
    /// field here silently breaks the IPC payload.
    #[test]
    fn view_serializes_with_the_camel_case_ipc_keys() {
        let mut config = AiConfigFile::default();
        config
            .upsert_profile(sample_input(None, ApiKeyUpdate::Set { value: "sk-0123456789abcdef".into() }))
            .unwrap();
        let json = serde_json::to_value(config.view()).unwrap();

        let mut profile_keys: Vec<String> = json["profiles"][0]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        profile_keys.sort();
        assert_eq!(
            profile_keys,
            vec![
                "apiKeyPreview",
                "baseUrl",
                "hasApiKey",
                "id",
                "maxTokens",
                "model",
                "name",
                "provider",
                "temperature",
                "timeoutSecs",
            ]
        );
        assert_eq!(json["profiles"][0]["provider"], "openaiCompatible");

        let mut pref_keys: Vec<String> = json["preferences"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        pref_keys.sort();
        assert_eq!(
            pref_keys,
            vec![
                "commitLanguage",
                "conventionalCommits",
                "customCommitInstructions",
                "customReviewInstructions",
                "defaultCommitProfileId",
                "defaultReviewProfileId",
                "includeRecentCommits",
                "reviewBeforeCommit",
            ]
        );
        assert_eq!(json["preferences"]["commitLanguage"], "auto");
        assert_eq!(json["preferences"]["includeRecentCommits"], 8);
        assert!(json["preferences"]["defaultCommitProfileId"].is_null());
    }
}
