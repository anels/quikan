//! The folder commands behind the tree, search and quick open. A folder's path
//! comes from a dialog, a drop, the command line or the recent list, never from
//! the web view. The web view names files only relative to the open folder,
//! and those names go through `paths::resolve_in_base` inside it.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::document_commands::{dialog, load, picked_path};
use crate::paths;
use crate::session::{lock_session, wait_for_file_io, Document, Session, Shared};
use crate::workspace::{self, NOT_A_READABLE_FILE, NO_FOLDER, OPEN_FOLDER_FAILED};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Folder {
    name: String,
    /// Changes with every opened folder; stale reads carry the old one.
    id: u64,
}

fn folder_name(root: &Path) -> String {
    // A drive or UNC root has no file name; show the path itself.
    root.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

fn folder_info(workspace: &workspace::Workspace) -> Folder {
    Folder {
        name: folder_name(workspace.root()),
        id: workspace.id(),
    }
}

/// Makes `path` the open folder.
pub(crate) fn set_workspace(state: &Mutex<Session>, path: PathBuf) -> Result<Folder, String> {
    let next = workspace::Workspace::open(path).map_err(|_| OPEN_FOLDER_FAILED.to_string())?;
    let (info, root) = (folder_info(&next), next.root().to_path_buf());
    {
        let mut session = lock_session(state);
        session.replace_workspace(Some(next));
        workspace::remember(&mut session.recent, &root);
    }
    write_history(state);
    Ok(info)
}

fn close_workspace(state: &Mutex<Session>) {
    lock_session(state).replace_workspace(None);
    write_history(state);
}

/// Remembers which folder is open now, or that none is.
fn write_history(state: &Mutex<Session>) {
    // One at a time, each with the session as it is by then, so the last is right.
    static WRITING: Mutex<()> = Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let (open, recent, file) = {
        let session = lock_session(state);
        let open = session.workspace.as_ref().map(|w| w.root().to_path_buf());
        (open, session.recent.clone(), session.history_file.clone())
    };
    // Small, but a roaming profile can make it slow: not under the lock.
    if let Some(file) = file {
        workspace::update_history(&file, open.as_deref(), &recent);
    }
}

/// Reads the folders remembered in `file` and opens what this launch shows.
pub(crate) fn start_history(state: &Mutex<Session>, file: PathBuf) {
    let history = workspace::load_history(&file);
    let named = {
        let mut session = lock_session(state);
        session.recent = history.recent;
        session.history_file = Some(file);
        let named = session.workspace.is_some();
        restore(&mut session, history.closed);
        named
    };
    if named {
        write_history(state);
    }
}

/// What a launch opens: a folder named on the command line wins over the last
/// session, and a remembered folder that cannot be opened is dropped. One that
/// was `closed` stays closed, and one on a share waits for the user to open it.
fn restore(session: &mut Session, closed: bool) {
    if let Some(open) = &session.workspace {
        workspace::remember(&mut session.recent, open.root());
        return;
    }
    let last = session.recent.first().cloned();
    if let Some(last) = last.filter(|last| !closed && !paths::is_network_target(last)) {
        match workspace::Workspace::open(last) {
            Ok(open) => session.workspace = Some(open),
            Err(_) => {
                session.recent.remove(0);
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn workspace_open_dialog(
    app: AppHandle,
    state: Shared<'_>,
) -> Result<Option<Folder>, String> {
    let Some(path) = picked_path(dialog(&app).blocking_pick_folder()) else {
        return Ok(None);
    };
    set_workspace(&state, path).map(Some)
}

#[tauri::command]
pub(crate) async fn workspace_close(state: Shared<'_>) -> Result<(), String> {
    close_workspace(&state);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecentFolder {
    id: usize,
    name: String,
}

fn recent_folders(session: &mut Session) -> Vec<RecentFolder> {
    let ids = &mut session.recent_ids;
    session
        .recent
        .iter()
        .map(|path| {
            let known = ids.iter().position(|known| known == path);
            RecentFolder {
                id: known.unwrap_or_else(|| {
                    ids.push(path.clone());
                    ids.len() - 1
                }),
                name: folder_name(path),
            }
        })
        .collect()
}

#[tauri::command]
pub(crate) fn workspace_recent(state: Shared<'_>) -> Vec<RecentFolder> {
    recent_folders(&mut lock_session(&state))
}

/// Reopens one of them by its ID, so no path crosses the IPC.
#[tauri::command]
pub(crate) async fn workspace_open_recent(state: Shared<'_>, id: usize) -> Result<Folder, String> {
    let path = lock_session(&state).recent_ids.get(id).cloned();
    let path = path.ok_or_else(|| NO_FOLDER.to_string())?;
    set_workspace(&state, path)
}

/// The folder open at launch, and why one named on the command line failed to
/// open. Read once at startup.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceState {
    folder: Option<Folder>,
    error: Option<String>,
}

#[tauri::command]
pub(crate) fn workspace_state(state: Shared<'_>) -> WorkspaceState {
    let mut session = lock_session(&state);
    WorkspaceState {
        folder: session.workspace.as_ref().map(folder_info),
        // Taken, so a later read does not repeat it.
        error: session.workspace_error.take(),
    }
}

/// Runs `read` on the open folder under the lock. `read` only copies fields
/// out, so no filesystem work holds the lock.
fn with_workspace<T>(
    state: &Shared<'_>,
    read: impl FnOnce(&workspace::Workspace) -> T,
) -> Result<T, String> {
    let session = lock_session(state);
    session
        .workspace
        .as_ref()
        .map(read)
        .ok_or_else(|| NO_FOLDER.to_string())
}

/// One tree level; `path` is relative to the folder ("" is the root).
#[tauri::command]
pub(crate) async fn workspace_children(
    state: Shared<'_>,
    path: String,
) -> Result<Vec<workspace::Entry>, String> {
    let root = with_workspace(&state, |w| w.root().to_path_buf())?;
    workspace::children(&root, &path)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileList {
    folder: u64,
    entries: Vec<workspace::Entry>,
}

#[tauri::command]
pub(crate) async fn workspace_files(state: Shared<'_>) -> Result<Option<FileList>, String> {
    let (root, folder) = with_workspace(&state, |w| (w.root().to_path_buf(), w.id()))?;
    // A background walk can skip unreadable children. An unreadable root is an error.
    std::fs::read_dir(&root).map_err(|_| workspace::UNREADABLE_FOLDER.to_string())?;
    // Not cancelled by a search: the file list is what quick open lives on.
    let entries = workspace::files(&root, &|| false);
    // A folder replaced during the walk wins; its own list is on the way.
    let current = lock_session(&state).workspace.as_ref().map(|w| w.id());
    Ok((current == Some(folder)).then_some(FileList { folder, entries }))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SearchBatch {
    generation: u64,
    hits: Vec<workspace::Hit>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SearchDone {
    generation: u64,
    count: usize,
    truncated: bool,
}

/// Starts a search in the open folder and returns its generation. Results
/// arrive as `workspace-search-batch` events; a newer search, or closing the
/// folder, stops this one.
#[tauri::command]
pub(crate) fn workspace_search(
    app: AppHandle,
    state: Shared<'_>,
    query: String,
) -> Result<u64, String> {
    let (root, generation, handle) = with_workspace(&state, |w| {
        (
            w.root().to_path_buf(),
            w.next_generation(),
            w.generation_handle(),
        )
    })?;
    let blank = query.trim().is_empty();
    let run = move || {
        let cancelled = || handle.load(Ordering::SeqCst) != generation;
        search(&root, &query, generation, &cancelled, |event| {
            let _ = match event {
                SearchEvent::Batch(batch) => app.emit("workspace-search-batch", batch),
                SearchEvent::Done(done) => app.emit("workspace-search-done", done),
            };
        });
    };
    // Nothing to look for: done before the command returns.
    if blank {
        run();
    } else {
        std::thread::spawn(run);
    }
    Ok(generation)
}

enum SearchEvent {
    Batch(SearchBatch),
    Done(SearchDone),
}

/// Sends the hits for `query` under `root`, then that the search is done.
fn search(
    root: &Path,
    query: &str,
    generation: u64,
    cancelled: &dyn Fn() -> bool,
    mut emit: impl FnMut(SearchEvent),
) {
    let done = |count, truncated| {
        SearchEvent::Done(SearchDone {
            generation,
            count,
            truncated,
        })
    };
    if query.trim().is_empty() {
        emit(done(0, false));
        return;
    }
    let (count, truncated) = workspace::find_hits(root, query, &cancelled, |hits| {
        emit(SearchEvent::Batch(SearchBatch { generation, hits }));
    });
    // A cancelled search says nothing: a newer one owns the UI now.
    if !cancelled() {
        emit(done(count, truncated));
    }
}

/// Opens a file the tree or a search result named, relative to the folder.
#[tauri::command]
pub(crate) async fn open_workspace_file(
    app: AppHandle,
    state: Shared<'_>,
    path: String,
    folder: Option<u64>,
) -> Result<Option<Document>, String> {
    wait_for_file_io(&state);
    let (root, read) = {
        let mut session = lock_session(&state);
        let Some(workspace) = session
            .workspace
            .as_ref()
            .filter(|w| Some(w.id()) == folder)
        else {
            return Ok(None);
        };
        (
            workspace.root().to_path_buf(),
            session.begin_workspace_open(folder),
        )
    };
    let resolved =
        workspace::readable_in(&root, &path).ok_or_else(|| NOT_A_READABLE_FILE.to_string())?;
    load(&app, resolved, None, read)
}

fn names_document(root: &Path, relative: &str, document: Option<&Path>) -> bool {
    let Some(document) = document.and_then(|path| dunce::canonicalize(path).ok()) else {
        return false;
    };
    workspace::readable_in(root, relative).is_some_and(|file| file == document)
}

/// Whether the tree's `path` is the open document, however it was opened.
#[tauri::command]
pub(crate) async fn workspace_is_open_document(
    state: Shared<'_>,
    path: String,
    folder: Option<u64>,
) -> Result<bool, String> {
    let (root, document) = {
        let session = lock_session(&state);
        let Some(workspace) = session
            .workspace
            .as_ref()
            .filter(|w| Some(w.id()) == folder)
        else {
            return Ok(false);
        };
        (workspace.root().to_path_buf(), session.path.clone())
    };
    Ok(names_document(&root, &path, document.as_deref()))
}

fn place_in(root: &Path, document: &Path) -> Option<String> {
    // Not dunce: it leaves the prefix on a long path only, so the two would differ.
    let (root, document) = (root.canonicalize().ok()?, document.canonicalize().ok()?);
    workspace::relative(&root, &document)
}

/// The open document's path in the tree, or `None` when it is not in the folder.
#[tauri::command]
pub(crate) async fn workspace_place(state: Shared<'_>) -> Result<Option<String>, String> {
    let (root, document) = {
        let session = lock_session(&state);
        let root = session.workspace.as_ref().map(|w| w.root().to_path_buf());
        (root, session.path.clone())
    };
    Ok(root
        .zip(document)
        .and_then(|(root, document)| place_in(&root, &document)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recent_folder_keeps_its_id_when_the_list_changes() {
        let [a, b, c] = ["a", "b", "c"].map(PathBuf::from);
        let mut session = Session {
            recent: vec![a, b.clone()],
            ..Session::default()
        };
        let list = |session: &mut Session| -> Vec<(usize, String)> {
            let folders = recent_folders(session).into_iter();
            folders.map(|folder| (folder.id, folder.name)).collect()
        };
        assert_eq!(list(&mut session), [(0, "a".into()), (1, "b".into())]);
        session.recent = vec![c, b.clone()];
        assert_eq!(list(&mut session), [(2, "c".into()), (1, "b".into())]);
        assert_eq!(session.recent_ids[1], b);
    }

    #[test]
    fn a_launch_restores_the_last_folder_or_the_command_line_one() {
        let profile = Profile::new();
        let (a, b) = (profile.folder("a"), profile.folder("b"));
        let mut session = Session {
            recent: vec![a.clone(), b.clone()],
            ..Session::default()
        };
        restore(&mut session, false);
        assert_eq!(
            session.workspace.as_ref().map(|w| w.root().to_path_buf()),
            Some(a.clone())
        );
        // A folder from the command line wins and moves to the front.
        let mut session = Session {
            workspace: Some(workspace::Workspace::open(b.clone()).unwrap()),
            recent: vec![a.clone()],
            ..Session::default()
        };
        restore(&mut session, false);
        assert_eq!(session.recent, [b.clone(), a.clone()]);
        // A remembered folder that cannot be opened is dropped.
        let mut session = Session {
            recent: vec![profile.0.path().join("gone"), b.clone()],
            ..Session::default()
        };
        restore(&mut session, false);
        assert!(session.workspace.is_none());
        assert_eq!(session.recent, [b]);
    }

    /// A folder for the tests, and a history file beside it.
    struct Profile(tempfile::TempDir);

    impl Profile {
        fn new() -> Self {
            Profile(tempfile::tempdir().unwrap())
        }

        fn file(&self) -> PathBuf {
            self.0.path().join("config/workspaces.json")
        }

        fn folder(&self, name: &str) -> PathBuf {
            let path = self.0.path().join(name);
            std::fs::create_dir_all(&path).unwrap();
            dunce::canonicalize(&path).unwrap()
        }

        /// Starts the app, with a folder named on the command line or without.
        fn launch(&self, named: Option<&PathBuf>) -> Mutex<Session> {
            let state = Mutex::new(Session {
                workspace: named.map(|p| workspace::Workspace::open(p.clone()).unwrap()),
                ..Session::default()
            });
            start_history(&state, self.file());
            state
        }
    }

    fn open_root(state: &Mutex<Session>) -> Option<PathBuf> {
        let session = lock_session(state);
        session.workspace.as_ref().map(|w| w.root().to_path_buf())
    }

    fn recent(state: &Mutex<Session>) -> Vec<PathBuf> {
        lock_session(state).recent.clone()
    }

    #[test]
    fn a_folder_the_user_closed_stays_closed_at_the_next_launch() {
        let profile = Profile::new();
        let (a, b) = (profile.folder("a"), profile.folder("b"));
        let first = profile.launch(Some(&a));
        close_workspace(&first);
        let next = profile.launch(None);
        assert_eq!(open_root(&next), None);
        let offered = recent(&next);
        assert_eq!(offered, std::slice::from_ref(&a), "still offered to reopen");
        // A launch that opens nothing does not count as opening.
        assert_eq!(open_root(&profile.launch(None)), None);
        // Opening a folder again, here or from the command line, does.
        set_workspace(&next, a.clone()).unwrap();
        let next = profile.launch(None);
        assert_eq!(open_root(&next), Some(a.clone()));
        close_workspace(&next);
        profile.launch(Some(&b));
        assert_eq!(open_root(&profile.launch(None)), Some(b));
    }

    #[test]
    fn two_windows_keep_each_others_recent_folders() {
        let profile = Profile::new();
        let [a, b, c] = ["a", "b", "c"].map(|name| profile.folder(name));
        let (one, two) = (profile.launch(None), profile.launch(None));
        set_workspace(&one, a.clone()).unwrap();
        set_workspace(&two, b.clone()).unwrap();
        assert_eq!(recent(&profile.launch(None)), [b.clone(), a.clone()]);
        // A window started before the others opened anything takes nothing away.
        profile.launch(Some(&c));
        assert_eq!(
            recent(&profile.launch(None)),
            [c.clone(), b.clone(), a.clone()]
        );
        close_workspace(&one);
        assert_eq!(recent(&profile.launch(None)), [c, b, a.clone()]);
        // The list outlives a file that got lost.
        std::fs::remove_file(profile.file()).unwrap();
        close_workspace(&one);
        assert_eq!(recent(&profile.launch(None)), [a]);
    }

    #[test]
    fn a_folder_on_a_share_stays_in_the_list_but_is_not_opened_at_launch() {
        let profile = Profile::new();
        let local = profile.folder("a");
        let share = PathBuf::from(r"\\?\UNC\no-such-host\docs");
        workspace::save_history(&profile.file(), &[share.clone(), local.clone()], false);
        for _ in 0..2 {
            let state = profile.launch(None);
            assert_eq!(
                open_root(&state),
                None,
                "not the folder of a session before"
            );
            assert_eq!(recent(&state), [share.clone(), local.clone()]);
        }
        let state = profile.launch(Some(&local));
        assert_eq!(recent(&state), [local, share]);
    }

    /// The counts of the batches' hits, and the done events' counts.
    fn events(root: &Path, query: &str, cancelled: bool) -> (Vec<usize>, Vec<usize>) {
        let (mut batches, mut done) = (Vec::new(), Vec::new());
        search(root, query, 7, &|| cancelled, |event| match event {
            SearchEvent::Batch(batch) => batches.push(batch.hits.len()),
            SearchEvent::Done(end) => {
                assert_eq!(end.generation, 7);
                done.push(end.count);
            }
        });
        (batches, done)
    }

    #[test]
    fn a_search_says_it_is_done_unless_a_newer_one_cancelled_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "word").unwrap();
        assert_eq!(events(dir.path(), "word", false), (vec![1], vec![1]));
        // An empty query finds nothing, and the UI still has to stop waiting.
        assert_eq!(events(dir.path(), "  ", false), (vec![], vec![0]));
        assert_eq!(events(dir.path(), "word", true).1, Vec::<usize>::new());
    }

    #[test]
    fn only_the_open_documents_own_name_counts_as_open() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        std::fs::write(root.join("a.md"), "a").unwrap();
        std::fs::write(root.join("b.md"), "b").unwrap();
        let open = root.join("a.md");
        assert!(names_document(&root, "a.md", Some(&open)));
        assert!(!names_document(&root, "b.md", Some(&open)));
        assert!(!names_document(&root, "a.md", None));
    }

    #[test]
    fn the_open_document_has_a_place_in_the_tree_only_inside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap().join("notes");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub").join("a.md"), "a").unwrap();
        std::fs::write(dir.path().join("outside.md"), "b").unwrap();
        // A dialog can name the file with other steps on the way.
        let open = root.join("sub").join("..").join("sub").join("a.md");
        assert_eq!(place_in(&root, &open).as_deref(), Some("sub/a.md"));
        assert_eq!(place_in(&root, &dir.path().join("outside.md")), None);
        assert_eq!(place_in(&root, &root.join("gone.md")), None);
    }

    #[test]
    fn a_document_with_a_very_long_path_has_a_place_too() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let folder = ["d", "e", "f"].map(|name| name.repeat(100)).join("/");
        std::fs::create_dir_all(root.join(&folder)).unwrap();
        let place = format!("{folder}/a.md");
        std::fs::write(root.join(&place), "a").unwrap();
        let open = workspace::readable_in(&root, &place).unwrap();
        assert_eq!(place_in(&root, &open), Some(place));
    }
}
