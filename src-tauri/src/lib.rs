pub mod commands;
pub mod error;
pub mod fs;
pub mod git;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::fs::WatcherState::default())
        .invoke_handler(tauri::generate_handler![
            commands::fs::list_directory,
            commands::fs::create_entry,
            commands::fs::rename_entry,
            commands::fs::delete_entry,
            commands::fs::reveal_in_finder,
            commands::fs::read_text_file,
            commands::fs::write_text_file,
            commands::fs::watch_repo,
            commands::fs::list_repo_files,
            commands::fs::search_in_files,
            commands::git::get_git_version,
            commands::git::set_git_executable,
            commands::git::get_status,
            commands::git::init_repo,
            commands::git::get_working_diff,
            commands::git::get_commit_diff,
            commands::git::compare_refs,
            commands::git::get_range_diff,
            commands::git::rollback_file,
            commands::git::rollback_hunk,
            commands::git::execute_commit,
            commands::git::get_last_commit_message,
            commands::git::list_branches,
            commands::git::checkout_branch,
            commands::git::create_branch,
            commands::git::delete_branch,
            commands::git::merge_branch,
            commands::git::abort_operation,
            commands::git::cherry_pick,
            commands::git::revert_commit,
            commands::git::reset_to_commit,
            commands::git::rebase_branch,
            commands::git::continue_rebase,
            commands::git::list_tags,
            commands::git::create_tag,
            commands::git::delete_tag,
            commands::git::push_tag,
            commands::git::list_stashes,
            commands::git::create_stash,
            commands::git::apply_stash,
            commands::git::drop_stash,
            commands::git::get_stash_detail,
            commands::git::get_stash_diff,
            commands::git::git_fetch,
            commands::git::git_pull,
            commands::git::list_remotes,
            commands::git::get_push_preview,
            commands::git::git_push,
            commands::git::get_log_page,
            commands::git::get_file_blame,
            commands::git::get_commit_detail,
            commands::git::get_commit_files,
            commands::git::get_recent_commit_messages,
            commands::git::get_merge_conflict,
            commands::git::apply_merge_resolution,
            commands::git::add_to_gitignore,
        ])
        .run(tauri::generate_context!())
        .expect("error while running JetGit");
}
