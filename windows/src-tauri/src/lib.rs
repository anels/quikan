//! The Windows shell. Absolute paths never travel from the web view to Rust: a
//! document is chosen by the command line, a native dialog, a file drop, or a
//! link that passed `paths::link_action`, and Rust remembers which one is open.
//! The folder tree and search take relative paths from the web view, but only
//! through `paths::resolve_in_base` inside the open folder.
//!
//! A command that reads or writes files is `async`, so its file work runs off
//! the main thread. Such commands can run in parallel: `Session` turns away an
//! open that a newer one overtook and a reload that a save overtook.

mod document;
mod document_commands;
mod fonts;
mod last_read;
mod new_window;
mod paths;
mod pdf;
mod preview_process;
mod protocol;
mod readers;
mod recent_files;
mod relocate;
mod session;
mod shutdown;
mod watch;
mod workspace;
mod workspace_commands;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{DragDropEvent, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use recent_files::RecentFiles;
use session::{lock_session, Session};
use workspace::OPEN_FOLDER_FAILED;
use workspace_commands::{set_workspace, start_history};

/// The one window's label.
const MAIN: &str = "main";

/// What the command line named, resolved against the working directory: a
/// file to open, or a folder for the tree. `quikan README.md`, `quikan .`.
fn target_from(arg: Option<std::ffi::OsString>) -> Option<PathBuf> {
    std::path::absolute(arg?).ok()
}

/// The error code for a command line that names nothing there is.
const TARGET_MISSING: &str = "target_missing";

/// What a start from the command line opens: a folder becomes the workspace,
/// a file waits to be opened as the document.
fn session_from(target: Option<PathBuf>) -> Session {
    let mut session = Session::default();
    match target {
        Some(path) if path.is_dir() => match workspace::Workspace::open(path) {
            Ok(workspace) => session.workspace = Some(workspace),
            Err(_) => session.workspace_error = Some(OPEN_FOLDER_FAILED.into()),
        },
        Some(path) if path.is_file() => session.request_open(path, None),
        Some(_) => session.workspace_error = Some(TARGET_MISSING.into()),
        None => {}
    }
    session
}

pub fn run() {
    let (copy, args) = new_window::arguments(std::env::args_os().skip(1).collect());
    let targets: Vec<PathBuf> = args
        .into_iter()
        .filter_map(|arg| target_from(Some(arg)))
        .collect();
    // With several files, this window takes the first.
    let target = targets.first().cloned();
    let mut session = session_from(target.clone());
    session.copy = copy;
    let local_reads = readers::Readers::default();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Mutex::new(session))
        .register_uri_scheme_protocol("quikan-web", |_, request| {
            protocol::serve_web(request.uri().path())
        })
        .register_asynchronous_uri_scheme_protocol(
            "quikan-local",
            move |context, request, responder| {
                let app = context.app_handle().clone();
                let document = lock_session(&app.state::<Mutex<Session>>()).token;
                local_reads.run(document, move || {
                    // The document open by now: a request it did not make is not read.
                    let (token, folder) =
                        lock_session(&app.state::<Mutex<Session>>()).local_source();
                    let range = request.headers().get("Range");
                    responder.respond(protocol::serve_local(
                        request.uri().path(),
                        token,
                        folder.as_deref(),
                        range.and_then(|range| range.to_str().ok()),
                    ))
                });
            },
        )
        .invoke_handler(tauri::generate_handler![
            fonts::list_fonts,
            new_window::open_workspace_window,
            new_window::duplicate_window,
            document_commands::open_pending,
            document_commands::open_dialog,
            document_commands::retain_visits,
            document_commands::open_visited,
            document_commands::reload,
            document_commands::new_document,
            document_commands::save,
            document_commands::save_as,
            document_commands::save_html,
            document_commands::save_pdf,
            document_commands::default_paper,
            document_commands::open_export,
            document_commands::open_page,
            document_commands::rename_document,
            document_commands::move_document,
            document_commands::media_data_url,
            document_commands::follow_link,
            document_commands::renderer_url,
            document_commands::close_window,
            document_commands::keep_mine,
            document_commands::read_only,
            document_commands::set_unsaved,
            last_read::last_read,
            last_read::mark_read,
            last_read::forget_last_read,
            recent_files::recent_files,
            recent_files::open_recent_file,
            recent_files::open_last_file,
            recent_files::clear_recent_files,
            workspace_commands::workspace_open_dialog,
            workspace_commands::workspace_close,
            workspace_commands::workspace_state,
            workspace_commands::workspace_recent,
            workspace_commands::workspace_open_recent,
            workspace_commands::workspace_children,
            workspace_commands::workspace_is_open_document,
            workspace_commands::workspace_place,
            workspace_commands::workspace_files,
            workspace_commands::workspace_search,
            workspace_commands::open_workspace_file
        ])
        .setup(move |app| {
            let mut files = RecentFiles::default();
            if let Ok(dir) = app.path().app_config_dir() {
                files = RecentFiles::read(dir.join("recent-files.json"));
                start_history(&app.state::<Mutex<Session>>(), dir.join("workspaces.json"));
                if let Some((alone, lock)) = recent_files::join_instances(&dir.join("running.lock"))
                {
                    lock_session(&app.state::<Mutex<Session>>()).may_reopen =
                        recent_files::may_reopen(alone, target.as_deref());
                    app.manage(lock);
                }
            }
            app.manage(Mutex::new(files));
            for path in new_window::others(&targets, targets.first()) {
                // A window that does not start leaves this one as it is.
                let _ = new_window::start(&[path.as_os_str()]);
            }
            #[cfg_attr(not(windows), allow(unused_variables))]
            let window = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
                .title("quikan")
                .inner_size(1100.0, 780.0)
                .min_inner_size(520.0, 360.0)
                // The window itself only ever shows the app's own page.
                .on_navigation(|url| may_navigate(url, cfg!(debug_assertions)))
                .build()?;
            #[cfg(windows)]
            {
                shutdown::guard(window.hwnd()?.0);
                let app = app.handle().clone();
                window.with_webview(move |webview| {
                    preview_process::watch(&webview, move || {
                        let _ = app.emit("preview-crashed", ());
                    });
                })?;
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // The UI knows whether there are unsaved changes.
                api.prevent_close();
                let _ = window.emit("close-requested", ());
            }
            // PDF export has a window of its own.
            WindowEvent::Focused(true) if window.label() == MAIN => {
                let _ = window.emit("window-focused", ());
            }
            WindowEvent::Resized(size) if window.label() == MAIN => {
                show_page(window, size.width > 0)
            }
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                // Looking at the files can stall on a slow share: not on the main thread.
                let (window, paths) = (window.clone(), paths.clone());
                std::thread::spawn(move || dropped(&window, &paths));
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("failed to start quikan");
}

/// A minimized window has no size, but its page goes on as if it showed, and what
/// changed there would count as read. Hidden, the page can tell.
fn show_page(window: &tauri::Window, shown: bool) {
    static HIDDEN: AtomicBool = AtomicBool::new(false);
    if HIDDEN.swap(!shown, Ordering::Relaxed) != shown {
        return;
    }
    let Some(page) = window.get_webview_window(MAIN) else {
        return;
    };
    let page: &tauri::Webview = page.as_ref();
    let _ = if shown { page.show() } else { page.hide() };
    // The window got the focus back before there was a page to give it to.
    if shown && window.is_focused().unwrap_or(false) {
        let _ = page.set_focus();
    }
}

/// Whether the window may go to `url`: only the app's own page, and in a debug
/// build the dev server.
fn may_navigate(url: &tauri::Url, debug: bool) -> bool {
    url.scheme() == "tauri"
        || url.host_str() == Some("tauri.localhost")
        || (debug && url.host_str() == Some("localhost"))
}

/// The folder and the file that a drop of `paths` opens: the first of each.
fn drop_targets(paths: &[PathBuf]) -> (Option<&PathBuf>, Option<&PathBuf>) {
    (
        paths.iter().find(|p| p.is_dir()),
        paths.iter().find(|p| p.is_file()),
    )
}

/// Opens what was dropped on the window.
fn dropped(window: &tauri::Window, paths: &[PathBuf]) {
    let (folder, file) = drop_targets(paths);
    if let Some(folder) = folder {
        let state = window.state::<Mutex<Session>>();
        match set_workspace(&state, folder.clone()) {
            Ok(info) => {
                let _ = window.emit("workspace-opened", info);
            }
            Err(code) => {
                let _ = window.emit("workspace-open-failed", code);
            }
        }
    }
    if let Some(path) = file {
        lock_session(&window.state::<Mutex<Session>>()).request_open(path.clone(), None);
        let _ = window.emit("open-requested", ());
    }
    for path in new_window::others(paths, file) {
        let _ = new_window::start(&[path.as_os_str()]);
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::document::tests::file_holding;

    #[test]
    fn the_window_navigates_only_to_the_apps_own_page() {
        let may = |url: &str, debug| may_navigate(&url.parse().unwrap(), debug);
        for url in ["tauri://localhost/index.html", "http://tauri.localhost/"] {
            assert!(may(url, false), "{url}");
        }
        for url in [
            "https://example.com/",
            "http://tauri.localhost.example.com/",
            "http://quikan-web.localhost/renderer.html",
            "file:///etc/passwd",
            "data:text/html,x",
        ] {
            assert!(!may(url, false) && !may(url, true), "{url}");
        }
        assert!(may("http://localhost:1420/", true));
        assert!(!may("http://localhost:1420/", false));
    }

    #[test]
    fn a_drop_opens_the_first_folder_and_the_first_file() {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, "x").unwrap();
            path
        };
        let (a, b) = (make("a.md"), make("b.md"));
        let folder = dir.path().to_path_buf();
        let paths = [dir.path().join("gone"), folder.clone(), a.clone(), b];
        assert_eq!(drop_targets(&paths), (Some(&folder), Some(&a)));
        assert_eq!(drop_targets(&paths[..1]), (None, None));
    }

    #[test]
    fn the_command_line_takes_a_file_or_a_folder() {
        let (dir, file) = file_holding("x");
        let arg = |p: &Path| Some(p.as_os_str().to_owned());
        assert_eq!(target_from(arg(&file)), Some(file.clone()));
        assert_eq!(target_from(arg(dir.path())), Some(dir.path().to_path_buf()));
        let missing = dir.path().join("missing.md");
        assert_eq!(target_from(arg(&missing)), Some(missing));
        assert_eq!(target_from(None), None);
    }

    #[test]
    fn a_folder_on_the_command_line_opens_as_the_workspace() {
        let (dir, file) = file_holding("x");
        let session = session_from(Some(dir.path().to_path_buf()));
        assert!(session.workspace.is_some());
        assert!(session.pending.is_none());
        let session = session_from(Some(file.clone()));
        assert!(session.workspace.is_none());
        assert_eq!(session.pending.map(|(path, _)| path), Some(file));
        let session = session_from(None);
        assert!(session.workspace.is_none() && session.pending.is_none());
        assert!(session.workspace_error.is_none());
    }

    #[test]
    fn a_missing_path_on_the_command_line_is_reported() {
        let (dir, _) = file_holding("x");
        let session = session_from(Some(dir.path().join("missing.md")));
        assert!(session.pending.is_none());
        assert_eq!(session.workspace_error.as_deref(), Some(TARGET_MISSING));
    }
}
