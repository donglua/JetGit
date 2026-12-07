//! Prompt construction, commit-message cleaning and tolerant review parsing.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ai::config::{AiPreferences, CommitLanguage};
use crate::ai::context::{AiDiffStats, BuiltDiffContext};

/// Follow-ups only ever circle back to the handful of turns that are still on
/// screen; sending the whole conversation would grow the request without bound.
const FOLLOWUP_HISTORY_TURNS: usize = 12;

/// Shown instead of a summary when the model ignored the JSON contract, so the
/// panel can render the raw Markdown report without looking broken.
const UNSTRUCTURED_SUMMARY: &str = "AI review completed (unstructured response)";

const COMMIT_SYSTEM_RULES: &str = concat!(
    "You are a senior software engineer writing the commit message for a set of Git changes.\n",
    "\n",
    "Output rules:\n",
    "- Reply with the commit message only: no explanation, no preamble, no Markdown code fence and no \"Commit message:\" label.\n",
    "- The first line is the subject: at most 72 characters, imperative mood, stating what changed and why it matters.\n",
    "- When the changes cover several independent points, leave one blank line after the subject and then list 2-4 of them, one per line, each starting with \"- \".\n",
    "- A single-purpose change gets the subject line alone.\n",
);

const CONVENTIONAL_COMMITS_RULES: &str = concat!(
    "\nFormat — Conventional Commits:\n",
    "- Start the subject with `<type>(<scope>): <subject>`, the scope being optional, for example `feat(ai): stream review tokens`.\n",
    "- Allowed types: feat, fix, refactor, perf, docs, test, chore, build, ci.\n",
    "- Mark a breaking change with `!` after the type or scope, for example `refactor!: drop the legacy diff parser`.\n",
);

const REVIEW_SYSTEM_RULES: &str = concat!(
    "You are a senior software engineer reviewing a Git diff before it is committed.\n",
    "\n",
    "Review priorities, highest first:\n",
    "- real bugs: wrong logic, off-by-one, inverted conditions, ignored error paths and unhandled None/undefined.\n",
    "- edge cases: empty input, boundary values, missing fields and unusual but reachable state.\n",
    "- concurrency: races, deadlocks, shared state mutated without synchronisation.\n",
    "- security: injection, path traversal, unvalidated input, leaked secrets and missing authorisation checks.\n",
    "- resource leaks: files, sockets, subscriptions and listeners that are never released.\n",
    "- performance regressions in hot paths.\n",
    "- breaking changes to public APIs, serialized shapes and persisted state.\n",
    "\n",
    "Do not report pure formatting or naming preferences, and do not restate what the diff already shows. Report only issues you can point at in the diff.\n",
);

const REVIEW_OUTPUT_RULES: &str = concat!(
    "Output format — return exactly one JSON object and nothing else, with no prose before or after it and no Markdown fence:\n",
    r#"{
  "verdict": "pass" | "warning" | "highRisk",
  "summary": "two or three sentences on the overall risk of this change",
  "findings": [
    {
      "id": "f1",
      "severity": "error" | "warning" | "info",
      "category": "bug" | "security" | "performance" | "logic" | "style",
      "title": "one-line statement of the problem",
      "file": "path exactly as written in the diff header, without the a/ and b/ prefixes",
      "line": 42,
      "endLine": 45,
      "explanation": "why this is a problem and what can go wrong",
      "suggestion": "the concrete fix, or null",
      "codeSnippet": "the corrected lines, or null"
    }
  ]
}
"#,
    "\n",
    "Field rules:\n",
    "- severity \"error\" must be fixed before merging, \"warning\" is a likely problem, \"info\" is a suggestion.\n",
    "- line and endLine are line numbers in the new version of the file, counting from the @@ hunk header; use null for a file-wide finding.\n",
    "- file must match a path that appears in the diff exactly.\n",
    "- Use an empty findings array and the verdict \"pass\" when the change is sound.\n",
);

const FOLLOWUP_SYSTEM_RULES: &str = concat!(
    "You are answering follow-up questions about a Git diff you already reviewed.\n",
    "The diff and your review summary are supplied below; ground every answer in them and name concrete files and line numbers.\n",
    "Be concise and concrete: state the code, the risk and the fix. Do not repeat the whole review. Reply in Markdown.\n",
);

const ADDITIONAL_RULES_HEADER: &str = "Additional project rules:\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChatRole {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewVerdict {
    Pass,
    Warning,
    HighRisk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewSeverity {
    Error,
    Warning,
    Info,
}

impl ReviewSeverity {
    /// The order the review panel lists findings in: what must be fixed first.
    fn rank(self) -> u8 {
        match self {
            ReviewSeverity::Error => 0,
            ReviewSeverity::Warning => 1,
            ReviewSeverity::Info => 2,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewCategory {
    Bug,
    Security,
    Performance,
    Logic,
    Style,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFinding {
    pub id: String,
    pub severity: ReviewSeverity,
    pub category: ReviewCategory,
    pub title: String,
    pub file: String,
    pub line: Option<u32>,
    pub end_line: Option<u32>,
    pub explanation: String,
    pub suggestion: Option<String>,
    pub code_snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewResult {
    pub session_id: String,
    pub verdict: ReviewVerdict,
    pub summary: String,
    pub findings: Vec<ReviewFinding>,
    pub raw_markdown: Option<String>,
    pub diff_stats: AiDiffStats,
    pub profile_name: String,
    pub model: String,
    pub latency_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReviewPayload {
    #[serde(default)]
    verdict: Option<String>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    findings: Option<Vec<RawFinding>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFinding {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    severity: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    line: Option<Value>,
    #[serde(default, alias = "end_line")]
    end_line: Option<Value>,
    #[serde(default)]
    explanation: Option<String>,
    #[serde(default)]
    suggestion: Option<String>,
    #[serde(default, alias = "code_snippet")]
    code_snippet: Option<String>,
}

pub fn build_commit_messages(
    prefs: &AiPreferences,
    ctx: &BuiltDiffContext,
    recent_commits: &[String],
    previous_head_msg: Option<&str>,
) -> Vec<ChatMessage> {
    let mut system = String::from(COMMIT_SYSTEM_RULES);
    if prefs.conventional_commits {
        system.push_str(CONVENTIONAL_COMMITS_RULES);
    }
    system.push('\n');
    system.push_str(commit_language_rule(prefs.commit_language));
    system.push('\n');
    append_custom_rules(&mut system, &prefs.custom_commit_instructions);

    let mut user = String::new();
    let recent: Vec<&str> = recent_commits
        .iter()
        .take(prefs.include_recent_commits as usize)
        .map(|subject| subject.trim())
        .filter(|subject| !subject.is_empty())
        .collect();
    if !recent.is_empty() {
        user.push_str("Recent commit subjects, for style reference only — do not repeat them:\n");
        for subject in recent {
            user.push_str("- ");
            user.push_str(subject);
            user.push('\n');
        }
        user.push('\n');
    }
    if let Some(head) = previous_head_msg
        .map(str::trim)
        .filter(|head| !head.is_empty())
    {
        user.push_str(
            "Message of the commit being amended (rewrite it so it describes the full new change set):\n",
        );
        user.push_str(head);
        user.push_str("\n\n");
    }
    append_diff_context(&mut user, ctx);

    vec![
        ChatMessage {
            role: ChatRole::System,
            content: system,
        },
        ChatMessage {
            role: ChatRole::User,
            content: user,
        },
    ]
}

pub fn build_review_messages(prefs: &AiPreferences, ctx: &BuiltDiffContext) -> Vec<ChatMessage> {
    let mut system = String::from(REVIEW_SYSTEM_RULES);
    system.push('\n');
    system.push_str(REVIEW_OUTPUT_RULES);
    system.push('\n');
    system.push_str(review_language_rule(prefs.commit_language));
    system.push('\n');
    append_custom_rules(&mut system, &prefs.custom_review_instructions);

    let mut user = String::new();
    append_diff_context(&mut user, ctx);

    vec![
        ChatMessage {
            role: ChatRole::System,
            content: system,
        },
        ChatMessage {
            role: ChatRole::User,
            content: user,
        },
    ]
}

pub fn build_followup_messages(
    prefs: &AiPreferences,
    diff_text: &str,
    review_summary_json: &str,
    history: &[(ChatRole, String)],
    user_question: &str,
) -> Vec<ChatMessage> {
    let mut system = String::from(FOLLOWUP_SYSTEM_RULES);
    system.push('\n');
    system.push_str(review_language_rule(prefs.commit_language));
    system.push('\n');
    append_custom_rules(&mut system, &prefs.custom_review_instructions);

    let mut messages = Vec::with_capacity(FOLLOWUP_HISTORY_TURNS + 3);
    messages.push(ChatMessage {
        role: ChatRole::System,
        content: system,
    });
    messages.push(ChatMessage {
        role: ChatRole::User,
        content: format!(
            "Diff under review:\n{}\n\nReview summary (JSON):\n{}",
            diff_text.trim_end(),
            review_summary_json.trim()
        ),
    });
    let skip = history.len().saturating_sub(FOLLOWUP_HISTORY_TURNS);
    for (role, content) in history.iter().skip(skip) {
        messages.push(ChatMessage {
            role: *role,
            content: content.clone(),
        });
    }
    messages.push(ChatMessage {
        role: ChatRole::User,
        content: user_question.trim().to_string(),
    });
    messages
}

pub fn clean_commit_message(raw: &str) -> String {
    strip_wrapping_fence(raw.trim()).trim().to_string()
}

pub fn parse_review_response(
    raw: &str,
    session_id: String,
    diff_stats: AiDiffStats,
    profile_name: String,
    model: String,
    latency_ms: u64,
) -> AiReviewResult {
    let parsed = serde_json::from_str::<RawReviewPayload>(raw.trim())
        .ok()
        .or_else(|| {
            extract_json_candidate(raw)
                .and_then(|candidate| serde_json::from_str::<RawReviewPayload>(candidate).ok())
        });

    let Some(payload) = parsed else {
        return AiReviewResult {
            session_id,
            verdict: ReviewVerdict::Warning,
            summary: UNSTRUCTURED_SUMMARY.to_string(),
            findings: Vec::new(),
            raw_markdown: Some(raw.trim().to_string()),
            diff_stats,
            profile_name,
            model,
            latency_ms,
        };
    };

    let mut findings: Vec<ReviewFinding> = payload
        .findings
        .unwrap_or_default()
        .into_iter()
        .map(ReviewFinding::from)
        .collect();
    findings.sort_by_key(|finding| finding.severity.rank());
    assign_missing_ids(&mut findings);

    AiReviewResult {
        session_id,
        verdict: normalize_verdict(payload.verdict.as_deref()),
        summary: payload.summary.unwrap_or_default().trim().to_string(),
        findings,
        raw_markdown: None,
        diff_stats,
        profile_name,
        model,
        latency_ms,
    }
}

impl From<RawFinding> for ReviewFinding {
    fn from(raw: RawFinding) -> Self {
        Self {
            id: raw.id.unwrap_or_default().trim().to_string(),
            severity: normalize_severity(raw.severity.as_deref()),
            category: normalize_category(raw.category.as_deref()),
            title: raw.title.unwrap_or_default().trim().to_string(),
            file: raw.file.unwrap_or_default().trim().to_string(),
            line: coerce_line(raw.line.as_ref()),
            end_line: coerce_line(raw.end_line.as_ref()),
            explanation: raw.explanation.unwrap_or_default().trim().to_string(),
            suggestion: normalize_optional_text(raw.suggestion),
            code_snippet: normalize_optional_text(raw.code_snippet),
        }
    }
}

fn append_diff_context(user: &mut String, ctx: &BuiltDiffContext) {
    user.push_str("Changed files:\n");
    user.push_str(ctx.summary_table.trim_end());
    user.push_str("\n\nDiff:\n");
    user.push_str(ctx.diff_text.trim_end());
    user.push('\n');
}

fn append_custom_rules(system: &mut String, custom: &str) {
    let custom = custom.trim();
    if custom.is_empty() {
        return;
    }
    system.push('\n');
    system.push_str(ADDITIONAL_RULES_HEADER);
    system.push_str(custom);
    system.push('\n');
}

fn commit_language_rule(language: CommitLanguage) -> &'static str {
    match language {
        CommitLanguage::Auto => {
            "Language: write the message in the language of the recent commit subjects supplied below; use concise English when none are supplied."
        }
        CommitLanguage::Zh => "Language: write the message in Simplified Chinese (简体中文).",
        CommitLanguage::En => "Language: write the message in English.",
    }
}

fn review_language_rule(language: CommitLanguage) -> &'static str {
    match language {
        CommitLanguage::En => {
            "Language: write summary, title, explanation and suggestion in English; keep JSON keys and severity/category values in English."
        }
        CommitLanguage::Auto | CommitLanguage::Zh => {
            "Language: write summary, title, explanation and suggestion in Simplified Chinese (简体中文); keep JSON keys and severity/category values in English."
        }
    }
}

/// Removes one fence that wraps the whole reply. Models add a fence even when
/// told not to, and a language tag lands on the opening line.
fn strip_wrapping_fence(text: &str) -> &str {
    let Some(rest) = text.strip_prefix("```") else {
        return text;
    };
    let Some((_tag, body)) = rest.split_once('\n') else {
        return text;
    };
    let body = body.trim_end();
    match body.strip_suffix("```") {
        Some(inner) => inner.trim(),
        None => text,
    }
}

fn extract_json_candidate(raw: &str) -> Option<&str> {
    find_fence_body(raw, true)
        .or_else(|| find_fence_body(raw, false))
        .or_else(|| brace_span(raw))
}

fn find_fence_body(raw: &str, require_json_tag: bool) -> Option<&str> {
    let mut cursor = 0;
    while let Some(offset) = raw[cursor..].find("```") {
        let tag_start = cursor + offset + 3;
        let newline = tag_start + raw[tag_start..].find('\n')?;
        let tag = raw[tag_start..newline].trim();
        let body_start = newline + 1;
        let close = body_start + raw[body_start..].find("```")?;
        let tagged_as_json = tag.to_ascii_lowercase().starts_with("json");
        if tagged_as_json || (!require_json_tag && tag.is_empty()) {
            return Some(raw[body_start..close].trim());
        }
        cursor = close + 3;
    }
    None
}

fn brace_span(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    (end > start).then(|| &raw[start..=end])
}

/// Lowercases and drops the separators models sprinkle into enum values, so
/// `high_risk`, `High Risk` and `highRisk` all collapse to one token.
fn normalize_token(raw: &str) -> String {
    raw.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
/// An unrecognised verdict still has to render something, and claiming `pass`
/// for a review nobody understood would hide real risk.
fn normalize_verdict(raw: Option<&str>) -> ReviewVerdict {
    match raw.map(normalize_token).as_deref() {
        Some("pass") | Some("passed") | Some("ok") | Some("clean") => ReviewVerdict::Pass,
        Some("highrisk") | Some("critical") | Some("blocker") | Some("fail") | Some("failed") => {
            ReviewVerdict::HighRisk
        }
        _ => ReviewVerdict::Warning,
    }
}

/// Unknown severities become `warning`: `error` blocks the commit, and `info`
/// would let a real problem drop out of the default filter.
fn normalize_severity(raw: Option<&str>) -> ReviewSeverity {
    match raw.map(normalize_token).as_deref() {
        Some("error") | Some("err") | Some("critical") | Some("blocker") | Some("high") => {
            ReviewSeverity::Error
        }
        Some("info") | Some("low") | Some("note") | Some("nit") | Some("suggestion") => {
            ReviewSeverity::Info
        }
        _ => ReviewSeverity::Warning,
    }
}

/// An unknown category stays out of `bug` and `style`, both of which the panel
/// filters on and the user therefore reads as a deliberate classification.
fn normalize_category(raw: Option<&str>) -> ReviewCategory {
    match raw.map(normalize_token).as_deref() {
        Some("bug") | Some("defect") | Some("correctness") => ReviewCategory::Bug,
        Some("security") | Some("vulnerability") => ReviewCategory::Security,
        Some("performance") | Some("perf") => ReviewCategory::Performance,
        Some("style") | Some("format") | Some("formatting") | Some("naming") => {
            ReviewCategory::Style
        }
        _ => ReviewCategory::Logic,
    }
}

fn coerce_line(value: Option<&Value>) -> Option<u32> {
    let value = value?;
    let number = match value {
        Value::Number(number) => number.as_u64().or_else(|| {
            number
                .as_f64()
                .filter(|float| *float >= 0.0)
                .map(|float| float as u64)
        })?,
        Value::String(text) => text.trim().parse::<u64>().ok()?,
        _ => return None,
    };
    u32::try_from(number).ok()
}

fn normalize_optional_text(value: Option<String>) -> Option<String> {
    let value = value?;
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("null")
        || trimmed.eq_ignore_ascii_case("none")
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// Findings without an id still need one the panel can dismiss; numbering them
/// after the sort keeps `f1` on the finding shown first.
fn assign_missing_ids(findings: &mut [ReviewFinding]) {
    let mut used: HashSet<String> = findings
        .iter()
        .map(|finding| finding.id.clone())
        .filter(|id| !id.is_empty())
        .collect();
    let mut next = 1;
    for finding in findings.iter_mut() {
        if !finding.id.is_empty() {
            continue;
        }
        while used.contains(&format!("f{next}")) {
            next += 1;
        }
        let id = format!("f{next}");
        used.insert(id.clone());
        finding.id = id;
        next += 1;
    }
}

#[cfg(test)]
mod tests {
    use crate::ai::context::{AiSkippedFile, AiSkippedReason};

    /// The panel and the store read these keys verbatim from `src/types/ipc.ts`,
    /// so the serialized shape is part of the contract, not an implementation detail.
    #[test]
    fn review_result_serializes_with_the_camel_case_ipc_keys() {
        let stats = AiDiffStats {
            included_files: 1,
            total_files: 2,
            truncated_files: vec!["big.ts".into()],
            skipped_files: vec![AiSkippedFile { path: "pnpm-lock.yaml".into(), reason: AiSkippedReason::Lockfile }],
            diff_hash: "abc".into(),
            char_count: 10,
        };
        let raw = r#"{"verdict":"high_risk","summary":"One issue","findings":[
            {"severity":"ERROR","category":"security","title":"Leak","file":"src/a.ts",
             "line":3,"endLine":5,"explanation":"because","suggestion":"fix it","codeSnippet":"x()"}]}"#;
        let result = super::parse_review_response(
            raw, "s1".into(), stats, "Fast".into(), "m1".into(), 42,
        );
        let json = serde_json::to_value(&result).unwrap();

        let mut keys: Vec<String> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, vec![
            "diffStats", "findings", "latencyMs", "model", "profileName", "rawMarkdown",
            "sessionId", "summary", "verdict",
        ]);
        assert_eq!(json["verdict"], "highRisk");
        assert_eq!(json["sessionId"], "s1");
        assert_eq!(json["latencyMs"], 42);
        assert!(json["rawMarkdown"].is_null());

        let mut finding_keys: Vec<String> = json["findings"][0].as_object().unwrap().keys().cloned().collect();
        finding_keys.sort();
        assert_eq!(finding_keys, vec![
            "category", "codeSnippet", "endLine", "explanation", "file", "id", "line",
            "severity", "suggestion", "title",
        ]);
        assert_eq!(json["findings"][0]["severity"], "error");
        assert_eq!(json["findings"][0]["category"], "security");
        assert_eq!(json["findings"][0]["endLine"], 5);

        let mut stats_keys: Vec<String> = json["diffStats"].as_object().unwrap().keys().cloned().collect();
        stats_keys.sort();
        assert_eq!(stats_keys, vec![
            "charCount", "diffHash", "includedFiles", "skippedFiles", "totalFiles", "truncatedFiles",
        ]);
        assert_eq!(json["diffStats"]["skippedFiles"][0]["reason"], "lockfile");
    }

    #[test]
    fn preferences_serialize_with_the_camel_case_ipc_keys() {
        let prefs = crate::ai::config::AiPreferences::default();
        let json = serde_json::to_value(&prefs).unwrap();
        let mut keys: Vec<String> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, vec![
            "commitLanguage", "conventionalCommits", "customCommitInstructions",
            "customReviewInstructions", "defaultCommitProfileId", "defaultReviewProfileId",
            "includeRecentCommits", "reviewBeforeCommit",
        ]);
        assert_eq!(json["commitLanguage"], "auto");
    }

    use super::*;
    use crate::ai::context::AiDiffStats;

    fn diff_stats() -> AiDiffStats {
        AiDiffStats {
            included_files: 1,
            total_files: 1,
            truncated_files: Vec::new(),
            skipped_files: Vec::new(),
            diff_hash: "0123456789abcdef".into(),
            char_count: 96,
        }
    }

    fn diff_context() -> BuiltDiffContext {
        BuiltDiffContext {
            summary_table: "path | status | +added/-deleted\nsrc/review.rs | modified | +2/-0".into(),
            diff_text: "--- a/src/review.rs\n+++ b/src/review.rs\n@@ -1,2 +1,3 @@\n fn parse() {}\n+fn clean() {}\n".into(),
            stats: diff_stats(),
        }
    }

    fn preferences() -> AiPreferences {
        AiPreferences {
            commit_language: CommitLanguage::Zh,
            conventional_commits: true,
            include_recent_commits: 2,
            custom_commit_instructions: "Avoid ticket numbers in the subject.".into(),
            custom_review_instructions: "Treat missing tests as an info-level finding.".into(),
            ..Default::default()
        }
    }

    #[test]
    fn cleans_markdown_fences_from_commit_message() {
        assert_eq!(
            clean_commit_message("```text\nfeat(ai): add review\n```"),
            "feat(ai): add review"
        );
        assert_eq!(
            clean_commit_message("  ```json\nfix: keep the draft\n```\n\n"),
            "fix: keep the draft"
        );

        let multiline = "refactor(commit): rebuild the draft flow\n\n- restore the previous buffer on cancel\n- skip the watcher refresh while streaming";
        assert_eq!(clean_commit_message(multiline), multiline);
        assert_eq!(clean_commit_message("  \n\n"), "");
    }

    #[test]
    fn parses_valid_review_json_and_normalizes_verdict() {
        let raw = r#"{
            "verdict": "high_risk",
            "summary": "Two problems around the query builder.",
            "findings": [
                {"severity": "INFO", "category": "Style", "title": "naming", "file": "src/a.rs", "line": 3, "explanation": "short name"},
                {"severity": "ERROR", "category": "Security", "title": "sql injection", "file": "src/db.rs", "line": 42, "endLine": 44, "explanation": "input concatenated into SQL", "suggestion": "use parameters", "codeSnippet": null},
                {"severity": "Warning", "category": "performance", "title": "n+1 query", "file": "src/b.rs", "line": null, "explanation": "query per row", "suggestion": "batch"}
            ]
        }"#;

        let result = parse_review_response(
            raw,
            "session-1".into(),
            diff_stats(),
            "DeepSeek".into(),
            "deepseek-chat".into(),
            812,
        );

        assert_eq!(result.session_id, "session-1");
        assert_eq!(result.verdict, ReviewVerdict::HighRisk);
        assert_eq!(result.profile_name, "DeepSeek");
        assert_eq!(result.model, "deepseek-chat");
        assert_eq!(result.latency_ms, 812);
        assert_eq!(result.diff_stats.diff_hash, "0123456789abcdef");
        assert_eq!(result.raw_markdown, None);
        assert_eq!(result.summary, "Two problems around the query builder.");

        let severities: Vec<ReviewSeverity> = result
            .findings
            .iter()
            .map(|finding| finding.severity)
            .collect();
        assert_eq!(
            severities,
            vec![
                ReviewSeverity::Error,
                ReviewSeverity::Warning,
                ReviewSeverity::Info
            ]
        );

        let top = &result.findings[0];
        assert_eq!(top.category, ReviewCategory::Security);
        assert_eq!(top.title, "sql injection");
        assert_eq!(top.file, "src/db.rs");
        assert_eq!(top.line, Some(42));
        assert_eq!(top.end_line, Some(44));
        assert_eq!(top.suggestion.as_deref(), Some("use parameters"));
        assert_eq!(top.code_snippet, None);

        let ids: Vec<&str> = result
            .findings
            .iter()
            .map(|finding| finding.id.as_str())
            .collect();
        assert_eq!(ids, vec!["f1", "f2", "f3"]);
        assert_eq!(result.findings[2].category, ReviewCategory::Style);
        assert_eq!(result.findings[1].line, None);
    }

    #[test]
    fn parses_fenced_json_with_surrounding_prose() {
        let raw = r#"这是本次变更的审查结果，请重点看第一处：

```json
{
  "verdict": "Pass",
  "summary": "整体实现清晰，只有一个小的健壮性问题。",
  "findings": [
    {"id": "keep-1", "severity": "info", "category": "logic", "title": "建议复用已解析的路径", "file": "src/review.rs", "line": "7", "explanation": "重复解析同一路径两次。"}
  ]
}
```

如果需要我给出完整补丁，请继续追问。"#;

        let result = parse_review_response(
            raw,
            "session-2".into(),
            diff_stats(),
            "Claude".into(),
            "claude-sonnet-4-5".into(),
            1500,
        );

        assert_eq!(result.verdict, ReviewVerdict::Pass);
        assert_eq!(result.findings.len(), 1);
        assert_eq!(result.findings[0].id, "keep-1");
        assert_eq!(result.findings[0].file, "src/review.rs");
        assert_eq!(result.findings[0].line, Some(7));
        assert_eq!(result.findings[0].category, ReviewCategory::Logic);
        assert_eq!(result.raw_markdown, None);
    }

    #[test]
    fn falls_back_to_raw_markdown_on_malformed_json() {
        let raw = r#"## 审查报告

发现 2 处需要关注：

1. `src/db.rs:42` 直接把用户输入拼进 SQL，存在注入风险。
2. `src/b.rs` 在循环里发起查询，行数多时会明显变慢。

整体评级：warning。"#;

        let result = parse_review_response(
            raw,
            "session-3".into(),
            diff_stats(),
            "Local".into(),
            "qwen2.5-coder".into(),
            320,
        );

        assert_eq!(result.verdict, ReviewVerdict::Warning);
        assert_eq!(result.summary, UNSTRUCTURED_SUMMARY);
        assert!(result.findings.is_empty());
        assert_eq!(result.raw_markdown.as_deref(), Some(raw.trim()));
        assert_eq!(result.session_id, "session-3");
    }

    #[test]
    fn prompt_builders_include_preferences_and_recent_history() {
        let prefs = preferences();
        let recent = vec![
            "feat(ai): stream review tokens".to_string(),
            "fix: keep the draft on cancel".to_string(),
            "chore: bump tauri".to_string(),
        ];

        let messages = build_commit_messages(
            &prefs,
            &diff_context(),
            &recent,
            Some("feat(ai): stream review tokens\n\n- old body"),
        );
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, ChatRole::System);
        assert_eq!(messages[1].role, ChatRole::User);

        let system = &messages[0].content;
        assert!(system.contains("Conventional Commits"));
        assert!(system.contains("feat, fix, refactor, perf, docs, test, chore, build, ci"));
        assert!(system.contains("Simplified Chinese"));
        assert!(system.contains("Additional project rules:\nAvoid ticket numbers in the subject."));
        assert!(system.contains("72 characters"));

        let user = &messages[1].content;
        assert!(user.contains("feat(ai): stream review tokens"));
        assert!(user.contains("fix: keep the draft on cancel"));
        assert!(!user.contains("chore: bump tauri"));
        assert!(user.contains("Message of the commit being amended"));
        assert!(user.contains("- old body"));
        assert!(user.contains("Changed files:\npath | status"));
        assert!(user.contains("src/review.rs | modified"));
        assert!(user.contains("Diff:\n--- a/src/review.rs"));

        let english = AiPreferences {
            commit_language: CommitLanguage::En,
            conventional_commits: false,
            ..preferences()
        };
        let english_system =
            &build_commit_messages(&english, &diff_context(), &[], None)[0].content;
        assert!(english_system.contains("Language: write the message in English."));
        assert!(!english_system.contains("Conventional Commits"));

        let review_messages = build_review_messages(&prefs, &diff_context());
        let review_system = &review_messages[0].content;
        assert!(review_system.contains("\"highRisk\""));
        assert!(review_system.contains("\"endLine\""));
        assert!(review_system.contains("exactly one JSON object"));
        assert!(review_system.contains("Simplified Chinese"));
        assert!(review_system.contains("Treat missing tests as an info-level finding."));
        assert!(review_messages[1]
            .content
            .contains("Diff:\n--- a/src/review.rs"));

        let history = vec![
            (ChatRole::User, "为什么这里是高危？".to_string()),
            (ChatRole::Assistant, "因为输入直接进入了 SQL。".to_string()),
        ];
        let followup = build_followup_messages(
            &prefs,
            &diff_context().diff_text,
            "{\"verdict\":\"highRisk\"}",
            &history,
            "  有没有更小的修复方案？  ",
        );
        assert_eq!(followup.len(), 5);
        assert_eq!(followup[0].role, ChatRole::System);
        assert!(followup[1].content.contains("Diff under review:"));
        assert!(followup[1].content.contains("{\"verdict\":\"highRisk\"}"));
        assert_eq!(followup[2].role, ChatRole::User);
        assert_eq!(followup[2].content, "为什么这里是高危？");
        assert_eq!(followup[3].role, ChatRole::Assistant);
        assert_eq!(followup[4].content, "有没有更小的修复方案？");
    }

    #[test]
    fn cleans_untagged_fence_and_preserves_interior_lines() {
        assert_eq!(
            clean_commit_message("```\nfeat(ai): dock the review panel\n\n- keep the width\n- restore on reopen\n```"),
            "feat(ai): dock the review panel\n\n- keep the width\n- restore on reopen"
        );
        assert_eq!(
            clean_commit_message("docs: explain the `a```b` token"),
            "docs: explain the `a```b` token"
        );
        assert_eq!(clean_commit_message("```"), "```");
    }
}
