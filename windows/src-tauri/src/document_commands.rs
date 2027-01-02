//! The commands for the open document: opening, reading, saving, exporting and
//! following its links.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

use crate::new_window;
use crate::paths::{self, LinkAction};
use crate::session::{
    begin_open, changed_on_disk, commit_read, describe, follow, is_read_only, lock_session,
    save_file, wait_for_file_io, Document, Followed, Read, Session, Shared,
};
#[cfg(windows)]
use crate::shutdown;
use crate::{document, last_read, protocol, recent_files, relocate, watch, workspace, MAIN};

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

/// "name - quikan" for an open file, "quikan" for an untitled document.
fn set_title(app: &AppHandle, path: Option<&Path>) {
    let Some(window) = main_window(app) else {
        return;
    };
    let title = match path {
        Some(path) => format!(
            "{} - quikan",
            path.file_name().unwrap_or_default().to_string_lossy()
        ),
        None => "quikan".to_string(),
    };
    let _ = window.set_title(&title);
}

/// Only reports: what we hold stays as it was until the UI reloads, so a save
/// made after "keep my changes" still meets the conflict check. False when the
/// file could not be read.
fn report_change(app: &AppHandle, path: &Path) -> bool {
    let changed = changed_on_disk(&app.state::<Mutex<Session>>(), path);
    if changed == Some(true) {
        let _ = app.emit("document-changed", ());
    }
    changed.is_some()
}

/// Reads `path` and makes it the open document. `None` when the read is out of
/// date: see `Session::commit`.
pub(crate) fn load(
    app: &AppHandle,
    path: PathBuf,
    anchor: Option<String>,
    read: Read,
) -> Result<Option<Document>, String> {
    let opened = matches!(read, Read::Open { .. });
    // Watching starts before the read, so a write in between is still reported.
    let watcher = {
        let (app, watched) = (app.clone(), path.clone());
        watch::watch(&path, move || report_change(&app, &watched))
    };
    let target = document::write_target(&path);
    let bytes = document::read_bytes(&target)?;
    // Asked before the session is locked: see `is_read_only`.
    let read_only = is_read_only(&path).unwrap_or(false);
    let state = app.state::<Mutex<Session>>();
    let Some((mut session, text)) = commit_read(&state, path.clone(), target, bytes, read)? else {
        return Ok(None);
    };
    session.watcher = Some(watcher);
    set_title(app, Some(&path));
    let document = describe(&session, text, anchor, read_only);
    drop(session);
    if opened {
        recent_files::note(app, &path);
    }
    Ok(Some(document))
}

/// Opens what the command line, a drop or a link asked for.
#[tauri::command]
pub(crate) async fn open_pending(
    app: AppHandle,
    state: Shared<'_>,
) -> Result<Option<Document>, String> {
    wait_for_file_io(&state);
    let copy = lock_session(&state).copy.take();
    if let Some(key) = copy {
        let (name, text, format, bytes) = new_window::copies(&app)
            .and_then(|dir| new_window::take_copy(&dir, &key))
            .ok_or("new_window_failed")?;
        let mut session = lock_session(&state);
        new_window::adopt(&mut session, bytes, format);
        set_title(&app, None);
        return Ok(Some(describe(&session, text, None, false).copy_of(name)));
    }
    let pending = {
        let mut session = lock_session(&state);
        // Only a real open takes a ticket: an empty call must not void one in flight.
        session
            .pending
            .take()
            .map(|pending| (pending, session.begin_open()))
    };
    match pending {
        Some(((path, anchor), read)) => load(&app, path, anchor, read),
        None => Ok(None),
    }
}

#[tauri::command]
pub(crate) fn retain_visits(state: Shared<'_>, current: u64, keep: Vec<u64>) {
    lock_session(&state).retain_visits(current, &keep);
}

// An unavailable directory can be an offline share. Keep the visit for a retry.
fn visit_is_gone(path: &Path) -> bool {
    match path.metadata() {
        Ok(info) => info.is_dir(),
        Err(error) => {
            error.kind() == std::io::ErrorKind::NotFound && path.parent().is_some_and(Path::is_dir)
        }
    }
}

/// Opens a file this window had open before, by the id it had then.
#[tauri::command]
pub(crate) async fn open_visited(
    app: AppHandle,
    state: Shared<'_>,
    id: u64,
) -> Result<Option<Document>, String> {
    wait_for_file_io(&state);
    let (path, read) = {
        let mut session = lock_session(&state);
        let path = session.visited.get(&id).cloned();
        let path = path.ok_or_else(|| workspace::NOT_A_READABLE_FILE.to_string())?;
        (path, session.begin_open())
    };
    if visit_is_gone(&path) {
        return Err(workspace::NOT_A_READABLE_FILE.into());
    }
    load(&app, path, None, read)
}

#[tauri::command]
pub(crate) async fn reload(
    app: AppHandle,
    state: Shared<'_>,
    id: u64,
    fresh: bool,
) -> Result<Option<Document>, String> {
    wait_for_file_io(&state);
    let start = lock_session(&state).reload_start(id, fresh);
    match start {
        Some((path, read)) => load(&app, path, None, read),
        None => Ok(None),
    }
}

/// A dialog owned by the window, so nothing can be typed behind it.
pub(crate) fn dialog(app: &AppHandle) -> FileDialogBuilder<Wry> {
    let builder = app.dialog().file();
    match main_window(app) {
        Some(window) => builder.set_parent(&window),
        None => builder,
    }
}

/// The local path a dialog returned; `None` when it was cancelled.
pub(crate) fn picked_path(picked: Option<FilePath>) -> Option<PathBuf> {
    picked.and_then(|p| p.into_path().ok())
}

/// Asks where to save a file of one kind. `None` when cancelled.
fn pick_save(
    app: &AppHandle,
    kind: &str,
    extensions: &[&str],
    suggested: String,
) -> Option<PathBuf> {
    picked_path(
        dialog(app)
            .add_filter(kind, extensions)
            .set_file_name(suggested)
            .blocking_save_file(),
    )
}

#[tauri::command]
pub(crate) async fn open_dialog(app: AppHandle) -> Result<Option<Document>, String> {
    let picked = dialog(&app)
        .add_filter("Markdown", &workspace::READABLE)
        .blocking_pick_file();
    match picked_path(picked) {
        Some(path) => {
            let read = begin_open(&app.state::<Mutex<Session>>());
            load(&app, path, None, read)
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub(crate) fn new_document(app: AppHandle, state: Shared) -> Document {
    let mut session = lock_session(&state);
    session.clear_document();
    set_title(&app, None);
    describe(&session, String::new(), None, false)
}

#[tauri::command]
pub(crate) async fn save(
    state: Shared<'_>,
    id: u64,
    text: String,
    confirmation: Option<u64>,
) -> Result<(), String> {
    Ok(save_file(&state, id, &text, confirmation)?)
}

#[derive(serde::Deserialize)]
pub(crate) struct ReplacementPrompt {
    title: String,
    overwrite: String,
    cancel: String,
}

#[tauri::command]
pub(crate) async fn save_as(
    app: AppHandle,
    state: Shared<'_>,
    id: u64,
    text: String,
    suggested: String,
    prompt: ReplacementPrompt,
) -> Result<Option<Document>, String> {
    let Some(path) = pick_save(&app, "Markdown", &paths::MARKDOWN, suggested) else {
        return Ok(None);
    };
    let target = document::write_target(&path);
    loop {
        if lock_session(&state).token != id || document::write_target(&path) != target {
            return Err(document::Error::Conflict.into());
        }
        let version = document::read_version(&target)?;
        if let Some(bytes) = &version {
            let mut message = format!("{}\n{} B", path.display(), bytes.len());
            if let Some(modified) = modified_description(&target) {
                message.push('\n');
                message.push_str(&modified);
            }
            let builder = app
                .dialog()
                .message(message)
                .title(prompt.title.clone())
                .buttons(MessageDialogButtons::OkCancelCustom(
                    prompt.overwrite.clone(),
                    prompt.cancel.clone(),
                ));
            let dialog = match main_window(&app) {
                Some(window) => builder.parent(&window),
                None => builder,
            };
            if !dialog.blocking_show() {
                return Ok(None);
            }
        }
        let result = save_copy(
            &state,
            id,
            path.clone(),
            &target,
            version.as_deref(),
            &text,
            |path, read| load(&app, path, None, read),
        );
        if !matches!(&result, Err(message) if message == "conflict") {
            return result;
        }
        // The target was created or changed while the panel was open. Ask
        // again with the new version, without reusing the previous consent.
    }
}

#[cfg(windows)]
fn modified_description(path: &Path) -> Option<String> {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::System::Time::FileTimeToSystemTime;

    let ticks = std::fs::metadata(path).ok()?.last_write_time();
    let file_time = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut utc = SYSTEMTIME::default();
    // SAFETY: both pointers refer to live values of the required layouts.
    if unsafe { FileTimeToSystemTime(&file_time, &mut utc) } == 0 {
        return None;
    }
    Some(format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02} UTC",
        utc.wYear, utc.wMonth, utc.wDay, utc.wHour, utc.wMinute, utc.wSecond
    ))
}

#[cfg(not(windows))]
fn modified_description(_: &Path) -> Option<String> {
    None
}

/// Writes `text` to `path` in the open document's format and opens it with `load`.
fn save_copy(
    state: &Mutex<Session>,
    id: u64,
    path: PathBuf,
    target: &Path,
    version: Option<&[u8]>,
    text: &str,
    load: impl FnOnce(PathBuf, Read) -> Result<Option<Document>, String>,
) -> Result<Option<Document>, String> {
    let (bytes, format) = {
        let session = lock_session(state);
        if session.token != id {
            return Err(document::Error::Conflict.into());
        }
        (
            document::encode_over(text, session.format, &session.disk),
            session.format,
        )
    };
    document::write_document(&path, target, &bytes, version)?;
    let read = begin_open(state);
    let saved = load(path, read)?;
    // `None` when a newer open overtook this one.
    if let Some(saved) = &saved {
        lock_session(state).keep_format(saved, format, &bytes);
    }
    Ok(saved)
}

/// Writes an exported file, remembers it for `open_export` and returns the path
/// the UI names.
#[cfg_attr(all(not(windows), not(test)), allow(dead_code))]
fn write_export(
    state: &Mutex<Session>,
    path: &Path,
    bytes: &[u8],
) -> Result<Option<String>, String> {
    document::write(path, bytes, None)?;
    lock_session(state).exported = Some(path.to_path_buf());
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub(crate) async fn save_html(
    app: AppHandle,
    html: String,
    suggested: String,
) -> Result<Option<String>, String> {
    let Some(path) = pick_save(&app, "HTML", &["html"], suggested) else {
        return Ok(None);
    };
    write_export(&app.state::<Mutex<Session>>(), &path, html.as_bytes())
}

/// The file exported last. An error when it is gone: Windows would answer that
/// with a dialog of its own.
fn exported_file(state: &Mutex<Session>) -> Result<Option<PathBuf>, String> {
    let exported = lock_session(state).exported.clone();
    if let Some(path) = &exported {
        std::fs::metadata(path).map_err(|error| error.to_string())?;
    }
    Ok(exported)
}

/// Opens the file exported last, or shows it in its folder. The web view names
/// no path: it could open any file with one.
#[tauri::command]
pub(crate) async fn open_export(app: AppHandle, in_folder: bool) -> Result<(), String> {
    let Some(path) = exported_file(&app.state::<Mutex<Session>>())? else {
        return Ok(());
    };
    let opened = if in_folder {
        app.opener().reveal_item_in_dir(path)
    } else {
        app.opener().open_path(path.to_string_lossy(), None::<&str>)
    };
    opened.map_err(|error| error.to_string())
}

/// Saves the exported page `html` as a PDF. The file is written whole or not at
/// all, like every other save.
#[tauri::command]
pub(crate) async fn save_pdf(
    app: AppHandle,
    html: String,
    suggested: String,
    paper: String,
) -> Result<Option<String>, String> {
    let Some(path) = pick_save(&app, "PDF", &["pdf"], suggested) else {
        return Ok(None);
    };
    #[cfg(windows)]
    return crate::pdf::print(&app, &html, &paper, |pdf| {
        write_export(&app.state::<Mutex<Session>>(), &path, &pdf)
    });
    #[cfg(not(windows))]
    {
        let _ = (html, paper, path);
        Err("pdf_failed".into())
    }
}

/// The paper a PDF takes while the setting names none.
#[tauri::command]
pub(crate) async fn default_paper() -> &'static str {
    #[cfg(windows)]
    return crate::pdf::region_paper();
    #[cfg(not(windows))]
    "a4"
}

/// The picture, video or sound behind a `quikan-local` path of the open
/// document, for Export as HTML. The preview could already load it.
#[tauri::command]
pub(crate) async fn media_data_url(app: AppHandle, path: String) -> Option<String> {
    let (token, folder) = lock_session(&app.state::<Mutex<Session>>()).local_source();
    protocol::data_url(&path, token, folder.as_deref())
}

#[tauri::command]
pub(crate) async fn follow_link(app: AppHandle, href: String) -> Followed {
    // Not a `State` argument: an async command that borrows one must return a Result.
    let state = app.state::<Mutex<Session>>();
    // The files are looked at outside the lock, as in `follow`.
    let (_, folder) = lock_session(&state).local_source();
    match paths::link_action(folder.as_deref(), &href) {
        LinkAction::Document { path, anchor } => return follow(&state, path, anchor),
        LinkAction::Browser(url) => {
            let _ = app.opener().open_url(url, None::<&str>);
        }
        LinkAction::Open(path) => {
            let _ = app.opener().open_path(path.to_string_lossy(), None::<&str>);
        }
        LinkAction::Reveal(path) => {
            let _ = app.opener().reveal_item_in_dir(path);
        }
        LinkAction::Missing => return Followed::Missing,
        LinkAction::Ignore => {}
    }
    Followed::Elsewhere
}

#[tauri::command]
pub(crate) async fn rename_document(
    app: AppHandle,
    id: u64,
    name: String,
) -> Result<Option<Document>, String> {
    let path = lock_session(&app.state::<Mutex<Session>>()).path.clone();
    let new = path.and_then(|path| relocate::renamed(&path, &name));
    relocate_to(&app, id, &new.ok_or(relocate::INVALID_NAME)?)
}

#[tauri::command]
pub(crate) async fn move_document(app: AppHandle, id: u64) -> Result<Option<Document>, String> {
    let path = lock_session(&app.state::<Mutex<Session>>()).path.clone();
    let Some((path, name)) = path.as_ref().and_then(|p| Some((p, p.file_name()?))) else {
        return Ok(None);
    };
    let mut picker = dialog(&app);
    if let Some(folder) = path.parent() {
        picker = picker.set_directory(folder);
    }
    let Some(folder) = picker.blocking_pick_folder() else {
        return Ok(None);
    };
    let folder = folder.into_path().map_err(|_| relocate::INVALID_NAME)?;
    relocate_to(&app, id, &folder.join(name))
}

/// Moves the open file and everything that names it. The document keeps its id.
fn relocate_to(app: &AppHandle, id: u64, new: &Path) -> Result<Option<Document>, String> {
    let state = app.state::<Mutex<Session>>();
    let Some(old) = relocate::relocate(&state, id, new)? else {
        return Ok(None);
    };
    recent_files::moved(app, &old, new);
    last_read::moved(app, &old, new);
    let watcher = {
        let (app, watched) = (app.clone(), new.to_path_buf());
        watch::watch(new, move || report_change(&app, &watched))
    };
    let read_only = is_read_only(new).unwrap_or(false);
    let document = {
        let mut session = lock_session(&state);
        if session.token != id {
            return Ok(None);
        }
        session.watcher = Some(watcher);
        let (text, _) = document::decode(&session.disk)?;
        describe(&session, text, None, read_only)
    };
    set_title(app, Some(new));
    // A change made just before the move has no watcher to report it.
    report_change(app, new);
    Ok(Some(document))
}

/// The pages the app opens outside itself. The web view names one; it never gives an address.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Page {
    /// Windows lets only the user choose the default app, on this settings page.
    DefaultApps,
    Releases,
}

impl Page {
    fn url(self) -> &'static str {
        match self {
            Page::DefaultApps => "ms-settings:defaultapps",
            Page::Releases => "https://github.com/anels/quikan/releases",
        }
    }
}

#[tauri::command]
pub(crate) async fn open_page(app: AppHandle, page: Page) -> Result<(), String> {
    app.opener()
        .open_url(page.url(), None::<&str>)
        .map_err(|_| OPEN_PAGE_FAILED.to_string())
}

const OPEN_PAGE_FAILED: &str = "open_page_failed";

/// The UI kept its own text after a reload was already read, so the next save
/// reports a conflict.
#[tauri::command]
pub(crate) fn keep_mine(state: Shared, id: u64) {
    lock_session(&state).keep_mine(id);
}

/// Whether the open document's file is read-only now. `None` when that cannot be
/// told: document `id` is not open any more, has no file, or it is out of reach.
#[tauri::command]
pub(crate) async fn read_only(state: Shared<'_>, id: u64) -> Result<Option<bool>, String> {
    let path = {
        let session = lock_session(&state);
        session.path.clone().filter(|_| session.token == id)
    };
    Ok(path.and_then(|path| is_read_only(&path)))
}

/// Why Windows should not end the session: unsaved text. `None` once saved.
#[tauri::command]
pub(crate) fn set_unsaved(reason: Option<String>) {
    #[cfg(windows)]
    shutdown::set_reason(reason.as_deref());
    #[cfg(not(windows))]
    drop(reason);
}

#[tauri::command]
pub(crate) fn renderer_url() -> String {
    protocol::scheme_url("quikan-web", "renderer.html")
}

#[tauri::command]
pub(crate) fn close_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = main_window(&app) {
        window.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_web_view_names_a_page_and_rust_holds_its_address() {
        let page = |name: &str| serde_json::from_str::<Page>(name).unwrap().url();
        assert_eq!(page("\"default_apps\""), "ms-settings:defaultapps");
        assert_eq!(
            page("\"releases\""),
            "https://github.com/anels/quikan/releases"
        );
    }

    #[test]
    fn a_missing_visit_is_retained_if_its_directory_is_unavailable() {
        let root = tempfile::tempdir().unwrap();
        let parent = root.path().join("folder");
        let path = parent.join("a.md");
        std::fs::create_dir(&parent).unwrap();
        std::fs::write(&path, "text").unwrap();
        assert!(!visit_is_gone(&path));
        std::fs::remove_file(&path).unwrap();
        assert!(visit_is_gone(&path));
        std::fs::create_dir(&path).unwrap();
        assert!(visit_is_gone(&path));
        std::fs::remove_dir_all(parent).unwrap();
        assert!(!visit_is_gone(&path));
    }

    /// What `load` does without a window: reads the file and commits it.
    fn open(state: &Mutex<Session>, path: PathBuf, read: Read) -> Result<Option<Document>, String> {
        let bytes = std::fs::read(&path).unwrap();
        Ok(commit_read(
            state,
            path.clone(),
            document::write_target(&path),
            bytes,
            read,
        )?
        .map(|(session, text)| describe(&session, text, None, false)))
    }

    #[test]
    fn save_as_writes_the_open_documents_format_and_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new) = (dir.path().join("a.md"), dir.path().join("b.md"));
        std::fs::write(&old, "\u{feff}one\r\n").unwrap();
        let state = Mutex::new(Session::default());
        let read = begin_open(&state);
        open(&state, old, read).unwrap();

        // No line ending left to read the format from: only `keep_format` has it.
        let id = lock_session(&state).token;
        let target = document::write_target(&new);
        let saved = save_copy(&state, id, new.clone(), &target, None, "two", |p, r| {
            open(&state, p, r)
        });
        assert!(saved.unwrap().is_some());

        assert_eq!(std::fs::read(&new).unwrap(), "\u{feff}two".as_bytes());
        let session = lock_session(&state);
        assert_eq!(session.path.as_deref(), Some(new.as_path()));
        assert!(session.format.bom && session.format.crlf);
    }

    #[test]
    fn save_and_save_as_check_the_encoded_size_before_replacing() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.md");
        let dst = dir.path().join("dst.md");
        let original = b"\xef\xbb\xbfold\r\n";
        for size in [63_999_999usize, 64_000_000, 64_000_001] {
            for as_copy in [false, true] {
                std::fs::write(&src, original).unwrap();
                std::fs::write(&dst, original).unwrap();
                let state = Mutex::new(Session::default());
                open(&state, src.clone(), begin_open(&state))
                    .unwrap()
                    .unwrap();
                let id = lock_session(&state).token;
                let text = "a".repeat(size - 5) + "\n";
                let target = if as_copy { &dst } else { &src };
                let result = if as_copy {
                    save_copy(
                        &state,
                        id,
                        dst.clone(),
                        &document::write_target(&dst),
                        Some(original),
                        &text,
                        |p, r| open(&state, p, r),
                    )
                    .map(|_| ())
                } else {
                    save_file(&state, id, &text, None).map_err(String::from)
                };
                if size <= 64_000_000 {
                    result.unwrap();
                    let bytes = document::read_bytes(target).unwrap();
                    assert_eq!(bytes.len(), size);
                    assert!(document::decode(&bytes).unwrap().0 == text);
                } else {
                    assert_eq!(result, Err("too_large".into()));
                    assert_eq!(std::fs::read(target).unwrap(), original);
                    assert_eq!(lock_session(&state).disk, original);
                }
            }
        }
    }

    #[test]
    fn an_export_writes_the_bytes_and_remembers_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.html");
        let state = Mutex::new(Session::default());
        let saved = write_export(&state, &path, b"<p>x</p>").unwrap();
        assert_eq!(saved.as_deref(), path.to_str());
        assert_eq!(std::fs::read(&path).unwrap(), b"<p>x</p>");
        assert!(write_export(&state, &dir.path().join("gone/a.html"), b"x").is_err());
        assert_eq!(exported_file(&state).unwrap().as_ref(), Some(&path));
        std::fs::remove_file(&path).unwrap();
        assert!(exported_file(&state).is_err());
    }
}
