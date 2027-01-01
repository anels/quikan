//! The files opened before, for the welcome page and the command palette. As
//! with the open document, only this side knows their paths: the web view gets
//! names and asks for one by an ID.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::document_commands::load;
use crate::paths;
use crate::session::{begin_open, lock_session, Document, Read, Session, Shared};
use crate::workspace::{self, NOT_A_READABLE_FILE};

#[derive(Default)]
pub(crate) struct RecentFiles {
    /// Most recent first.
    paths: Vec<PathBuf>,
    history_file: Option<PathBuf>,
    ids: HashMap<PathBuf, u64>,
    next_id: u64,
}

impl RecentFiles {
    /// Reads the remembered list and nothing else: looking at the files here
    /// would stall the launch on an offline share.
    pub(crate) fn read(history_file: PathBuf) -> Self {
        let mut files = Self {
            history_file: Some(history_file),
            ..Self::default()
        };
        files.catch_up();
        files
    }

    /// Takes over the list as another window may have written it since.
    fn catch_up(&mut self) {
        let text = self.history_file.as_ref().map(std::fs::read_to_string);
        if let Some(Ok(text)) = text {
            if let Ok(paths) = serde_json::from_str(&text) {
                self.paths = paths;
            }
        }
    }

    fn update(&mut self, change: impl FnOnce(&mut Vec<PathBuf>)) {
        // An atomic replace alone cannot protect the read and merge from a second process.
        let Ok(_lock) = self
            .history_file
            .as_deref()
            .map(crate::document::lock_target)
            .transpose()
        else {
            // Opening the document still succeeds. Never replace another writer's list unlocked.
            eprintln!("could not lock the recent files list for update");
            return;
        };
        self.catch_up();
        change(&mut self.paths);
        if let Some(file) = &self.history_file {
            workspace::save_history(file, &self.paths, false);
        }
    }

    fn note(&mut self, path: &Path) {
        self.update(|paths| {
            // Only ask the filesystem about a case collision. Two distinct spellings
            // can both exist in a case-sensitive Windows directory.
            let name = path.to_string_lossy().to_lowercase();
            paths.retain(|known| {
                if known == path || known.to_string_lossy().to_lowercase() != name {
                    return true;
                }
                matches!((dunce::canonicalize(known), dunce::canonicalize(path)),
                    (Ok(a), Ok(b)) if a != b)
            });
            workspace::remember(paths, path);
        });
    }

    /// Drops a file that failed to open, but only if it was deleted or moved:
    /// one on a share that is offline stays.
    fn forget_if_gone(&mut self, path: &Path) {
        if path.parent().is_some_and(Path::is_dir) && !path.exists() {
            self.update(|paths| paths.retain(|known| known != path));
        }
    }

    /// The one to reopen at launch. A share that is offline would stall the start.
    fn last_local(&mut self) -> Option<PathBuf> {
        self.catch_up();
        let last = self.paths.first().cloned();
        last.filter(|path| !paths::is_network_target(path))
    }

    fn listed(&mut self) -> Vec<RecentFile> {
        self.catch_up();
        self.ids.retain(|path, _| self.paths.contains(path));
        self.paths
            .iter()
            .map(|path| {
                let id = *self.ids.entry(path.clone()).or_insert_with(|| {
                    self.next_id += 1;
                    self.next_id
                });
                describe(path, id)
            })
            .collect()
    }

    fn selected(&mut self, id: u64) -> Option<PathBuf> {
        self.catch_up();
        self.paths
            .iter()
            .find(|path| self.ids.get(*path) == Some(&id))
            .cloned()
    }
}

/// Held while the list is written, so two opens cannot write over each other.
/// Never taken on the main thread or with the session locked.
fn lock(app: &AppHandle) -> MutexGuard<'_, RecentFiles> {
    app.state::<Mutex<RecentFiles>>()
        .inner()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Remembers a file that was just opened.
pub(crate) fn note(app: &AppHandle, path: &Path) {
    lock(app).note(path);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecentFile {
    id: u64,
    name: String,
    /// The name of the folder it is in, to tell two of the same name apart.
    folder: String,
}

fn describe(path: &Path, id: u64) -> RecentFile {
    let name = |path: Option<&Path>| {
        path.and_then(Path::file_name)
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    };
    RecentFile {
        id,
        name: name(Some(path)),
        folder: name(path.parent()),
    }
}

#[tauri::command]
pub(crate) async fn recent_files(app: AppHandle) -> Vec<RecentFile> {
    lock(&app).listed()
}

/// Empties the list, for every window.
#[tauri::command]
pub(crate) async fn clear_recent_files(app: AppHandle) {
    lock(&app).update(Vec::clear);
}

/// A file renamed or moved here stays in the list, under its new path.
pub(crate) fn moved(app: &AppHandle, old: &Path, new: &Path) {
    let mut files = lock(app);
    files.update(|paths| paths.retain(|known| known != old));
    files.note(new);
}

/// Marks this process as running until the returned file closes, and says
/// whether it is the only one: each holds a shared lock for its lifetime.
pub(crate) fn join_instances(lock_file: &Path) -> Option<(bool, std::fs::File)> {
    std::fs::create_dir_all(lock_file.parent()?).ok()?;
    // Held over the steps below: two launches at once would both find no other.
    let _gate = crate::document::lock_target(lock_file).ok()?;
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_file)
        .ok()?;
    let alone = lock.try_lock().is_ok();
    if alone {
        lock.unlock().ok()?;
    }
    lock.lock_shared().ok()?;
    Some((alone, lock))
}

/// Only a launch that named nothing, with no other quikan running, reopens.
pub(crate) fn may_reopen(alone: bool, target: Option<&Path>) -> bool {
    alone && target.is_none()
}

/// Loads the most recent file with `load`, once, and not after anything else
/// was opened. One that cannot be read is no error here: the welcome page stays.
fn reopen_last<T>(
    state: &Mutex<Session>,
    files: &Mutex<RecentFiles>,
    load: impl FnOnce(PathBuf, Read) -> Result<Option<T>, String>,
) -> Option<T> {
    let allowed = {
        let mut session = lock_session(state);
        std::mem::take(&mut session.may_reopen) && session.opens == 0
    };
    if !allowed {
        return None;
    }
    let lock_files = || files.lock().unwrap_or_else(PoisonError::into_inner);
    let path = lock_files().last_local()?;
    // Its own statement: the guard must not live into `load`, which locks too.
    let read = lock_session(state).begin_open();
    let opened = load(path.clone(), read);
    if opened.is_err() {
        lock_files().forget_if_gone(&path);
    }
    opened.unwrap_or_default()
}

/// Opens the most recent file at launch.
#[tauri::command]
pub(crate) async fn open_last_file(
    app: AppHandle,
    state: Shared<'_>,
) -> Result<Option<Document>, String> {
    let files = app.state::<Mutex<RecentFiles>>();
    Ok(reopen_last(&state, &files, |path, read| {
        load(&app, path, None, read)
    }))
}

/// Reopens one of them by its ID, so no path crosses the IPC.
#[tauri::command]
pub(crate) async fn open_recent_file(
    app: AppHandle,
    state: Shared<'_>,
    id: u64,
) -> Result<Option<Document>, String> {
    let read = begin_open(&state);
    let path = lock(&app)
        .selected(id)
        .ok_or_else(|| NOT_A_READABLE_FILE.to_string())?;
    let opened = load(&app, path.clone(), None, read);
    if opened.is_err() {
        lock(&app).forget_if_gone(&path);
    }
    opened
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_launch_with_no_other_running_is_alone() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("config").join("running.lock");
        let alone = || join_instances(&file).unwrap();
        let (first, running) = alone();
        let (second, later) = alone();
        assert!(first && !second);
        // The later one still runs after the first has gone.
        drop(running);
        assert!(!alone().0);
        drop(later);
        assert!(alone().0);
    }

    #[test]
    fn only_a_bare_launch_that_is_alone_may_reopen() {
        let named = Some(Path::new("missing.md"));
        assert!(may_reopen(true, None));
        assert!(!may_reopen(false, None));
        assert!(!may_reopen(true, named));
        assert!(!may_reopen(false, named));
    }

    #[test]
    fn the_last_file_is_reopened_once_and_one_that_is_gone_is_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.md");
        let mut files = RecentFiles::read(dir.path().join("recent-files.json"));
        files.note(&file);
        let files = Mutex::new(files);
        let state = Mutex::new(Session {
            may_reopen: true,
            ..Session::default()
        });
        // The real load takes the session lock itself, so it must be free by then.
        let opened = reopen_last(&state, &files, |path, _| {
            assert!(state.try_lock().is_ok());
            Ok(Some(path))
        });
        assert_eq!(opened, Some(file.clone()));
        assert_eq!(reopen_last(&state, &files, |path, _| Ok(Some(path))), None);

        // The file was never written, so a failed load drops it from the list.
        lock_session(&state).may_reopen = true;
        lock_session(&state).opens = 0;
        let failed = reopen_last::<()>(&state, &files, |_, _| Err(NOT_A_READABLE_FILE.into()));
        assert_eq!(failed, None);
        assert_eq!(files.lock().unwrap().last_local(), None);
    }

    #[test]
    fn nothing_is_reopened_over_what_was_opened_meanwhile() {
        let dir = tempfile::tempdir().unwrap();
        let mut files = RecentFiles::read(dir.path().join("recent-files.json"));
        files.note(&dir.path().join("a.md"));
        let state = Mutex::new(Session {
            may_reopen: true,
            ..Session::default()
        });
        lock_session(&state).begin_open();
        let opened = reopen_last(&state, &Mutex::new(files), |path, _| Ok(Some(path)));
        assert_eq!(opened, None);
    }

    #[test]
    fn a_launch_reopens_the_newest_file_unless_it_is_on_a_share() {
        let dir = tempfile::tempdir().unwrap();
        let mut files = RecentFiles::read(dir.path().join("recent-files.json"));
        assert_eq!(files.last_local(), None);
        let (local, share) = (
            dir.path().join("a.md"),
            PathBuf::from(r"\\127.0.0.1\no-share\a.md"),
        );
        files.note(&local);
        assert_eq!(files.last_local(), Some(local));
        files.note(&share);
        assert_eq!(files.last_local(), None);
    }

    #[test]
    fn the_list_survives_a_restart_most_recent_first() {
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("config").join("recent-files.json");
        // Never read, so a share that is offline costs nothing and is kept.
        let share = PathBuf::from(r"\\127.0.0.1\no-share\a.md");
        let (a, b) = (dir.path().join("a.md"), share);
        let mut files = RecentFiles::read(history.clone());
        assert!(files.paths.is_empty());
        for path in [&a, &b, &a] {
            files.note(path);
        }
        assert_eq!(RecentFiles::read(history.clone()).paths, [a, b]);
        std::fs::write(&history, "not json").unwrap();
        assert!(RecentFiles::read(history).paths.is_empty());
    }

    #[test]
    fn only_a_deleted_file_is_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let kept = dir.path().join("kept.md");
        std::fs::write(&kept, "x").unwrap();
        let deleted = dir.path().join("deleted.md");
        let unreachable = dir.path().join("unplugged").join("a.md");
        let mut files = RecentFiles::default();
        for path in [&kept, &deleted, &unreachable] {
            files.note(path);
        }
        for path in [&kept, &deleted, &unreachable] {
            files.forget_if_gone(path);
        }
        assert_eq!(files.paths, [unreachable, kept]);
    }

    #[test]
    fn a_file_is_shown_by_its_name_and_folder() {
        let shown = describe(&Path::new("notes").join("trip").join("list.md"), 1);
        assert_eq!((&*shown.name, &*shown.folder), ("list.md", "trip"));
        assert_eq!(describe(Path::new("list.md"), 1).folder, "");
    }

    #[test]
    fn a_selection_stays_with_its_file_after_another_window_reorders_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("recent-files.json");
        let a = dir.path().join("a.md");
        let b = dir.path().join("b.md");
        let mut files = RecentFiles::read(history.clone());
        files.note(&a);
        let id = files.listed()[0].id;
        RecentFiles::read(history).note(&b);
        assert_eq!(files.listed()[0].name, "b.md");
        assert_eq!(files.selected(id), Some(a.clone()));
        files.forget_if_gone(&a);
        assert_eq!(files.selected(id), None);
    }

    #[test]
    fn two_windows_keep_each_others_files() {
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("recent-files.json");
        let open = || RecentFiles::read(history.clone());
        let (mut one, mut two) = (open(), open());
        let [a, b, gone] = ["a.md", "b.md", "gone.md"].map(|name| dir.path().join(name));
        one.note(&a);
        one.note(&gone);
        two.note(&b);
        one.forget_if_gone(&gone);
        assert_eq!(open().paths, [b, a.clone()]);
        one.update(Vec::clear);
        assert!(two.listed().is_empty());
        two.note(&a);
        assert_eq!(open().paths, [a]);
    }

    #[test]
    fn concurrent_writers_merge_their_lists() {
        use std::sync::{Arc, Barrier};
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("recent-files.json");
        let barrier = Arc::new(Barrier::new(2));
        let writers = ["a.md", "b.md"].map(|name| {
            let mut files = RecentFiles::read(history.clone());
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                files.note(Path::new(name));
            })
        });
        for writer in writers {
            writer.join().unwrap();
        }
        let mut files = RecentFiles::read(history);
        files.paths.sort();
        assert_eq!(files.paths, [Path::new("a.md"), Path::new("b.md")]);
    }

    #[test]
    fn case_sensitive_files_remain_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("Note.md");
        let b = dir.path().join("note.md");
        std::fs::write(&a, "first").unwrap();
        std::fs::write(&b, "second").unwrap();
        let mut files = RecentFiles::default();
        files.note(&a);
        files.note(&b);
        if std::fs::read(&a).unwrap() == b"first" {
            assert_eq!(files.paths, [b, a]);
        } else {
            assert_eq!(files.paths, [b]);
        }
    }

    #[test]
    fn a_file_typed_in_another_case_is_listed_once() {
        let mut files = RecentFiles::default();
        files.note(Path::new(r"C:\notes\README.md"));
        files.note(Path::new(r"c:\Notes\readme.md"));
        assert_eq!(files.paths, [Path::new(r"c:\Notes\readme.md")]);
    }
}
