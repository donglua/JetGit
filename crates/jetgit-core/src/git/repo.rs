use crate::git::diff::{parse_unified_diff, FileDiff};
use crate::error::{GitError, Result};
use crate::git::patch::{build_partial_patch, LineSelection, PatchDirection};
use crate::git::status::{parse_porcelain_v2_z, RepoStatus};
use crate::write_queue::RepoWriteQueue;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 只读 / 本地写命令的默认超时。
///
/// 这类命令不碰网络，60 秒已经远超正常耗时（即使是大仓库的 `git status`
/// 或 `git log`）。留这么长是因为首次运行时的索引重建可能确实很慢；
/// 再长就没有意义了 —— 那说明仓库或磁盘已经出了问题。
pub const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(60);

/// 网络命令（`push` / `pull` / `fetch`）的默认超时。
///
/// 比只读命令宽松一倍，因为慢速网络下推送一个大 pack 可能耗时数分钟。
/// 取舍：超时太短会误杀正常的大推送，太长则「鉴权挂死」会白等。
/// 120 秒是可接受的分界点 —— 注入的 `GIT_TERMINAL_PROMPT=0` 已让绝大多数
/// 鉴权失败**立刻**报错返回，超时只是兜底「ssh 卡在半开连接」这类无响应场景。
pub const DEFAULT_NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

/// 轮询子进程退出状态的间隔。
///
/// 10ms 在「超时判定精度」与「空转开销」之间取平衡：一次 `git status`
/// 通常 20~50ms 内结束，此时最多多等 10ms，用户完全无感。
const POLL_INTERVAL: Duration = Duration::from_millis(10);

/// 子进程退出后，等待管道读线程把剩余数据搬完的宽限期。
///
/// 正常情况下子进程一退出管道即 EOF，读线程在微秒级完成；
/// 给宽限期是为了防御「git 派生的孙进程仍持有 stdout 管道」这类极端情况 ——
/// 宁可丢掉最后几 KB 输出，也不能让调用方永久阻塞。
const READER_GRACE: Duration = Duration::from_millis(200);

/// 命令的超时类别。只影响「用哪档默认超时」，不改变命令语义。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TimeoutClass {
    /// 纯本地操作。
    Read,
    /// 访问远端：延迟不可控，且鉴权可能挂死。
    Network,
}

impl TimeoutClass {
    fn default_duration(self) -> Duration {
        match self {
            Self::Read => DEFAULT_READ_TIMEOUT,
            Self::Network => DEFAULT_NETWORK_TIMEOUT,
        }
    }
}

/// 给命令注入「绝不允许交互式输入」的环境变量。
///
/// 为什么必须集中注入：GUI 进程没有控制终端，一旦 git 需要凭据（HTTPS 用户密码、
/// SSH passphrase、GCM 弹窗），它会尝试从 `/dev/tty` 读输入而**永久阻塞**。
/// 用户看到的只是「点了 Push 没反应」，实际是整条 `RepoWriteQueue` 被一个
/// 卡死的子进程锁住，后续所有暂存/提交全部排队。让 git 直接失败并返回
/// `Authentication failed`，比静默挂死好得多。
///
/// 各变量的作用：
/// - `GIT_TERMINAL_PROMPT=0`：禁止 git 在终端上索要凭据。
/// - `GIT_ASKPASS=echo` / `SSH_ASKPASS=echo`：即使 git 走 askpass 通道，
///   也只会拿到空串然后失败，而不是弹出系统对话框等待用户。
/// - `GCM_INTERACTIVE=never`：Git Credential Manager 的交互开关。
/// - `SSH_ASKPASS_REQUIRE=never`：新版 OpenSSH 用显式开关才认 askpass，
///   这里明确关闭，避免某些发行版默认启用。
fn inject_noninteractive_env(cmd: &mut Command) {
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "echo")
        .env("GCM_INTERACTIVE", "never")
        .env("SSH_ASKPASS", "echo")
        .env("SSH_ASKPASS_REQUIRE", "never");

    // `GIT_SSH_COMMAND` 会**覆盖**用户在 shell 里配置的自定义 ssh 命令，
    // 因此只在外部未设置时才追加 BatchMode：BatchMode=yes 让 ssh 在需要
    // passphrase / host key 确认时直接失败，而不是停下来等人。
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
}

/// 系统 git CLI 的门面。
///
/// 选择封装 CLI 而不是内嵌 libgit2，是为了天然继承用户本机的 SSH Agent、
/// GPG 签名、Credential Helper、Git LFS 与各类 hook；代价是每次调用有进程开销，
/// 因此上层必须把调用放到后台线程池，且只读查询要合并批量执行。
#[derive(Debug, Clone)]
pub struct GitRepo {
    root: PathBuf,
    git_program: String,
    /// 可选的仓库级写队列。挂上后，所有会碰 `.git/index` 或工作区的
    /// 写操作都会自动串行化，避免并发触发 `index.lock` 冲突。
    write_queue: Option<Arc<RepoWriteQueue>>,
    /// 本地/只读命令的超时。
    read_timeout: Duration,
    /// 网络命令（push/pull/fetch）的超时。
    network_timeout: Duration,
}

impl GitRepo {
    /// 以默认 `git` 打开仓库。
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Self::open_with_git(path, "git")
    }

    /// 指定 git 可执行文件路径打开仓库。
    ///
    /// macOS 从 Finder 启动的 GUI 进程不继承用户 shell 的 PATH，
    /// 常常找不到 Homebrew 的 git；调用方应先用 [`resolve_git_program`] 探测。
    pub fn open_with_git(path: impl AsRef<Path>, git_program: impl Into<String>) -> Result<Self> {
        let git_program = git_program.into();
        let dir = path.as_ref();
        // 探测仓库根同样是子进程调用，也必须带非交互环境与超时：
        // 如果这里挂住，应用连「打开仓库」这一步都过不去。
        let mut cmd = Command::new(&git_program);
        cmd.arg("-C")
            .arg(dir)
            .args(["rev-parse", "--show-toplevel"]);
        inject_noninteractive_env(&mut cmd);
        let describe = format!("git -C {} rev-parse --show-toplevel", dir.display());
        let output = run_command_with_timeout(cmd, None, DEFAULT_READ_TIMEOUT, describe)?;

        if !output.status.success() {
            return Err(GitError::CommandFailed {
                code: output.status.code(),
                stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
            });
        }

        let top = String::from_utf8(output.stdout)?.trim().to_string();
        Ok(Self {
            root: PathBuf::from(top),
            git_program,
            write_queue: None,
            read_timeout: DEFAULT_READ_TIMEOUT,
            network_timeout: DEFAULT_NETWORK_TIMEOUT,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// 实际使用的 git 可执行文件路径，供上层构造自定义命令时复用。
    pub fn git_program(&self) -> &str {
        &self.git_program
    }

    /// 同时设置本地命令与网络命令的超时（builder 风格）。
    ///
    /// 主要用途是测试：单测里把超时压到几百毫秒，才能在秒级时间内
    /// 验证「假 git 睡 5 秒会被杀掉，且写队列不残留锁」。
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.read_timeout = timeout;
        self.network_timeout = timeout;
        self
    }

    /// 分别设置本地与网络命令超时。
    ///
    /// 生产环境一般不需要改；默认 60s / 120s 已覆盖正常场景，
    /// 保留这个入口是为了让上层能按仓库规模（巨型 monorepo）调大。
    pub fn with_timeouts(mut self, read: Duration, network: Duration) -> Self {
        self.read_timeout = read;
        self.network_timeout = network;
        self
    }

    /// 当前生效的本地命令超时。
    pub fn read_timeout(&self) -> Duration {
        self.read_timeout
    }

    /// 当前生效的网络命令超时。
    pub fn network_timeout(&self) -> Duration {
        self.network_timeout
    }

    /// 构造一条已注入非交互环境、已定位到仓库根的 git 命令。
    ///
    /// **所有**对 `git` 的子进程调用都必须经过这里（含 `merge.rs` 的
    /// `read_stage`），否则就可能漏掉 `GIT_TERMINAL_PROMPT=0`，
    /// 在无控制终端的 GUI 进程里触发鉴权挂死。
    pub(crate) fn git_command(&self) -> Command {
        let mut cmd = Command::new(&self.git_program);
        cmd.arg("-C")
            .arg(&self.root)
            .args(["-c", "core.quotepath=false"]);
        inject_noninteractive_env(&mut cmd);
        cmd
    }

    /// 挂上仓库级写队列（builder 风格）。
    ///
    /// UI 层通常会为整个应用共享一个 [`RepoWriteQueue`]，
    /// 这里按仓库根路径自动分区。
    pub fn with_write_queue(mut self, queue: Arc<RepoWriteQueue>) -> Self {
        self.write_queue = Some(queue);
        self
    }

    /// 在仓库排他区内执行 `f`；未挂队列时直接执行。
    ///
    /// **不可重入。** `f` 内部不得再调用会自行加锁的方法
    /// （`stage_lines` / `unstage_lines` / `discard_worktree_lines`），
    /// 否则会对同一把 `Mutex` 再次加锁而死锁。
    ///
    /// 需要「先读快照、再写」的原子序列时，用 [`Self::stage_lines_fresh`]
    /// 这类组合方法，或把读写都放进同一个 `f` 并直接调用 `apply_patch`。
    pub fn run_exclusive<T>(&self, f: impl FnOnce() -> Result<T>) -> Result<T> {
        match &self.write_queue {
            Some(queue) => {
                let key = self.root.to_string_lossy().into_owned();
                queue.with_write(&key, f)
            }
            None => f(),
        }
    }

    /// 行级暂存的原子版本：在排他区内重新读取工作区 Diff，再把 `pick`
    /// 选出的行暂存。
    ///
    /// 这是 UI 连续勾选多行时的正确调用方式 —— 直接拿旧的 `FileDiff`
    /// 反复调 [`Self::stage_lines`] 会因 Index 已变而报 `patch does not apply`。
    pub fn stage_lines_fresh(
        &self,
        rel_path: &str,
        pick: impl FnOnce(&FileDiff) -> LineSelection,
    ) -> Result<()> {
        self.run_exclusive(|| {
            let diff = self
                .diff_file(rel_path, false, 3)?
                .ok_or(GitError::EmptyPatch)?;
            let selection = pick(&diff);
            let patch = build_partial_patch(&diff, &selection, PatchDirection::Forward)?;
            self.apply_patch(&patch, true, false)
        })
    }

    /// 读取仓库状态。
    ///
    /// 单次调用同时拿到分支、ahead/behind、暂存/工作区双列状态与冲突标记，
    /// 避免为每个文件各跑一次 `git diff`。
    pub fn status(&self) -> Result<RepoStatus> {
        let out = self.run(&[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
        ])?;
        Ok(parse_porcelain_v2_z(&out))
    }

    /// 读取单文件 Diff。
    ///
    /// `staged = true` 取 Index 与 HEAD 的差异（Unstage 的输入），
    /// `staged = false` 取工作区与 Index 的差异（Stage 与 Discard 的输入）。
    pub fn diff_file(
        &self,
        rel_path: &str,
        staged: bool,
        context_lines: usize,
    ) -> Result<Option<FileDiff>> {
        let unified = format!("--unified={context_lines}");
        let mut args = vec!["diff", "--no-color", "--no-ext-diff", unified.as_str()];
        if staged {
            args.push("--cached");
        }
        args.push("--");
        args.push(rel_path);

        let raw = self.run_string(&args)?;
        Ok(parse_unified_diff(&raw).into_iter().next())
    }

    /// 整文件暂存。未跟踪文件用 `git add -N` 先纳入 Index，
    /// 之后才能用 `diff_file` + `stage_lines` 做行级暂存。
    pub fn stage_file(&self, rel_path: &str) -> Result<()> {
        self.run(&["add", "--", rel_path])?;
        Ok(())
    }

    /// 为未跟踪文件建立 intent-to-add 记录，使其立刻拥有可解析的 Diff。
    pub fn add_intent_to_add(&self, rel_path: &str) -> Result<()> {
        self.run(&["add", "-N", "--", rel_path])?;
        Ok(())
    }

    /// 整文件取消暂存。
    pub fn unstage_file(&self, rel_path: &str) -> Result<()> {
        self.run(&["restore", "--staged", "--", rel_path])
            .or_else(|_| self.run(&["reset", "HEAD", "--", rel_path]))?;
        Ok(())
    }

    /// 按选中行精准暂存（`git apply --cached`）。
    ///
    /// **会自行获取仓库写锁**，因此不要在 [`Self::run_exclusive`] 内部调用。
    /// 需要在锁内基于最新快照暂存时，用 [`Self::stage_lines_fresh`]。
    pub fn stage_lines(&self, diff: &FileDiff, selection: &LineSelection) -> Result<()> {
        let patch = build_partial_patch(diff, selection, PatchDirection::Forward)?;
        self.run_exclusive(|| self.apply_patch(&patch, true, false))
    }

    /// 按选中行精准取消暂存（`git apply --cached --reverse`）。
    ///
    /// 传入的必须是 [`Self::diff_file`] 的 `staged = true` 结果。
    /// 与 [`Self::stage_lines`] 一样会自行取锁，不可在 `run_exclusive` 内调用。
    pub fn unstage_lines(&self, staged_diff: &FileDiff, selection: &LineSelection) -> Result<()> {
        let patch = build_partial_patch(staged_diff, selection, PatchDirection::Reverse)?;
        self.run_exclusive(|| self.apply_patch(&patch, true, true))
    }

    /// 按选中行回滚工作区改动（`git apply --reverse`）。
    ///
    /// 会自行获取仓库写锁，不可在 [`Self::run_exclusive`] 内调用。
    pub fn discard_worktree_lines(
        &self,
        worktree_diff: &FileDiff,
        selection: &LineSelection,
    ) -> Result<()> {
        let patch = build_partial_patch(worktree_diff, selection, PatchDirection::Reverse)?;
        self.run_exclusive(|| self.apply_patch(&patch, false, true))
    }

    /// 暂存单个完整 Hunk 的便捷封装。
    pub fn stage_hunk(&self, diff: &FileDiff, hunk_index: usize) -> Result<()> {
        let hunk = diff
            .hunks
            .iter()
            .find(|h| h.index == hunk_index)
            .ok_or(GitError::EmptyPatch)?;
        let selection = crate::git::patch::select_entire_hunk(hunk);
        self.stage_lines(diff, &selection)
    }

    /// 通过 stdin 把补丁喂给 `git apply`，不在工作区落临时文件。
    ///
    /// `--unidiff-zero` 让 0 行的空区段写法合法；`--whitespace=nowarn`
    /// 避免行尾空白告警导致部分补丁被拒。
    ///
    /// 补丁正文由独立的写线程喂入，避免「父进程写 stdin 时管道缓冲满、
    /// 同时子进程在写 stderr」造成的双向阻塞死锁。
    pub fn apply_patch(&self, patch: &str, cached: bool, reverse: bool) -> Result<()> {
        let mut cmd = self.git_command();
        cmd.args(["apply", "--unidiff-zero", "--whitespace=nowarn"]);
        if cached {
            cmd.arg("--cached");
        }
        if reverse {
            cmd.arg("--reverse");
        }
        cmd.arg("-")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut args = vec!["apply".to_string()];
        if cached {
            args.push("--cached".into());
        }
        if reverse {
            args.push("--reverse".into());
        }
        let describe = format!("git {}", args.join(" "));

        let output = run_command_with_timeout(
            cmd,
            Some(patch.as_bytes().to_vec()),
            self.read_timeout,
            describe,
        )?;
        if !output.status.success() {
            return Err(GitError::CommandFailed {
                code: output.status.code(),
                stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
            });
        }
        Ok(())
    }

    fn run(&self, args: &[&str]) -> Result<Vec<u8>> {
        let mut cmd = self.git_command();
        cmd.args(args);
        // stdin 一律置空：只读命令若意外读到父进程终端，同样会卡住。
        cmd.stdin(Stdio::null());
        let output = self.run_command(cmd, TimeoutClass::Read, args)?;

        if !output.status.success() {
            return Err(GitError::CommandFailed {
                code: output.status.code(),
                stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
            });
        }
        Ok(output.stdout)
    }

    fn run_string(&self, args: &[&str]) -> Result<String> {
        Ok(String::from_utf8(self.run(args)?)?)
    }

    /// 用仓库配置的超时执行一条命令，命令描述按 `git <args>` 拼接。
    pub(crate) fn run_command(
        &self,
        mut cmd: Command,
        class: TimeoutClass,
        args: &[&str],
    ) -> Result<Output> {
        // stdin 置空是安全默认值：真正需要喂数据的 `apply_patch` 自己会设成 piped。
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let timeout = match class {
            TimeoutClass::Read => self.read_timeout,
            TimeoutClass::Network => self.network_timeout,
        };
        let describe = format!("git {}", args.join(" "));
        run_command_with_timeout(cmd, None, timeout, describe)
    }
}

/// 执行子进程并在超时后强制终止，全程只用 `std`。
///
/// 为什么不能用 `Command::output()`：它会一直阻塞到子进程退出。`push`/`fetch`
/// 遇到需要凭据的远端（或 ssh 卡在半开连接）时，子进程永不退出，调用方就永远
/// 拿不到返回 —— 而调用方通常是 `RepoWriteQueue` 的持锁线程，于是整条写队列
/// 被一个卡死的 git 进程锁住，用户后续的每一次暂存、提交都排队等待。
///
/// 实现选择「轮询 `try_wait`」而不是「另开线程 `wait_with_output`」：
/// - `wait_with_output` 需要拿到 `Child` 的所有权，父线程就没法再 `kill`，
///   只能靠 `Arc<Mutex<Child>>` 共享，反而引入锁竞争与 `kill` 时机的不确定性。
/// - 轮询版由同一线程持有 `Child`，超时后 `kill` + `wait` 的因果完全确定。
///
/// 轮询本身的空转开销被 `POLL_INTERVAL` 摊薄，相对每次 git 调用的进程启动成本可忽略。
///
/// `stdin_data` 为 `Some` 时在写线程里喂入并立即关闭管道：既满足 `git apply`
/// 通过 stdin 收补丁的需要，也避免父进程写大补丁时与子进程的输出互相阻塞。
fn run_command_with_timeout(
    mut cmd: Command,
    stdin_data: Option<Vec<u8>>,
    timeout: Duration,
    describe: String,
) -> Result<Output> {
    // 统一在底层兜底：即使某个调用点忘了走 `git_command()`，也不会拿到可交互终端。
    inject_noninteractive_env(&mut cmd);

    let mut child = cmd.spawn().map_err(GitError::Io)?;

    // stdout / stderr 各由一个线程搬空，父线程只负责计时与杀进程。
    // 不这么做的话，子进程写满管道缓冲（约 64KB）后会被阻塞，永远等不到退出。
    let stderr_sink: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let stdout_thread = spawn_stdout_reader(child.stdout.take());
    let stderr_thread = spawn_stderr_reader(child.stderr.take(), stderr_sink.clone());
    let stdin_thread = match (stdin_data, child.stdin.take()) {
        (Some(data), Some(mut pipe)) => Some(std::thread::spawn(move || {
            // 写完即 drop，关闭管道 —— git 读到 EOF 才开始处理补丁。
            let _ = pipe.write_all(&data);
        })),
        _ => None,
    };

    let started = Instant::now();
    let mut timed_out = false;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {}
            Err(e) => {
                // 等待本身失败时先收拾干净，避免留下孤儿进程。
                let _ = child.kill();
                let _ = child.wait();
                return Err(GitError::Io(e));
            }
        }
        if started.elapsed() >= timeout {
            timed_out = true;
            break;
        }
        std::thread::sleep(POLL_INTERVAL);
    }

    // 从 try_wait 拿到了退出状态后仍要 wait 一次，回收僵尸进程。
    // 超时路径则先 kill 再 wait：只 kill 不 wait 会留僵尸，只 wait 不 kill 会永久阻塞。
    let status = if timed_out {
        let _ = child.kill();
        let _ = child.wait();
        None
    } else {
        // 这里不会阻塞：进程已退出，wait 只是回收资源。
        child.wait().ok()
    };

    if timed_out {
        // 关键：把「已经到达的部分 stderr」带进错误里再返回。远端可能已经吐了
        // `Permission denied (publickey)`，直接丢掉会让用户面对一句干巴巴的超时。
        let captured = collect_partial_stderr(stderr_thread, &stderr_sink);
        let _ = collect_stdout(stdout_thread);
        return Err(GitError::Timeout {
            command: describe,
            timeout_ms: timeout.as_millis() as u64,
            stderr: String::from_utf8_lossy(&captured).trim_end().to_string(),
        });
    }

    // 子进程已退出，stdin 写线程即使卡在 write_all 上也已失去意义：不等它。
    drop(stdin_thread);

    let stderr = collect_partial_stderr(stderr_thread, &stderr_sink);
    Ok(Output {
        status: status
            .ok_or_else(|| GitError::Io(std::io::Error::other("git exited without a status")))?,
        stdout: collect_stdout(stdout_thread),
        stderr,
    })
}

/// 把 stdout 读到 EOF 的后台线程。
fn spawn_stdout_reader(
    pipe: Option<impl Read + Send + 'static>,
) -> Option<std::thread::JoinHandle<Vec<u8>>> {
    pipe.map(|mut p| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = p.read_to_end(&mut buf);
            buf
        })
    })
}

/// 把 stderr 读到 EOF、同时抄进共享缓冲的后台线程。
///
/// 与 stdout 分开是因为超时路径必须能读到「已经到达的部分 stderr」，
/// 而那一刻 `JoinHandle` 可能永远不会返回（被 kill 的 git 若派生了 ssh，
/// 孙进程仍攥着管道写端）。
fn spawn_stderr_reader(
    pipe: Option<impl Read + Send + 'static>,
    sink: Arc<Mutex<Vec<u8>>>,
) -> Option<std::thread::JoinHandle<()>> {
    pipe.map(|mut p| {
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match p.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut guard) = sink.lock() {
                            guard.extend_from_slice(&buf[..n]);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })
    })
}

/// 等 stdout 线程收尾；超过 `READER_GRACE` 就放弃，宁可丢尾部输出也不永久阻塞。
fn collect_stdout(handle: Option<std::thread::JoinHandle<Vec<u8>>>) -> Vec<u8> {
    let Some(handle) = handle else {
        return Vec::new();
    };
    let deadline = Instant::now() + READER_GRACE;
    while !handle.is_finished() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    if handle.is_finished() {
        handle.join().unwrap_or_default()
    } else {
        Vec::new()
    }
}

/// 取回 stderr：线程已结束就用它的完整结果，否则用共享缓冲里的部分内容。
fn collect_partial_stderr(
    handle: Option<std::thread::JoinHandle<()>>,
    sink: &Arc<Mutex<Vec<u8>>>,
) -> Vec<u8> {
    if let Some(handle) = handle {
        let deadline = Instant::now() + READER_GRACE;
        while !handle.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        if handle.is_finished() {
            let _ = handle.join();
        }
        // 线程已结束则 sink 里就是全量；未结束则是超时前收到的部分。
        // 两种情况都从 sink 取，避免两套数据源不一致。
    }
    sink.lock().map(|guard| guard.clone()).unwrap_or_default()
}

/// 探测可用的 git 可执行文件。
///
/// 依次尝试：显式配置 > PATH > 各平台常见安装位置。
/// 找到的第一个能成功执行 `git --version` 的路径即返回。
pub fn resolve_git_program(configured: Option<&str>) -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();
    if let Some(p) = configured {
        if !p.trim().is_empty() {
            candidates.push(p.trim().to_string());
        }
    }
    candidates.push("git".to_string());
    candidates.extend(
        [
            "/opt/homebrew/bin/git",
            "/usr/local/bin/git",
            "/usr/bin/git",
            r"C:\Program Files\Git\cmd\git.exe",
            r"C:\Program Files (x86)\Git\cmd\git.exe",
        ]
        .into_iter()
        .map(str::to_string),
    );

    candidates.into_iter().find(|candidate| {
        Command::new(candidate)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::diff::DiffLineKind;
    use crate::git::patch::{select_by_file_lines, select_entire_file};
    use crate::git::status::FileStatusKind;
    use std::collections::HashSet;
    use std::fs;

    /// 每个测试用独立临时目录，避免并行测试互相干扰。
    struct TempRepo {
        dir: PathBuf,
    }

    impl TempRepo {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "jetgit_core_{tag}_{}_{:?}",
                std::process::id(),
                std::thread::current().id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create temp repo dir");
            let repo = Self { dir };
            repo.git(&["init", "-b", "main"]);
            repo.git(&["config", "user.email", "test@jetgit.invalid"]);
            repo.git(&["config", "user.name", "JetGit Test"]);
            // 关掉可能影响输出稳定性的用户级配置。
            repo.git(&["config", "commit.gpgsign", "false"]);
            repo
        }

        fn path(&self) -> &Path {
            &self.dir
        }

        fn git(&self, args: &[&str]) {
            let out = Command::new("git")
                .arg("-C")
                .arg(&self.dir)
                .args(args)
                .output()
                .expect("spawn git");
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        }

        fn write(&self, rel: &str, content: &str) {
            let p = self.dir.join(rel);
            if let Some(parent) = p.parent() {
                fs::create_dir_all(parent).expect("create parent");
            }
            fs::write(p, content).expect("write file");
        }

        fn read(&self, rel: &str) -> String {
            fs::read_to_string(self.dir.join(rel)).expect("read file")
        }

        fn commit_all(&self, message: &str) {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-m", message]);
        }
    }

    impl Drop for TempRepo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn reads_status_and_branch() {
        let repo = TempRepo::new("status");
        repo.write("a.txt", "one\n");
        repo.commit_all("init");
        repo.write("a.txt", "one\ntwo\n");
        repo.write("new.txt", "fresh\n");

        let gr = GitRepo::open(repo.path()).expect("open repo");
        let st = gr.status().expect("status");

        assert_eq!(st.branch.head, "main");
        assert!(st.branch.oid.is_some());
        assert_eq!(st.entries.len(), 2);

        let a = st.entries.iter().find(|e| e.path == "a.txt").unwrap();
        assert_eq!(a.unstaged, FileStatusKind::Modified);
        assert!(!a.has_staged_changes());

        let n = st.entries.iter().find(|e| e.path == "new.txt").unwrap();
        assert_eq!(n.unstaged, FileStatusKind::Untracked);
    }

    /// 核心能力验收：跨 Hunk 只暂存一行，再精准撤出该行。
    #[test]
    fn line_level_stage_then_unstage_roundtrip() {
        let repo = TempRepo::new("linestage");
        repo.write(
            "demo.rs",
            "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10\n",
        );
        repo.commit_all("initial");

        // 两处彼此分离的改动：第 2 行替换、第 9 行后插入。
        repo.write(
            "demo.rs",
            "line1\nline2_modified\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline9_extra\nline10\n",
        );

        let gr = GitRepo::open(repo.path()).unwrap();
        let wt = gr.diff_file("demo.rs", false, 3).unwrap().expect("worktree diff");
        assert_eq!(wt.hunks.len(), 2, "expected two separate hunks");

        // 只选中第二个 Hunk 中的新增行 "line9_extra"。
        let target_new_line = wt
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .find(|l| l.kind == DiffLineKind::Add && l.content == "line9_extra")
            .and_then(|l| l.new_lineno)
            .expect("locate inserted line");

        let selection =
            select_by_file_lines(&wt, &HashSet::new(), &HashSet::from([target_new_line]));
        gr.stage_lines(&wt, &selection).expect("stage single line");

        // Index 里应只有这一行新增。
        let staged = gr.diff_file("demo.rs", true, 3).unwrap().expect("staged diff");
        let staged_adds: Vec<&str> = staged
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .filter(|l| l.kind == DiffLineKind::Add)
            .map(|l| l.content.as_str())
            .collect();
        assert_eq!(staged_adds, vec!["line9_extra"]);

        // 工作区里仍保留未暂存的那处修改。
        let remaining = gr
            .diff_file("demo.rs", false, 3)
            .unwrap()
            .expect("remaining worktree diff");
        let remaining_adds: Vec<&str> = remaining
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .filter(|l| l.kind == DiffLineKind::Add)
            .map(|l| l.content.as_str())
            .collect();
        assert_eq!(remaining_adds, vec!["line2_modified"]);

        // 撤出刚暂存的那一行后，Index 应回到空。
        gr.unstage_lines(&staged, &select_entire_file(&staged))
            .expect("unstage line");
        assert!(gr.diff_file("demo.rs", true, 3).unwrap().is_none());
    }

    #[test]
    fn discard_single_line_restores_worktree() {
        let repo = TempRepo::new("discard");
        repo.write("f.txt", "alpha\nbeta\ngamma\n");
        repo.commit_all("init");
        repo.write("f.txt", "alpha\nBETA\ngamma\n");

        let gr = GitRepo::open(repo.path()).unwrap();
        let wt = gr.diff_file("f.txt", false, 3).unwrap().unwrap();
        gr.discard_worktree_lines(&wt, &select_entire_file(&wt))
            .unwrap();

        assert_eq!(repo.read("f.txt"), "alpha\nbeta\ngamma\n");
        assert!(gr.diff_file("f.txt", false, 3).unwrap().is_none());
    }

    /// 无末尾换行符的文件必须能精确往返，这是补丁合成的经典陷阱。
    #[test]
    fn handles_file_without_trailing_newline() {
        let repo = TempRepo::new("nonewline");
        repo.write("n.txt", "first\nsecond");
        repo.commit_all("init");
        repo.write("n.txt", "first\nsecond_changed");

        let gr = GitRepo::open(repo.path()).unwrap();
        let wt = gr.diff_file("n.txt", false, 3).unwrap().unwrap();
        let has_marker = wt
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .any(|l| l.no_newline);
        assert!(has_marker, "diff should flag missing trailing newline");

        gr.stage_lines(&wt, &select_entire_file(&wt)).unwrap();
        let staged = gr.diff_file("n.txt", true, 3).unwrap().unwrap();
        assert!(staged.has_changes());
    }

    /// 中文与空格路径必须原样往返。
    #[test]
    fn handles_non_ascii_path_with_spaces() {
        let repo = TempRepo::new("unicode");
        repo.write("docs/旧 文档 名.md", "旧内容\n");
        repo.commit_all("init");
        repo.write("docs/旧 文档 名.md", "新内容\n");

        let gr = GitRepo::open(repo.path()).unwrap();
        let st = gr.status().unwrap();
        assert!(st.entries.iter().any(|e| e.path == "docs/旧 文档 名.md"));

        let wt = gr
            .diff_file("docs/旧 文档 名.md", false, 3)
            .unwrap()
            .expect("diff for non-ascii path");
        gr.stage_lines(&wt, &select_entire_file(&wt)).unwrap();
        assert!(gr.diff_file("docs/旧 文档 名.md", true, 3).unwrap().is_some());
    }

    /// 未跟踪文件经 `add -N` 后可做行级暂存。
    #[test]
    fn untracked_file_supports_line_staging_after_intent_to_add() {
        let repo = TempRepo::new("untracked");
        repo.write("seed.txt", "seed\n");
        repo.commit_all("init");
        repo.write("brand_new.txt", "keep\npartially\n");

        let gr = GitRepo::open(repo.path()).unwrap();
        // 未跟踪时没有 diff。
        assert!(gr.diff_file("brand_new.txt", false, 3).unwrap().is_none());

        gr.add_intent_to_add("brand_new.txt").unwrap();
        let wt = gr.diff_file("brand_new.txt", false, 3).unwrap().unwrap();
        assert!(wt.has_changes());

        let only_keep = wt
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .find(|l| l.kind == DiffLineKind::Add && l.content == "keep")
            .and_then(|l| l.new_lineno)
            .unwrap();
        let sel = select_by_file_lines(&wt, &HashSet::new(), &HashSet::from([only_keep]));
        gr.stage_lines(&wt, &sel).unwrap();

        let staged = gr.diff_file("brand_new.txt", true, 3).unwrap().unwrap();
        let adds: Vec<&str> = staged
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .filter(|l| l.kind == DiffLineKind::Add)
            .map(|l| l.content.as_str())
            .collect();
        assert_eq!(adds, vec!["keep"]);
    }

    #[test]
    fn rejects_non_repository_path() {
        let dir = std::env::temp_dir().join(format!("jetgit_core_notrepo_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let res = GitRepo::open(&dir);
        assert!(matches!(res, Err(GitError::CommandFailed { .. })));
        let _ = fs::remove_dir_all(&dir);
    }

    /// 写队列验证：并发写整文件时不会撞 `.git/index.lock`。
    ///
    /// 用 `stage_file` 而不是 `stage_lines`，因为行级暂存还涉及
    /// 「快照过期」这一层语义问题，见下一个测试。
    #[test]
    fn concurrent_writes_are_serialized_by_queue() {
        use crate::write_queue::RepoWriteQueue;
        use std::sync::Arc;

        let repo_dir = TempRepo::new("concurrent_files");
        repo_dir.write("seed.txt", "seed\n");
        repo_dir.commit_all("init");

        // 12 个互不相关的文件，各自独立暂存。
        for i in 0..12 {
            repo_dir.write(&format!("f{i}.txt"), &format!("content {i}\n"));
        }

        let queue = Arc::new(RepoWriteQueue::new());
        let base = GitRepo::open(repo_dir.path())
            .expect("open repo")
            .with_write_queue(queue.clone());

        let handles: Vec<_> = (0..12)
            .map(|i| {
                let repo = base.clone();
                std::thread::spawn(move || {
                    let path = format!("f{i}.txt");
                    repo.run_exclusive(|| {
                        repo.stage_file(&path)?;
                        Ok(())
                    })
                })
            })
            .collect();

        for h in handles {
            let res = h.join().expect("thread panicked");
            assert!(res.is_ok(), "并发写失败: {:?}", res.err());
        }

        let status = base.status().unwrap();
        let staged_count = status
            .entries
            .iter()
            .filter(|e| e.has_staged_changes())
            .count();
        assert_eq!(staged_count, 12, "12 个文件都应进入暂存区");
    }

    /// 这一条记录的是一个真实约束，不是缺陷：
    ///
    /// **行级暂存的补丁基于调用者手里的 Diff 快照。** 一旦 Index 被改动
    /// （哪怕只暂存了另一行），旧快照算出的补丁就可能对不上，git 报
    /// `patch does not apply`。写队列只能保证不撞 `index.lock`，
    /// 不能替调用方刷新快照。
    ///
    /// 因此 UI 侧的正确模式是：**在写锁内重新读取 Diff，再合成补丁**。
    /// 下面的测试同时验证「过期快照会被拒绝」与「重读后可以成功」。
    #[test]
    fn stale_diff_snapshot_is_rejected_and_refetch_succeeds() {
        use crate::write_queue::RepoWriteQueue;
        use std::sync::Arc;

        let repo_dir = TempRepo::new("stale");
        repo_dir.write("a.txt", "one\ntwo\nthree\n");
        repo_dir.commit_all("init");
        repo_dir.write("a.txt", "ONE\ntwo\nTHREE\n");

        let queue = Arc::new(RepoWriteQueue::new());
        let repo = GitRepo::open(repo_dir.path())
            .unwrap()
            .with_write_queue(queue);

        let stale = repo.diff_file("a.txt", false, 0).unwrap().unwrap();

        // 先暂存第一处改动。
        let mut first = crate::git::patch::LineSelection::new();
        first.insert(0, std::collections::HashSet::from([0usize]));
        repo.stage_lines(&stale, &first).unwrap();

        // 用同一份过期快照去暂存第二处改动：应当失败。
        let mut second = crate::git::patch::LineSelection::new();
        second.insert(0, std::collections::HashSet::from([2usize]));
        let stale_result = repo.stage_lines(&stale, &second);
        assert!(
            stale_result.is_err(),
            "过期快照应被 git 拒绝，实际却成功了"
        );

        // 正确做法：用 stage_lines_fresh，在排他区内重读快照再合成补丁。
        let ok = repo.stage_lines_fresh("a.txt", |fresh| {
            let target = fresh
                .hunks
                .iter()
                .flat_map(|h| h.lines.iter())
                .find(|l| l.kind == crate::git::diff::DiffLineKind::Add && l.content == "THREE")
                .and_then(|l| l.new_lineno)
                .expect("locate THREE");
            crate::git::patch::select_by_file_lines(
                fresh,
                &std::collections::HashSet::new(),
                &std::collections::HashSet::from([target]),
            )
        });
        assert!(ok.is_ok(), "重读后应成功: {:?}", ok.err());
    }

    #[test]
    fn resolve_git_program_finds_a_working_binary() {
        let found = resolve_git_program(None);
        assert!(found.is_some(), "expected to locate a git binary");
    }

    /// CRLF 换行符文件的跨 Hunk 行级 Stage / Unstage 真实仓库往返。
    #[test]
    fn crlf_cross_hunk_line_stage_then_unstage_roundtrip() {
        let repo = TempRepo::new("crlf_roundtrip");
        // 固定关掉宿主机的 core.autocrlf（例如 input），保证仓库真实存储并输出 CRLF。
        repo.git(&["config", "core.autocrlf", "false"]);
        let base = (1..=10)
            .map(|i| format!("line{i}\r\n"))
            .collect::<String>();
        repo.write("win.txt", &base);
        repo.commit_all("init crlf");

        let modified = "line1\r\nline2_mod\r\nline3\r\nline4\r\nline5\r\nline6\r\nline7\r\nline8\r\nline9\r\nline9_extra\r\nline10\r\n";
        repo.write("win.txt", modified);

        let gr = GitRepo::open(repo.path()).unwrap();
        let wt = gr.diff_file("win.txt", false, 3).unwrap().unwrap();
        assert_eq!(wt.hunks.len(), 2);

        let target = wt
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .find(|l| l.kind == DiffLineKind::Add && l.content == "line9_extra\r")
            .and_then(|l| l.new_lineno)
            .expect("locate CRLF added line");

        let sel = select_by_file_lines(&wt, &HashSet::new(), &HashSet::from([target]));
        gr.stage_lines(&wt, &sel).expect("stage CRLF single line");

        let staged = gr.diff_file("win.txt", true, 3).unwrap().unwrap();
        let staged_adds: Vec<&str> = staged
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .filter(|l| l.kind == DiffLineKind::Add)
            .map(|l| l.content.as_str())
            .collect();
        assert_eq!(staged_adds, vec!["line9_extra\r"]);

        gr.unstage_lines(&staged, &select_entire_file(&staged))
            .expect("unstage CRLF line");
        assert!(gr.diff_file("win.txt", true, 3).unwrap().is_none());
    }

    #[test]
    fn partial_stage_deleted_file_succeeds() {
        let repo = TempRepo::new("partial_del");
        repo.write("gone.txt", "one\ntwo\nthree\n");
        repo.commit_all("init");
        fs::remove_file(repo.path().join("gone.txt")).unwrap();

        let gr = GitRepo::open(repo.path()).unwrap();
        let wt = gr.diff_file("gone.txt", false, 3).unwrap().unwrap();
        let sel = select_by_file_lines(&wt, &HashSet::from([1usize, 2usize]), &HashSet::new());
        gr.stage_lines(&wt, &sel).expect("partial stage deletion");

        let staged = gr.diff_file("gone.txt", true, 3).unwrap().unwrap();
        assert_eq!(staged.stats(), (0, 2));
        let remaining = gr.diff_file("gone.txt", false, 3).unwrap().unwrap();
        assert_eq!(remaining.stats(), (0, 1));
    }
}
