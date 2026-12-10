//! 远端同步：Fetch / Pull / Push 与推送预览。
//!
//! 这些命令单独成文件的理由：它们全都走 [`TimeoutClass::Network`]，超时档位与
//! 本地命令不同，失败模式也不同（鉴权挂死、远端不可达、`non-fast-forward` 拒绝）。
//! 放在 `actions.rs` 里会和 commit/branch 那些纯本地操作混在一起，读者很难一眼
//! 看出「哪些命令可能因为网络卡住而占用写队列」。
//!
//! **强推约束（产品硬约束）**：本模块只提供 `--force-with-lease`，不提供裸
//! `--force`。[`PushOptions`] 里根本没有对应字段，因此调用方无法通过本 API
//! 构造出裸强推 —— 这是刻意的：裸 `--force` 会无条件覆盖远端，在协作仓库里
//! 等于静默删除他人的提交。`--force-with-lease` 至少会在远端被别人推进过时拒绝。

use serde::{Deserialize, Serialize};

use crate::error::{GitError, Result};
use crate::git::history::RawCommit;
use crate::git::repo::{GitRepo, TimeoutClass};

/// 推送预览：告诉用户在按下去之前会发生什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PushPreview {
    /// 将要推往的远端名，例如 `origin`。
    pub remote: String,
    /// 本地分支名；detached HEAD 时为 `(detached)`。
    pub branch: String,
    /// 上游跟踪分支，例如 `origin/main`；未设置时为 `None`。
    pub upstream: Option<String>,
    /// 本地领先上游的提交数。
    pub ahead: usize,
    /// 本地落后上游的提交数。
    pub behind: usize,
    /// 待推送的提交列表（最新在前）。
    pub commits: Vec<RawCommit>,
}

impl PushPreview {
    /// 是否没有需要推送的提交。
    pub fn is_up_to_date(&self) -> bool {
        self.ahead == 0
    }
}

/// 推送参数。
///
/// **没有 `force` 字段**：见模块文档，强推只允许 `--force-with-lease`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushOptions {
    /// 远端名，从 [`GitRepo::list_remotes`] 取得。
    pub remote: String,
    /// 本地分支名。
    pub branch: String,
    /// 是否同时设置上游跟踪（`-u`）。
    pub set_upstream: bool,
    /// 是否使用 `--force-with-lease`。
    pub force_with_lease: bool,
}

impl PushOptions {
    /// 以常见默认值构造：`origin` + 当前分支 + 设置上游 + 不强推。
    pub fn new(remote: impl Into<String>, branch: impl Into<String>) -> Self {
        Self {
            remote: remote.into(),
            branch: branch.into(),
            set_upstream: true,
            force_with_lease: false,
        }
    }
}

/// 一个远端及其 URL。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteInfo {
    pub name: String,
    /// fetch URL；无配置时为空串。
    pub url: String,
}

impl GitRepo {
    // ---------------------------------------------------------------- 只读

    /// 列出远端。
    ///
    /// 用 `git remote -v` 而不是 `git config --get-regexp remote.*.url`：
    /// 前者已按 git 自己的解析规则汇总（含 `insteadOf` 重写），且不会把
    /// `remote.<name>.pushurl` 之类配置行误当成独立远端。
    pub fn list_remotes(&self) -> Result<Vec<RemoteInfo>> {
        let out = self.run_logged(&["remote", "-v"])?;
        if !out.success {
            return Err(GitError::CommandFailed {
                code: out.exit_code,
                stderr: out.stderr,
            });
        }

        // 每个远端有两行（fetch / push），只要 fetch 行即可。
        let mut remotes: Vec<RemoteInfo> = Vec::new();
        for line in out.stdout.lines() {
            let mut parts = line.split_whitespace();
            let (Some(name), Some(url), Some(kind)) = (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if kind != "(fetch)" {
                continue;
            }
            // 同一远端可能出现多行 fetch URL（多 URL 配置），保留第一条。
            if remotes.iter().any(|r| r.name == name) {
                continue;
            }
            remotes.push(RemoteInfo {
                name: name.to_string(),
                url: url.to_string(),
            });
        }
        Ok(remotes)
    }

    /// 解析「默认远端」：优先 `origin`，否则取第一个配置的远端。
    ///
    /// 为什么要有这个回退：既有实现写死 `origin`，在 remote 另有其名的仓库
    /// （常见于从上游 fork 后改名、或单一远端直接叫 `upstream`）里必然失败。
    pub fn default_remote(&self) -> Result<Option<String>> {
        let remotes = self.list_remotes()?;
        if let Some(origin) = remotes.iter().find(|r| r.name == "origin") {
            return Ok(Some(origin.name.clone()));
        }
        Ok(remotes.first().map(|r| r.name.clone()))
    }

    /// 生成推送预览。
    ///
    /// **纯本地计算，绝不联网。**本方法不调用 `fetch`：
    ///
    /// - `fetch` 走 [`TimeoutClass::Network`]（默认 120s），离线、弱网或 SSH
    ///   需要交互时会把弹窗永久挂住；而预览恰恰是用户在动手前需要立刻看到的东西。
    /// - `--force-with-lease` 的判定依赖用户看到的是否可靠。阻塞式自动 fetch
    ///   会让「弹窗打开」这个动作的语义变得不可预期。
    ///
    /// 想拿到联网后的真实数字，由 UI 提供「刷新」按钮显式触发：
    /// `fetch_remote(remote)` → 再次调用本方法。
    ///
    /// **ahead/behind 来源按目标 ref 分流**（见决策 #29）：
    ///
    /// - 目标 remote 等于当前分支的默认 upstream 时，直接复用
    ///   `git status --porcelain=v2 --branch` 给出的 `BranchInfo.ahead/behind`
    ///   —— 状态栏显示的就是这两个数字，复用可以杜绝「状态栏说领先 2、弹窗说
    ///   领先 3」的自相矛盾。
    /// - 否则（用户切到了**别的 remote**，或当前是**尚无 upstream 的新分支**）
    ///   `BranchInfo` 根本拿不到目标计数，必须对目标 ref 跑
    ///   `rev-list --left-right --count`。
    ///
    /// `remote` 传 `None` 时用 [`Self::default_remote`] 的结果。
    pub fn push_preview(&self, remote: Option<&str>) -> Result<PushPreview> {
        let status = self.status()?;
        let branch = status.branch.head.clone();
        let remote = match remote {
            Some(r) => r.to_string(),
            None => self.default_remote()?.unwrap_or_default(),
        };

        // 目标 ref：`<remote>/<branch>`。用它来判断能否复用 BranchInfo。
        let target_ref = if remote.is_empty() {
            None
        } else {
            Some(format!("{remote}/{branch}"))
        };

        // 判断「目标是否就是默认 upstream」：BranchInfo.upstream 形如 `origin/main`。
        let matches_default_upstream = match (&status.branch.upstream, &target_ref) {
            (Some(up), Some(t)) => up == t,
            _ => false,
        };

        let (ahead, behind) = if matches_default_upstream {
            (status.branch.ahead, status.branch.behind)
        } else {
            match &target_ref {
                Some(t) => self.count_ahead_behind(t)?,
                // 没有远端：无法比较，按 0/0 处理，由 UI 提示去配置远端。
                None => (0, 0),
            }
        };

        // 待推提交：目标 ref 存在时取 `<target>..HEAD`，否则（首次推送）取整条历史。
        let commits = if ahead == 0 {
            // 没有待推提交，不必跑 log。
            Vec::new()
        } else {
            let range = match &target_ref {
                Some(t) if self.ref_exists(t) => format!("{t}..HEAD"),
                _ => "HEAD".to_string(),
            };
            self.commits_in_range(&range)?
        };

        Ok(PushPreview {
            remote,
            branch,
            upstream: status.branch.upstream.clone(),
            ahead,
            behind,
            commits,
        })
    }

    /// 对任意目标 ref 统计 ahead/behind。
    ///
    /// `git rev-list --left-right --count <target>...HEAD` 输出两列：
    /// 左列 = 只在 target 上的提交数（即 behind），右列 = 只在 HEAD 上的
    /// （即 ahead）。**顺序容易记反**，因此这里用命名元组返回。
    ///
    /// target 不存在（例如 remote 分支尚未 fetch 过）时返回 `(0, 0)` 而不是
    /// 报错：首次推送就是这个形态，属于正常情况。
    fn count_ahead_behind(&self, target: &str) -> Result<(usize, usize)> {
        if !self.ref_exists(target) {
            return Ok((0, 0));
        }
        let out = self.run_logged(&[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{target}...HEAD"),
        ])?;
        if !out.success {
            return Ok((0, 0));
        }
        let mut it = out.stdout.split_whitespace();
        let behind: usize = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let ahead: usize = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        Ok((ahead, behind))
    }

    /// 某个 ref 是否存在于本地。
    fn ref_exists(&self, name: &str) -> bool {
        self.run_logged(&["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")])
            .map(|o| o.success)
            .unwrap_or(false)
    }

    /// 取 `range` 内的提交，最新在前。
    ///
    /// 复用 `history.rs` 的解析器，保证与 Git 图谱里的行格式完全一致
    /// （同一个 `FIELD_SEP` / `RECORD_SEP` 协定，不会出现两套解析漂移）。
    ///
    /// 格式串里的 `\x1f`（字段分隔）与 `\x1e`（记录分隔）必须与
    /// `history.rs` 的常量一致 —— 用控制字符而不是 `|` / `\t`，是因为提交标题
    /// 与作者名里完全可能出现后者。末尾的 `%x1e` 是关键：`--pretty=format:`
    /// 不会自动追加记录分隔符，缺了它整段输出会被当成一条记录解析。
    fn commits_in_range(&self, range: &str) -> Result<Vec<RawCommit>> {
        let out = self.run_logged(&[
            "log",
            "--pretty=format:%H\x1f%P\x1f%D\x1f%s\x1f%an\x1f%at%x1e",
            range,
        ])?;
        if !out.success {
            // 首次推送时 `HEAD` 可能指向空仓库，此时 `git log` 会失败；
            // 这不是错误，只是没有提交可列。
            return Ok(Vec::new());
        }
        Ok(crate::git::history::parse_log_output(&out.stdout))
    }

    // ---------------------------------------------------------------- 写操作

    /// 抓取远端引用，不改工作区。
    pub fn fetch(&self) -> Result<crate::git::actions::CommandOutcome> {
        self.run_logged_with_timeout(&["fetch", "--all", "--prune"], TimeoutClass::Network)
    }

    /// 抓取指定远端。
    pub fn fetch_remote(&self, remote: &str) -> Result<crate::git::actions::CommandOutcome> {
        self.run_logged_with_timeout(&["fetch", "--prune", remote], TimeoutClass::Network)
    }

    /// 拉取当前分支的上游变更。`rebase = true` 时用 `--rebase`。
    pub fn pull(&self, rebase: bool) -> Result<crate::git::actions::CommandOutcome> {
        let args: &[&str] = if rebase {
            &["pull", "--rebase"]
        } else {
            &["pull"]
        };
        self.run_logged_with_timeout(args, TimeoutClass::Network)
    }

    /// 推送当前分支（兼容入口）。
    ///
    /// 与旧实现的差别：**不再写死 `origin`**，改为解析默认远端；仓库没有任何
    /// 远端时明确报错，而不是让 git 抛一句难懂的
    /// `fatal: 'origin' does not appear to be a git repository`。
    pub fn push(&self, set_upstream: bool) -> Result<crate::git::actions::CommandOutcome> {
        self.run_exclusive(|| {
            let Some(remote) = self.default_remote()? else {
                return Err(GitError::CommandFailed {
                    code: None,
                    stderr: "仓库没有配置任何远端，无法推送。请先 `git remote add <name> <url>`"
                        .to_string(),
                });
            };
            let branch = self.current_branch_or_head()?;
            let mut args: Vec<&str> = vec!["push"];
            if set_upstream {
                args.push("-u");
            }
            args.push(&remote);
            args.push(&branch);
            self.run_logged_with_timeout(&args, TimeoutClass::Network)
        })
    }

    /// 按显式选项推送。
    ///
    /// 走 `run_exclusive`：push 会更新 `refs/remotes`，与本地写操作竞争同一个
    /// `.git` 目录；虽然冲突概率低于 `index`，但仍在同一把仓库锁的语义范围内。
    /// 超时（`GitError::Timeout`）会正常退出排他区释放锁 —— 这正是鉴权挂死不
    /// 能拖垮整条写队列的关键。
    pub fn push_with_options(
        &self,
        opts: &PushOptions,
    ) -> Result<crate::git::actions::CommandOutcome> {
        if opts.remote.trim().is_empty() {
            return Err(GitError::CommandFailed {
                code: None,
                stderr: "push 需要指定远端".to_string(),
            });
        }
        if opts.branch.trim().is_empty() {
            return Err(GitError::CommandFailed {
                code: None,
                stderr: "push 需要指定分支".to_string(),
            });
        }

        self.run_exclusive(|| {
            let mut args: Vec<&str> = vec!["push"];
            if opts.set_upstream {
                args.push("-u");
            }
            if opts.force_with_lease {
                args.push("--force-with-lease");
            }
            args.push(&opts.remote);
            // 用 `refs/heads/<branch>` 全名而非裸分支名：裸名在远端存在同名
            // 标签时会触发 git 的歧义警告甚至推错引用。
            let branch_ref = format!("refs/heads/{}", opts.branch);
            args.push(&branch_ref);
            self.run_logged_with_timeout(&args, TimeoutClass::Network)
        })
    }

    /// 推送单个标签。
    ///
    /// 用 `refs/tags/<name>` 全名而不是裸标签名：`git push <remote> <name>` 在
    /// 本地同时存在同名分支与标签时会按 git 的解析顺序（分支优先）推**分支**，
    /// 这是静默推错引用的经典陷阱。全名没有歧义。
    ///
    /// `remote` 传 `None` 时用默认远端。
    pub fn push_tag(
        &self,
        name: &str,
        remote: Option<&str>,
    ) -> Result<crate::git::actions::CommandOutcome> {
        if name.trim().is_empty() {
            return Err(GitError::CommandFailed {
                code: None,
                stderr: "标签名不能为空".to_string(),
            });
        }
        self.run_exclusive(|| {
            let remote = match remote {
                Some(r) => r.to_string(),
                None => self.default_remote()?.unwrap_or_default(),
            };
            if remote.is_empty() {
                return Err(GitError::CommandFailed {
                    code: None,
                    stderr: "仓库没有配置任何远端，无法推送标签".to_string(),
                });
            }
            let tag_ref = format!("refs/tags/{name}");
            self.run_logged_with_timeout(&["push", &remote, &tag_ref], TimeoutClass::Network)
        })
    }

    // ---------------------------------------------------------------- 内部

    /// 当前分支名；detached HEAD 时回退到 `HEAD`。
    fn current_branch_or_head(&self) -> Result<String> {
        let out = self.run_logged(&["rev-parse", "--abbrev-ref", "HEAD"])?;
        if !out.success {
            return Err(GitError::CommandFailed {
                code: out.exit_code,
                stderr: out.stderr,
            });
        }
        let name = out.stdout.trim();
        // detached HEAD 时 `--abbrev-ref` 返回字面量 `HEAD`，此时直接推 HEAD
        // 是合法的（推的是当前提交），语义上也确实是用户想做的。
        Ok(if name.is_empty() { "HEAD" } else { name }.to_string())
    }
}
