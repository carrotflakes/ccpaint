// 画面(src/)を載せる窓。ブラウザではできない、ファイルの場所や窓の操作だけを受け持つ
#![windows_subsystem = "windows"]
#![allow(linker_messages)] // xwin のライブラリにデバッグ情報がないという警告が大量に出る

mod association;
mod files;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Default)]
struct Session {
    /** ダブルクリックなどで渡された、まだ開いていないファイル */
    opened: Mutex<Option<PathBuf>>,
    /** 保存していない変更があるか */
    modified: AtomicBool,
    /** 閉じてよいか画面に尋ねて、まだ受け取られていないか */
    asked: AtomicBool,
}

#[derive(Serialize)]
struct FileRef {
    path: String,
    name: String,
}

fn file_ref(path: &Path) -> Result<FileRef, String> {
    let text = path.to_str().ok_or("ファイル名を扱えません")?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or(text);
    Ok(FileRef { path: text.into(), name: name.into() })
}

fn described<T, E: std::fmt::Display>(result: Result<T, E>) -> Result<T, String> {
    result.map_err(|e| e.to_string())
}

// --- ファイル。窓を止めないよう、選ぶのも読み書きも別のスレッドで行う ---

#[tauri::command(async)]
fn pick_open(window: WebviewWindow, title: &str, extensions: Vec<String>, multiple: bool) -> Result<Vec<FileRef>, String> {
    let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let dialog = window.dialog().file().set_parent(&window).add_filter(title, &extensions);
    let picked = if multiple {
        dialog.blocking_pick_files().unwrap_or_default()
    } else {
        dialog.blocking_pick_file().into_iter().collect()
    };
    picked.into_iter().map(|p| file_ref(&described(p.into_path())?)).collect()
}

/// folder は、最初に見せる場所。空なら Windows に任せる
#[tauri::command(async)]
fn pick_save(window: WebviewWindow, title: &str, extension: &str, name: &str, folder: &str) -> Result<Option<FileRef>, String> {
    let mut dialog = window.dialog().file().set_parent(&window).add_filter(title, &[extension]).set_file_name(name);
    if !folder.is_empty() {
        dialog = dialog.set_directory(folder);
    }
    let Some(picked) = dialog.blocking_save_file() else { return Ok(None) };
    file_ref(&files::with_extension(described(picked.into_path())?, extension)).map(Some)
}

#[tauri::command(async)]
fn read_file(path: PathBuf) -> Result<Response, String> {
    files::check_type(&path)?;
    described(std::fs::read(path)).map(Response::new)
}

/// 中身は本文、場所は path ヘッダー(URL エンコード)で受け取る。大きな絵を JSON にしないため
#[tauri::command(async)]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("中身がありません".into()) };
    let path = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("保存先がありません")?;
    let path = PathBuf::from(files::percent_decode(path)?);
    files::check_type(&path)?;
    described(files::replace(&path, data))
}

/// 渡されたファイルを 1 度だけ返す
#[tauri::command]
fn take_opened(session: State<Session>) -> Result<Option<FileRef>, String> {
    session.opened.lock().unwrap().take().map(|path| file_ref(&path)).transpose()
}

// --- 拡張のフォルダ ---

/// 空なら、標準の場所
fn extension_folder(app: &AppHandle, folder: &str) -> Result<PathBuf, String> {
    if !folder.is_empty() {
        return Ok(folder.into());
    }
    Ok(described(app.path().document_dir())?.join("ccpaint").join("extensions"))
}

#[tauri::command(async)]
fn list_extensions(app: AppHandle, folder: &str) -> Result<Vec<files::ExtensionFile>, String> {
    described(files::list_extensions(&extension_folder(&app, folder)?))
}

#[tauri::command(async)]
fn read_extension(app: AppHandle, folder: &str, file: &str) -> Result<String, String> {
    if !files::is_extension(file) {
        return Err("拡張のファイルではありません".into());
    }
    described(std::fs::read_to_string(extension_folder(&app, folder)?.join(file)))
}

/// なければ説明書と一緒に作り、エクスプローラーで開く
#[tauri::command(async)]
fn open_extension_folder(app: AppHandle, folder: &str) -> Result<(), String> {
    let folder = extension_folder(&app, folder)?;
    described(files::prepare_extensions(&folder))?;
    described(std::process::Command::new("explorer").arg(&folder).spawn()).map(drop)
}

#[tauri::command(async)]
fn pick_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    let Some(picked) = window.dialog().file().set_parent(&window).blocking_pick_folder() else { return Ok(None) };
    file_ref(&described(picked.into_path())?).map(|f| Some(f.path))
}

// --- 窓 ---

#[tauri::command(async)]
fn ask(window: WebviewWindow, message: &str, yes: &str) -> bool {
    window.dialog().message(message).title("ccpaint").parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom(yes.into(), "やめる".into()))
        .blocking_show()
}

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> Result<bool, String> {
    let full = !described(window.is_fullscreen())?;
    described(window.set_fullscreen(full))?;
    Ok(full)
}

#[tauri::command]
fn set_theme(window: WebviewWindow, light: bool) -> Result<(), String> {
    described(window.set_theme(Some(if light { Theme::Light } else { Theme::Dark })))
}

#[tauri::command]
fn set_modified(session: State<Session>, modified: bool) {
    session.modified.store(modified, Ordering::Relaxed);
}

/// 閉じるかどうかを、画面が引き受けた
#[tauri::command]
fn closing_received(session: State<Session>) {
    session.asked.store(false, Ordering::Relaxed);
}

#[tauri::command]
fn close_window(window: WebviewWindow) -> Result<(), String> {
    described(window.destroy())
}

#[tauri::command(async)]
fn is_associated() -> bool {
    association::is_registered()
}

#[tauri::command(async)]
fn set_associated(on: bool) -> Result<(), String> {
    described(if on { association::register() } else { association::unregister() })
}

/// 起動時の引数から、開くファイルを見つける
fn remember_opened(app: &AppHandle, args: &[String], folder: &Path) -> bool {
    let Some(path) = args.iter().skip(1).find(|a| !a.starts_with("--")) else { return false };
    *app.state::<Session>().opened.lock().unwrap() = Some(folder.join(path));
    true
}

fn main() {
    tauri::Builder::default()
        // 2 つめは起動せず、開いている窓にファイルを渡す。自動保存と設定を取り合わないようにもなる
        .plugin(tauri_plugin_single_instance::init(|app, args, folder| {
            if remember_opened(app, &args, Path::new(&folder)) {
                let _ = app.emit("opened", ());
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Session::default())
        .invoke_handler(tauri::generate_handler![
            pick_open, pick_save, read_file, write_file, take_opened,
            list_extensions, read_extension, open_extension_folder, pick_folder,
            ask, toggle_fullscreen, set_theme, set_modified, closing_received, close_window,
            is_associated, set_associated,
        ])
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            remember_opened(app.handle(), &args, &std::env::current_dir().unwrap_or_default());
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("ccpaint")
                .inner_size(1600.0, 1000.0)
                .maximized(true)
                // 画像や .ora のドロップを、画面側で受け取れるようにする
                .disable_drag_drop_handler()
                .on_document_title_changed(|window, title| {
                    let _ = window.set_title(&title);
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else { return };
            let session = window.state::<Session>();
            if !session.modified.load(Ordering::Relaxed) {
                return;
            }
            // 前に尋ねても受け取られていなければ、画面が止まっているので閉じる。絵は自動保存から戻せる
            if !session.asked.swap(true, Ordering::Relaxed) {
                api.prevent_close();
                let _ = window.emit("closing", ());
            }
        })
        .run(tauri::generate_context!())
        .expect("アプリを起動できません");
}
