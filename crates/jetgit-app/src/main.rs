//! JetGit 桌面壳（Phase 0 占位）。
//!
//! 当前只做一件事：确认 `jetgit-core` 能被 GUI 层正常依赖和调用。
//! GPUI + `gpui-kit` 的真实窗口、Dock 布局、Editor 与 IME 验证放在 Phase 0 的
//! Go/No-Go 环节，需要先满足两个前置条件：
//!
//! 1. 磁盘与工具链就绪：`gpui-kit` 会拉入 gpui-pre 整套 GPU UI 栈，
//!    首次构建的依赖体积与耗时都远超纯 Rust 内核。
//! 2. 渲染后端与 IME 在目标平台实测通过（macOS 拼音/双拼候选窗跟随、
//!    退格、选区覆盖），这是 Phase 0 的一票否决门禁。

fn main() {
    let git = jetgit_core::resolve_git_program(None);

    match git {
        Some(program) => {
            println!("JetGit Phase 0 内核自检");
            println!("  git 可执行文件: {program}");

            match jetgit_core::GitRepo::open(".") {
                Ok(repo) => {
                    println!("  仓库根目录: {}", repo.root().display());
                    match repo.status() {
                        Ok(status) => {
                            println!("  当前分支: {}", status.branch.head);
                            println!("  变更文件数: {}", status.entries.len());
                            if status.conflicted_count() > 0 {
                                println!("  冲突文件数: {}", status.conflicted_count());
                            }
                        }
                        Err(err) => println!("  读取状态失败: {err}"),
                    }
                }
                Err(err) => println!("  当前目录不是 Git 仓库: {err}"),
            }
        }
        None => {
            eprintln!("未找到可用的 git 可执行文件");
            std::process::exit(1);
        }
    }
}
