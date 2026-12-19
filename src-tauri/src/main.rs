#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod onboarding;

fn main() {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }
    }

    tauri::Builder::default()
        .manage(commands::DispatchState::default())
        .manage(commands::InstallState::default())
        .manage(commands::StatusCacheState::default())
        .invoke_handler(tauri::generate_handler![
            commands::fleet_status,
            commands::fleet_set_mode,
            commands::fleet_set_preset,
            commands::fleet_warmup,
            commands::fleet_lifecycle,
            commands::fleet_clean,
            commands::fleet_open_terminal_action,
            commands::fleet_dispatch_task,
            commands::fleet_cancel_dispatch,
            commands::list_repo_dirs,
            commands::fleet_detect_environment,
            commands::fleet_list_agent_profiles,
            commands::fleet_save_agent_profile,
            commands::fleet_delete_agent_profile,
            commands::fleet_complete_onboarding,
            commands::fleet_install_tool,
            commands::fleet_cancel_install,
            commands::fleet_provision_containers,
            commands::force_quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running agy-fleet desktop application");
}
