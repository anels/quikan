//! More windows: each is quikan started once more, with no contact between them.

use std::ffi::{OsStr, OsString};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager};

use crate::document::{self, Format};
use crate::session::{lock_session, Session, Shared};
use crate::workspace;

const FAILED: &str = "new_window_failed";

/// Marks a command line that opens a copy kept by `hold_copy`.
pub(crate) const COPY_FLAG: &str = "--duplicate";

/// A drop of a whole folder's files must not start a window for each.
/// shortcut: the ones past it are left out without a word, say so if people hit it.
const MOST_AT_ONCE: usize = 10;

/// How long a copy waits for its window.
const KEPT: Duration = Duration::from_secs(24 * 60 * 60);

/// Starts quikan again. `args` are a path Rust resolved, or `COPY_FLAG` and a key.
pub(crate) fn start(args: &[&OsStr]) -> Result<(), String> {
    std::env::current_exe()
        .and_then(|exe| std::process::Command::new(exe).args(args).spawn())
        .map(drop)
        .map_err(|_| FAILED.to_string())
}

/// The files that get windows of their own: all but `taken`, the one this window shows.
pub(crate) fn others<'a>(
    paths: &'a [PathBuf],
    taken: Option<&'a PathBuf>,
) -> impl Iterator<Item = &'a PathBuf> {
    paths
        .iter()
        .filter(move |path| Some(*path) != taken && path.is_file() && workspace::is_readable(path))
        .take(MOST_AT_ONCE)
}

/// The key of the copy a command line asks for, or the paths it names.
pub(crate) fn arguments(mut args: Vec<OsString>) -> (Option<OsString>, Vec<OsString>) {
    match args.first() {
        Some(flag) if flag == COPY_FLAG => (args.drain(..).nth(1), Vec::new()),
        _ => (None, args),
    }
}

/// Opens a file of the folder tree or a search result in a window of its own.
#[tauri::command]
pub(crate) async fn open_workspace_window(
    state: Shared<'_>,
    path: String,
    folder: Option<u64>,
) -> Result<(), String> {
    let root = lock_session(&state)
        .workspace
        .as_ref()
        .filter(|w| Some(w.id()) == folder)
        .map(|w| w.root().to_path_buf());
    let Some(root) = root else {
        return Ok(());
    };
    let file = workspace::readable_in(&root, &path)
        .ok_or_else(|| workspace::NOT_A_READABLE_FILE.to_string())?;
    start(&[file.as_os_str()])
}

/// Opens an unsaved copy of the document `id`, holding `text`, in a new window.
/// `name` is what saving it suggests.
#[tauri::command]
pub(crate) async fn duplicate_window(
    app: AppHandle,
    id: u64,
    text: String,
    name: String,
) -> Result<(), String> {
    let (format, old) = {
        let state = app.state::<Mutex<Session>>();
        let session = lock_session(&state);
        if session.token != id {
            return Ok(());
        }
        (session.format, session.disk.clone())
    };
    let bytes = document::encode_over(&text, format, &old);
    let dir = copies(&app).ok_or_else(|| FAILED.to_string())?;
    let key = hold_copy(&dir, &name, &bytes).map_err(|_| FAILED.to_string())?;
    start(&[OsStr::new(COPY_FLAG), &key]).inspect_err(|_| {
        let _ = std::fs::remove_dir_all(dir.join(&key));
    })
}

/// Where a copy waits for its window.
pub(crate) fn copies(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("duplicates"))
}

/// One folder for each copy, so that the file can have the name to suggest.
fn hold_copy(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<OsString> {
    if !is_one_name(name.as_ref()) {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    std::fs::create_dir_all(dir)?;
    prune(dir, SystemTime::now());
    let own = tempfile::Builder::new().tempdir_in(dir)?;
    std::fs::write(own.path().join(name), bytes)?;
    Ok(own.keep().file_name().unwrap_or_default().to_os_string())
}

/// Removes the copies whose window never came for them.
fn prune(dir: &Path, now: SystemTime) {
    let old = |entry: &std::fs::DirEntry| {
        let made = entry.metadata().and_then(|data| data.modified()).ok();
        made.and_then(|made| now.duration_since(made).ok())
            .is_some_and(|age| age > KEPT)
    };
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if old(&entry) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

fn is_one_name(name: &OsStr) -> bool {
    let mut parts = Path::new(name).components();
    matches!(parts.next(), Some(Component::Normal(part)) if part == name) && parts.next().is_none()
}

/// Makes `session` hold the copy read from `bytes`: untitled, and saved as the original would be.
pub(crate) fn adopt(session: &mut Session, bytes: Vec<u8>, format: Format) {
    session.clear_document();
    // Text without a line ending does not say which one it takes.
    if bytes.contains(&b'\n') || bytes.contains(&b'\r') {
        session.format = format;
    } else {
        session.format.bom = format.bom;
    }
    // Saving keeps each line's own ending, as for a file.
    session.disk = bytes;
}

/// The name, text and bytes of the copy `key` in `dir`, which is removed. A key comes
/// from a command line: it reaches nothing outside `dir`.
pub(crate) fn take_copy(dir: &Path, key: &OsStr) -> Option<(String, String, Format, Vec<u8>)> {
    if !is_one_name(key) {
        return None;
    }
    let own = dir.join(key);
    let file = std::fs::read_dir(&own).ok()?.next()?.ok()?;
    let name = file.file_name().into_string().ok()?;
    let bytes = std::fs::read(file.path()).ok()?;
    let (text, format) = document::decode(&bytes).ok()?;
    let _ = std::fs::remove_dir_all(own);
    Some((name, text, format, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_is_taken_once_with_its_name_and_format() {
        let dir = tempfile::tempdir().unwrap();
        let key = hold_copy(dir.path(), "a copy.md", b"\xef\xbb\xbfone\r\ntwo").unwrap();
        let (name, text, format, _) = take_copy(dir.path(), &key).unwrap();
        assert_eq!((name.as_str(), text.as_str()), ("a copy.md", "one\ntwo"));
        assert!(format.bom && format.crlf);
        assert!(take_copy(dir.path(), &key).is_none());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn neither_a_key_nor_a_name_leaves_the_folder() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("duplicates");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(root.path().join("mine.md"), "kept").unwrap();
        for key in ["", ".", "..", "a/b", r"..\duplicates"] {
            assert!(take_copy(&dir, key.as_ref()).is_none(), "{key}");
        }
        for name in ["", "..", "../out.md", "a/b.md"] {
            assert!(hold_copy(&dir, name, b"x").is_err(), "{name}");
        }
        assert_eq!(
            std::fs::read_to_string(root.path().join("mine.md")).unwrap(),
            "kept"
        );
    }

    #[test]
    fn the_copy_flag_takes_its_key_and_nothing_else() {
        let args = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(
            arguments(args(&[COPY_FLAG, "k", "a.md"])),
            (Some("k".into()), vec![])
        );
        assert_eq!(arguments(args(&[COPY_FLAG])), (None, vec![]));
        assert_eq!(
            arguments(args(&["a.md", COPY_FLAG])),
            (None, args(&["a.md", COPY_FLAG]))
        );
    }

    #[test]
    fn a_copy_saves_with_the_endings_of_its_original() {
        let dir = tempfile::tempdir().unwrap();
        let adopted = |bytes: &[u8]| {
            let key = hold_copy(dir.path(), "a.md", bytes).unwrap();
            let (_, text, format, bytes) = take_copy(dir.path(), &key).unwrap();
            let mut session = Session::default();
            adopt(&mut session, bytes, format);
            assert!(session.path.is_none());
            document::encode_over(&text, session.format, &session.disk)
        };
        assert_eq!(adopted(b"a\r\nb\nc\r\n"), b"a\r\nb\nc\r\n");
        let mut untitled = Session::default();
        untitled.clear_document();
        let key = hold_copy(dir.path(), "a.md", b"one").unwrap();
        let (_, _, format, bytes) = take_copy(dir.path(), &key).unwrap();
        let mut session = Session::default();
        adopt(&mut session, bytes, format);
        assert_eq!(session.format.crlf, untitled.format.crlf);
    }

    #[test]
    fn copies_nobody_came_for_are_dropped_after_a_day() {
        let dir = tempfile::tempdir().unwrap();
        let key = hold_copy(dir.path(), "a.md", b"x").unwrap();
        prune(dir.path(), SystemTime::now());
        assert!(dir.path().join(&key).exists());
        prune(dir.path(), SystemTime::now() + KEPT + KEPT);
        assert!(!dir.path().join(&key).exists());
    }

    #[test]
    fn only_the_further_readable_files_get_windows() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: String| {
            let path = dir.path().join(name);
            std::fs::write(&path, "x").unwrap();
            path
        };
        let mut paths = vec![dir.path().to_path_buf(), file("first.md".into())];
        paths.push(file("picture.png".into()));
        paths.extend((0..12).map(|n| file(format!("{n}.txt"))));
        let taken: Vec<_> = others(&paths, Some(&paths[1])).collect();
        assert_eq!(taken.len(), MOST_AT_ONCE);
        assert_eq!(taken[0], &paths[3]);
        // A folder took the window's place: no file did.
        assert_eq!(others(&paths, Some(&paths[0])).next(), Some(&paths[1]));
    }
}
