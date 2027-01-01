//! Tells the shell when the open document may have changed on disk.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant, SystemTime};

use notify::{RecursiveMode, Watcher};

use crate::paths;

/// How often a file on a share is looked at.
const POLL_EVERY: Duration = Duration::from_secs(1);
/// How often one with events is looked at: they stop without a word when its
/// folder is deleted, and do not come back with it.
const CHECK_EVERY: Duration = Duration::from_secs(5);
/// Events this close together count as one change.
const SETTLE: Duration = Duration::from_millis(150);
/// A file written without such a pause is reported this often.
const SETTLE_LIMIT: Duration = Duration::from_secs(1);

/// Watching lasts as long as this is held.
pub struct Watch {
    _events: Option<notify::RecommendedWatcher>,
    /// Keeps the thread alive while a share is polled without any events.
    _alive: mpsc::Sender<()>,
}

/// Modification time and size: enough to tell that a file is worth reading.
fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// Watches the document's folder, so a save that renames a temp file into
/// place is seen too, and calls `changed` when something happened to `path`.
/// It returns false when it could not read the file, and is then called again.
/// The file is also looked at now and then, and more often on a share
/// (`\\wsl.localhost` sends no events at all) or in a folder that cannot be watched.
pub fn watch(path: &Path, changed: impl Fn() -> bool + Send + 'static) -> Watch {
    let (sender, receiver) = mpsc::channel::<()>();
    // A symlinked document changes in its target's folder, and events carry
    // long names even when the document was opened by its short 8.3 one.
    let resolved = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let watched = [path, resolved.as_path()];
    let names: Vec<_> = watched
        .iter()
        .filter_map(|p| p.file_name())
        .map(|n| n.to_os_string())
        .collect();
    let events = sender.clone();
    let mut watched_all = true;
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        // Windows file names ignore case, and a launch path may not match the disk's.
        let ours = |p: &PathBuf| {
            p.file_name()
                .is_some_and(|name| names.iter().any(|ours| name.eq_ignore_ascii_case(ours)))
        };
        if !event.kind.is_access() && event.paths.iter().any(ours) {
            let _ = events.send(());
        }
    })
    .ok()
    .map(|mut watcher| {
        // The link's own folder too, so that pointing it elsewhere is seen.
        let mut folders: Vec<&Path> = watched.iter().filter_map(|p| p.parent()).collect();
        folders.dedup();
        for folder in folders {
            watched_all &= watcher.watch(folder, RecursiveMode::NonRecursive).is_ok();
        }
        watcher
    });

    let poll = watcher.is_none() || !watched_all || paths::is_network_target(&resolved);
    let every = if poll { POLL_EVERY } else { CHECK_EVERY };
    let path = path.to_path_buf();
    // Taken before the caller reads the file, so no write falls in between.
    let mut seen = stamp(&path);
    let mut unread = false;
    std::thread::spawn(move || loop {
        let event = match receiver.recv_timeout(if unread { POLL_EVERY } else { every }) {
            Ok(()) => {
                let limit = Instant::now() + SETTLE_LIMIT;
                while receiver.recv_timeout(SETTLE).is_ok() && Instant::now() < limit {}
                true
            }
            Err(RecvTimeoutError::Timeout) => false,
            // The `Watch` was dropped, and with it both senders.
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let now = stamp(&path);
        if event || unread || now != seen {
            // Another program may hold the file for a moment, with no event when it
            // lets go. One that is gone gets a new stamp when it comes back.
            unread = !changed() && now.is_some();
            seen = now;
        }
    });
    Watch {
        _events: watcher,
        _alive: sender,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::tests::file_holding;
    use std::fs;

    /// Less than `CHECK_EVERY`, whose look would hide that no event came.
    const EVENT: Duration = Duration::from_secs(3);

    /// Watches `path` and sends a message for each look, which answers `read`.
    fn watching(path: &Path, read: bool) -> (Watch, mpsc::Receiver<()>) {
        let (sender, receiver) = mpsc::channel();
        let watch = watch(path, move || {
            let _ = sender.send(());
            read
        });
        std::thread::sleep(Duration::from_millis(300));
        (watch, receiver)
    }

    fn sees_a_change(watched: &Path, written: &Path) -> bool {
        let (_watch, receiver) = watching(watched, true);
        fs::write(written, "changed outside").unwrap();
        receiver.recv_timeout(EVENT).is_ok()
    }

    #[test]
    fn a_plain_file_is_watched() {
        let (_dir, path) = file_holding("x");
        assert!(sees_a_change(&path, &path));
    }

    #[test]
    fn a_folder_deleted_and_made_again_is_still_watched() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("docs");
        let path = folder.join("a.md");
        fs::create_dir(&folder).unwrap();
        fs::write(&path, "x").unwrap();
        let (_watch, receiver) = watching(&path, true);
        fs::remove_dir_all(&folder).unwrap();
        fs::create_dir(&folder).unwrap();
        fs::write(&path, "back").unwrap();
        // Let every event of the above arrive, and a look at the file.
        std::thread::sleep(CHECK_EVERY + Duration::from_secs(1));
        while receiver.try_recv().is_ok() {}
        fs::write(&path, "changed outside").unwrap();
        assert!(receiver
            .recv_timeout(CHECK_EVERY + Duration::from_secs(5))
            .is_ok());
    }

    #[test]
    fn a_file_written_without_a_pause_is_reported_meanwhile() {
        let (_dir, path) = file_holding("x");
        let (_watch, receiver) = watching(&path, true);
        let writing = std::thread::spawn(move || {
            use std::io::Write;
            for _ in 0..100 {
                let file = fs::OpenOptions::new().append(true).open(&path);
                file.unwrap().write_all(b"line\n").unwrap();
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        let reported = receiver.recv_timeout(Duration::from_secs(3)).is_ok();
        assert!(!writing.is_finished(), "the writer stopped too early");
        assert!(reported);
        writing.join().unwrap();
    }

    /// How often a change is looked at within three seconds when no look can read the file.
    fn looks_at(change: impl FnOnce(&Path)) -> usize {
        let (_dir, path) = file_holding("x");
        let (_watch, receiver) = watching(&path, false);
        change(&path);
        std::thread::sleep(Duration::from_secs(3));
        receiver.try_iter().count()
    }

    #[test]
    fn a_change_that_could_not_be_read_is_looked_at_again() {
        let looks = looks_at(|path| fs::write(path, "changed outside").unwrap());
        assert!(looks > 1, "{looks}");
    }

    #[test]
    fn a_deleted_file_is_not_looked_at_again_until_it_is_back() {
        // macOS can deliver one removal in two batches. Polling would make three.
        let looks = looks_at(|path| fs::remove_file(path).unwrap());
        assert!((1..=2).contains(&looks), "{looks}");
    }

    #[test]
    fn a_folder_that_cannot_be_watched_is_polled() {
        let dir = tempfile::tempdir().unwrap();
        // Watching a folder that is not there fails, as a denied listing does.
        let folder = dir.path().join("later");
        let path = folder.join("a.md");
        let (_watch, receiver) = watching(&path, true);
        fs::create_dir(&folder).unwrap();
        fs::write(&path, "changed outside").unwrap();
        assert!(receiver.recv_timeout(EVENT).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn a_symlinked_document_is_watched_at_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let (real, here) = (dir.path().join("real"), dir.path().join("here"));
        fs::create_dir_all(&real).unwrap();
        fs::create_dir_all(&here).unwrap();
        let (target, link) = (real.join("t.md"), here.join("l.md"));
        fs::write(&target, "x").unwrap();
        // Needs Developer Mode or an elevated shell.
        std::os::windows::fs::symlink_file(&target, &link).unwrap();
        assert!(sees_a_change(&link, &target));
    }

    #[cfg(windows)]
    #[test]
    fn a_document_opened_by_its_short_name_is_watched() {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("My Long Document Name.md");
        fs::write(&path, "x").unwrap();
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut buffer = [0u16; 1024];
        // SAFETY: `wide` is NUL-terminated and the buffer's length is passed.
        let length =
            unsafe { GetShortPathNameW(wide.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) };
        let short = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length as usize]));
        if short.file_name() == path.file_name() {
            assert!(std::env::var_os("CI").is_none(), "no 8.3 names on CI");
            eprintln!("skipped: this volume makes no 8.3 names");
            return;
        }
        assert!(sees_a_change(&short, &path));
    }

    /// The share sends no change events. Needs WSL: `cargo test -- --ignored`.
    #[cfg(windows)]
    #[test]
    #[ignore = "needs WSL"]
    fn a_document_on_a_wsl_share_is_watched() {
        let dir = tempfile::tempdir_in(r"\\wsl.localhost\Ubuntu\tmp").unwrap();
        let path = dir.path().join("a.md");
        fs::write(&path, "x").unwrap();
        assert!(sees_a_change(&path, &path));
    }
}
