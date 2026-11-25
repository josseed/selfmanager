use std::{sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{Manager, RunEvent, State};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};
use tokio::sync::watch;

#[derive(Clone, Serialize)]
struct Endpoint {
    url: String,
    token: String,
}

/// Endpoint published by the sidecar once it prints `SM_READY <port> <token>`.
struct CoreState {
    endpoint: watch::Receiver<Option<Endpoint>>,
    child: Mutex<Option<CommandChild>>,
}

fn parse_ready(line: &str) -> Option<Endpoint> {
    let mut parts = line.trim().strip_prefix("SM_READY ")?.split_whitespace();
    let port: u16 = parts.next()?.parse().ok()?;
    let token = parts.next()?.to_string();
    Some(Endpoint { url: format!("http://127.0.0.1:{port}"), token })
}

#[tauri::command]
async fn core_endpoint(state: State<'_, CoreState>) -> Result<Endpoint, String> {
    let mut rx = state.endpoint.clone();
    let wait = rx.wait_for(|e| e.is_some());
    let result = match tokio::time::timeout(Duration::from_secs(10), wait).await {
        Ok(Ok(guard)) => Ok(guard.clone().expect("checked by wait_for")),
        Ok(Err(_)) => Err("core sidecar exited before becoming ready".to_string()),
        Err(_) => Err("timed out waiting for core sidecar to become ready".to_string()),
    };
    result
}

/// Sets (or clears, when `None` or 0) the Dock badge.
#[tauri::command]
fn set_badge(app: tauri::AppHandle, count: Option<i64>) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("main window not found")?;
    let count = count.filter(|c| *c > 0);
    window.set_badge_count(count).map_err(|e| e.to_string())
}

fn spawn_core(app: &tauri::AppHandle, tx: watch::Sender<Option<Endpoint>>) -> Result<CommandChild, Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;

    let (mut rx, child) = app
        .shell()
        .sidecar("sm-core")?
        .env("SM_DATA_DIR", data_dir)
        .env("SM_SIDECAR", "1")
        .spawn()?;

    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    let text = String::from_utf8_lossy(&bytes);
                    for line in text.lines() {
                        if let Some(endpoint) = parse_ready(line) {
                            let _ = tx.send(Some(endpoint));
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    for line in String::from_utf8_lossy(&bytes).lines() {
                        eprintln!("[sm-core] {line}");
                    }
                }
                CommandEvent::Error(err) => eprintln!("[sm-core] error: {err}"),
                CommandEvent::Terminated(payload) => {
                    eprintln!("[sm-core] terminated: {payload:?}");
                    break; // dropping `tx` wakes any core_endpoint waiters with an error
                }
                _ => {}
            }
        }
    });
    Ok(child)
}

fn kill_core(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<CoreState>() {
        if let Some(child) = state.child.lock().unwrap().take() {
            let _ = child.kill();
        }
    }
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init());
    // Off by default: the UI turns it on from Ajustes ("Abrir al iniciar sesión").
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        None,
    ));
    builder
        .invoke_handler(tauri::generate_handler![core_endpoint, set_badge])
        .setup(|app| {
            let (tx, rx) = watch::channel(None);
            let child = spawn_core(app.handle(), tx)?;
            app.manage(CoreState { endpoint: rx, child: Mutex::new(Some(child)) });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Self Manager")
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                kill_core(app);
            }
        });
}
