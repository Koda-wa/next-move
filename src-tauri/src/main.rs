#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow};

/// Native Stockfish 19 binary, embedded so the app ships as a single executable.
static ENGINE_BYTES: &[u8] = include_bytes!("../../engine/stockfish.exe");
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// The engine uses every core; a lower priority keeps the desktop and other apps responsive.
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
/// Automatic restarts allowed within one minute before the engine is reported as failed.
const MAX_RESTARTS_PER_MINUTE: usize = 5;

#[derive(Default)]
struct Engine {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    error: Mutex<Option<String>>,
    quitting: AtomicBool,
    restarts: Mutex<Vec<Instant>>,
}

#[derive(serde::Serialize)]
struct EngineInfo {
    cpus: usize,
    syzygy: Option<String>,
    syzygy_files: usize,
}

/// Unpacks the embedded engine into the local app-data folder (only when missing or changed).
fn engine_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // The size in the name keeps a newer build from overwriting an engine that is still running.
    let path = dir.join(format!("stockfish-19-{}.exe", ENGINE_BYTES.len()));
    let up_to_date = fs::metadata(&path)
        .map(|m| m.len() == ENGINE_BYTES.len() as u64)
        .unwrap_or(false);
    if !up_to_date {
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, ENGINE_BYTES).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(dir.join("stockfish-19.exe")); // left by version 1
    }
    Ok(path)
}

fn spawn_engine(path: &PathBuf) -> std::io::Result<Child> {
    Command::new(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS)
        .spawn()
}

fn start_engine(app: &AppHandle) -> Result<(), String> {
    let path = engine_path(app)?;
    // A freshly written executable can be briefly locked by antivirus scanning.
    let mut child = spawn_engine(&path)
        .or_else(|_| {
            std::thread::sleep(Duration::from_millis(400));
            spawn_engine(&path)
        })
        .map_err(|e| format!("could not start Stockfish: {e}"))?;

    let stdout = child.stdout.take().ok_or("engine stdout unavailable")?;
    let state = app.state::<Engine>();
    *state.stdin.lock().unwrap() = child.stdin.take();
    *state.child.lock().unwrap() = Some(child);

    let handle = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            // currmove/currmovenumber lines are high-volume and unused by the UI.
            if line.contains(" currmove ") {
                continue;
            }
            let _ = handle.emit("uci:line", line);
        }
        let state = handle.state::<Engine>();
        drop(state.stdin.lock().unwrap().take());
        let child = state.child.lock().unwrap().take();
        let code = child
            .and_then(|mut c| c.wait().ok())
            .and_then(|s| s.code())
            .unwrap_or(-1);
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        // The engine exited unexpectedly: start a fresh one unless it keeps failing.
        let allowed = {
            let mut restarts = state.restarts.lock().unwrap();
            let now = Instant::now();
            restarts.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
            restarts.push(now);
            restarts.len() <= MAX_RESTARTS_PER_MINUTE
        };
        let restarted = allowed && start_engine(&handle).is_ok();
        // 0 tells the UI a new engine is running; anything else means it is gone.
        let status = if restarted {
            0
        } else if code == 0 {
            -1
        } else {
            code
        };
        let _ = handle.emit("uci:exit", status);
    });
    Ok(())
}

#[tauri::command]
fn uci_send(cmd: String, engine: State<Engine>) -> Result<(), String> {
    if cmd.contains('\n') || cmd.contains('\r') {
        return Err("invalid command".into());
    }
    if let Some(err) = engine.error.lock().unwrap().as_ref() {
        return Err(err.clone());
    }
    let mut guard = engine.stdin.lock().unwrap();
    let stdin = guard.as_mut().ok_or("engine is not running")?;
    writeln!(stdin, "{cmd}")
        .and_then(|_| stdin.flush())
        .map_err(|e| e.to_string())
}

/// Core count and the Syzygy tablebase folder (created on first use) with its file count.
#[tauri::command]
fn engine_info(app: AppHandle) -> EngineInfo {
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let dir = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("syzygy"));
    let syzygy_files = dir
        .as_ref()
        .and_then(|d| {
            fs::create_dir_all(d).ok()?;
            let entries = fs::read_dir(d).ok()?;
            Some(
                entries
                    .filter_map(Result::ok)
                    .filter(|e| {
                        e.path()
                            .extension()
                            .is_some_and(|x| x.eq_ignore_ascii_case("rtbw"))
                    })
                    .count(),
            )
        })
        .unwrap_or(0);
    EngineInfo {
        cpus,
        syzygy: dir.map(|d| d.to_string_lossy().into_owned()),
        syzygy_files,
    }
}

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> Result<(), String> {
    let full = window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(!full).map_err(|e| e.to_string())
}

fn shutdown(app: &AppHandle) {
    let state = app.state::<Engine>();
    state.quitting.store(true, Ordering::SeqCst);
    let stdin = state.stdin.lock().unwrap().take();
    if let Some(mut stdin) = stdin {
        let _ = writeln!(stdin, "quit");
    }
    let child = state.child.lock().unwrap().take();
    if let Some(mut child) = child {
        std::thread::sleep(Duration::from_millis(150));
        let _ = child.kill();
    }
}

fn main() {
    tauri::Builder::default()
        // Must come first: a second launch focuses the running window instead of
        // starting another engine that would compete for the same cores.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(Engine::default())
        .invoke_handler(tauri::generate_handler![
            uci_send,
            engine_info,
            toggle_fullscreen
        ])
        .setup(|app| {
            if let Err(e) = start_engine(app.handle()) {
                *app.state::<Engine>().error.lock().unwrap() = Some(e);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Next Move")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                shutdown(app);
            }
        });
}
