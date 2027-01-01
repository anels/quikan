//! The text each file had when the reader last read it, so that the preview can
//! mark what changed since. Kept in the app's own data folder, one file each.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use std::{fs, io};

use tauri::{AppHandle, Manager};

use crate::document::Error;
use crate::paths;
use crate::session::{lock_session, Shared};

const MAX_FILES: usize = 200;
/// The limit that folder search has.
const MAX_BYTES: usize = 2 * 1024 * 1024;

struct Store(PathBuf);

impl Store {
    fn open(app: &AppHandle) -> Result<Self, String> {
        let data = app
            .path()
            .app_local_data_dir()
            .map_err(|error| error.to_string())?;
        Ok(Self(data.join("last-read")))
    }

    fn file(&self, document: &Path) -> PathBuf {
        self.0.join(paths::stable_name(document) + ".txt")
    }

    /// `None` when there is none, or it is damaged. Any other failure is an
    /// error: taken for a first read, it would replace a text that is there.
    fn read(&self, document: &Path) -> io::Result<Option<String>> {
        match fs::read_to_string(self.file(document)) {
            Ok(text) => Ok(Some(text)),
            Err(error) => match error.kind() {
                io::ErrorKind::NotFound | io::ErrorKind::InvalidData => Ok(None),
                _ => Err(error),
            },
        }
    }

    /// Written through a temp file, so a crash cannot leave half a text.
    fn write(&self, document: &Path, text: &str) -> io::Result<()> {
        let file = self.file(document);
        if text.len() > MAX_BYTES {
            // What it held is not the text last read any more.
            return gone(fs::remove_file(file));
        }
        fs::create_dir_all(&self.0)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.0)?;
        temp.write_all(text.as_bytes())?;
        temp.persist(file)?;
        self.drop_oldest()
    }

    fn drop_oldest(&self) -> io::Result<()> {
        let mut files: Vec<(SystemTime, PathBuf)> = fs::read_dir(&self.0)?
            .flatten()
            .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
            .collect();
        files.sort();
        let extra = files.len().saturating_sub(MAX_FILES);
        for (_, file) in &files[..extra] {
            gone(fs::remove_file(file))?;
        }
        Ok(())
    }

    /// Keeps what was read under the file's new path.
    fn rename(&self, old: &Path, new: &Path) -> io::Result<()> {
        let (from, to) = (self.file(old), self.file(new));
        // A change of case only: one record for both.
        if from == to {
            return Ok(());
        }
        // An earlier file of the new name leaves a record that is not this one's.
        gone(fs::remove_file(&to))?;
        gone(fs::rename(from, to))
    }

    /// The folder holds nothing else.
    fn forget(&self) -> io::Result<()> {
        gone(fs::remove_dir_all(&self.0))
    }
}

/// Deleting what is not there is no failure.
fn gone(deleted: io::Result<()>) -> io::Result<()> {
    deleted.or_else(|error| match error.kind() {
        io::ErrorKind::NotFound => Ok(()),
        _ => Err(error),
    })
}

/// The file behind an id. One that is no longer open still has its path, so
/// that what was read just before leaving it is kept.
fn path_of(state: &Shared<'_>, id: u64) -> Option<PathBuf> {
    lock_session(state).visited.get(&id).cloned()
}

/// A failure only loses what Show Changes would have compared with.
pub(crate) fn moved(app: &AppHandle, old: &Path, new: &Path) {
    if let Ok(store) = Store::open(app) {
        let _ = store.rename(old, new);
    }
}

#[tauri::command]
pub(crate) async fn last_read(
    app: AppHandle,
    state: Shared<'_>,
    id: u64,
) -> Result<Option<String>, String> {
    let store = Store::open(&app)?;
    match path_of(&state, id) {
        Some(path) => Ok(store.read(&path).map_err(Error::from)?),
        None => Ok(None),
    }
}

#[tauri::command]
pub(crate) async fn mark_read(
    app: AppHandle,
    state: Shared<'_>,
    id: u64,
    text: String,
) -> Result<(), String> {
    let store = Store::open(&app)?;
    match path_of(&state, id) {
        Some(path) => Ok(store.write(&path, &text).map_err(Error::from)?),
        None => Ok(()),
    }
}

#[tauri::command]
pub(crate) async fn forget_last_read(app: AppHandle) -> Result<(), String> {
    Ok(Store::open(&app)?.forget().map_err(Error::from)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn a_record_follows_its_file_and_replaces_a_stale_one() {
        let (_dir, store) = store();
        let (a, b) = (Path::new("a.md"), Path::new("b.md"));
        store.write(a, "read").unwrap();
        store.write(b, "stale").unwrap();
        store.rename(a, b).unwrap();
        assert_eq!(store.read(a).unwrap(), None);
        assert_eq!(store.read(b).unwrap().as_deref(), Some("read"));
        store.rename(b, Path::new("B.md")).unwrap();
        assert_eq!(store.read(b).unwrap().as_deref(), Some("read"));
        // Nothing read of the file moved here: the record of the name goes.
        store.rename(a, b).unwrap();
        assert_eq!(store.read(b).unwrap(), None);
    }

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store(dir.path().join("last-read"));
        (dir, store)
    }

    #[test]
    fn a_text_is_kept_by_file_whatever_the_case_of_its_path() {
        let (_dir, store) = store();
        let (a, b) = (Path::new(r"C:\notes\a.md"), Path::new(r"C:\notes\b.md"));
        let read = |path: &Path| store.read(path).unwrap();
        assert_eq!(read(a), None);
        store.write(a, "one").unwrap();
        store.write(a, "二\r\n").unwrap();
        assert_eq!(read(Path::new(r"c:\Notes\A.md")).as_deref(), Some("二\r\n"));
        assert_eq!(read(b), None);
        // Damaged, it is written again; one that cannot be read is not.
        fs::write(store.file(a), [0xff]).unwrap();
        assert_eq!(read(a), None);
        fs::create_dir(store.file(b)).unwrap();
        assert!(store.read(b).is_err());
        // A name written by this version is found by the next.
        assert!(store.file(a).ends_with("73d42a12ac3047bd.txt"));
    }

    #[test]
    fn the_file_read_longest_ago_makes_room() {
        let (_dir, store) = store();
        let name = |i: usize| PathBuf::from(format!("{i}.md"));
        let now = SystemTime::now();
        for i in 0..MAX_FILES {
            store.write(&name(i), "x").unwrap();
            // File 7 is the oldest, not the first one written.
            let age = if i == 7 { 900 } else { 500 - i as u64 };
            let file = fs::File::options()
                .write(true)
                .open(store.file(&name(i)))
                .unwrap();
            file.set_modified(now - Duration::from_secs(age)).unwrap();
        }
        store.write(&name(MAX_FILES), "x").unwrap();
        assert_eq!(fs::read_dir(&store.0).unwrap().count(), MAX_FILES);
        let kept = |i| store.read(&name(i)).unwrap().is_some();
        assert!(!kept(7) && kept(0) && kept(MAX_FILES));
    }

    #[test]
    fn a_file_that_grew_too_large_is_not_kept() {
        let (_dir, store) = store();
        let path = Path::new("big.md");
        store.write(path, "small").unwrap();
        store.write(path, &"x".repeat(MAX_BYTES + 1)).unwrap();
        assert_eq!(store.read(path).unwrap(), None);
    }

    #[test]
    fn forgetting_leaves_the_rest_of_the_data_folder() {
        let (dir, store) = store();
        store.forget().unwrap();
        fs::write(dir.path().join("other"), "x").unwrap();
        store.write(Path::new("a.md"), "one").unwrap();
        store.forget().unwrap();
        assert!(!store.0.exists() && dir.path().join("other").exists());
    }
}
