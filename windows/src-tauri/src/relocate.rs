//! Rename and Move of the open document. The web view sends a bare name; a
//! folder comes from a dialog.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::document;
use crate::session::{file_io, hold, lock_session, Session};

pub(crate) const INVALID_NAME: &str = "invalid_name";
const NAME_TAKEN: &str = "name_taken";
const MOVE_FAILED: &str = "move_failed";

/// `old` under `name`, or `None` for a name no file can have. A name without an
/// extension of its own keeps the old one, as on the Mac.
pub(crate) fn renamed(old: &Path, name: &str) -> Option<PathBuf> {
    let name = name.trim();
    let bad = |c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c);
    if name.is_empty() || name.ends_with('.') || name.contains(bad) || is_device(name) {
        return None;
    }
    let mut name = name.to_string();
    let own = Path::new(&name).extension().and_then(|ext| ext.to_str());
    if let Some(ext) = old.extension() {
        if !own.is_some_and(|own| own.starts_with(char::is_alphabetic)) {
            name = format!("{name}.{}", ext.to_string_lossy());
        }
    }
    Some(old.with_file_name(name))
}

/// A name Windows keeps for a device, whatever its extension.
fn is_device(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    let stem = stem.to_ascii_uppercase();
    let numbered = |port: &str| {
        stem.strip_prefix(port)
            .is_some_and(|n| matches!(n.as_bytes(), [b'1'..=b'9']))
    };
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || numbered("COM") || numbered("LPT")
}

/// Moves the file of the document `id` to `new`, never over another one, and
/// returns where it was. `None` when there was nothing to move.
pub(crate) fn relocate(
    state: &Mutex<Session>,
    id: u64,
    new: &Path,
) -> Result<Option<PathBuf>, String> {
    let file_io = file_io(state);
    let _io = hold(&file_io);
    let old = {
        let session = lock_session(state);
        let path = session.path.clone().filter(|_| id == session.token);
        path.ok_or_else(|| MOVE_FAILED.to_string())?
    };
    if old == new {
        return Ok(None);
    }
    // A relative link would point somewhere else from another folder.
    if old.parent() != new.parent() && std::fs::read_link(&old).is_ok_and(|to| to.is_relative()) {
        return Err(MOVE_FAILED.into());
    }
    // The lock a save takes, so that another quikan does not write to it meanwhile.
    let lock = document::lock_target(&document::write_target(&old));
    let _lock = lock.map_err(|_| MOVE_FAILED.to_string())?;
    move_file(&old, new).map_err(|error| match error.kind() {
        std::io::ErrorKind::AlreadyExists => NAME_TAKEN.to_string(),
        _ => MOVE_FAILED.to_string(),
    })?;
    // To another drive a move is a copy and a delete, and it reports success
    // when only the copy worked: that would leave two files to drift apart.
    if left_behind(&old, new) {
        drop_copy(&old, new);
        return Err(MOVE_FAILED.into());
    }
    // Asked before the session is locked: a share can stall here.
    let target = document::write_target(new);
    let mut session = lock_session(state);
    for path in session.visited.values_mut().filter(|path| **path == old) {
        *path = new.to_path_buf();
    }
    if id == session.token {
        session.path = Some(new.to_path_buf());
        session.save_target = Some(target);
        session.overwrite = None;
        session.revision += 1;
        // Pictures are found from the document's folder: load them again.
        session.media += 1;
    }
    Ok(Some(old))
}

/// Whether `old` is still there after its move, as a file of its own. A change
/// of case leaves both names meaning `new`.
fn left_behind(old: &Path, new: &Path) -> bool {
    let real = |path: &Path| std::fs::canonicalize(path).ok();
    old.symlink_metadata().is_ok() && real(old) != real(new)
}

/// Removes `new` only while it duplicates `old`. Another program may have made
/// `old` anew since the move, and then `new` is all that is left of the file.
fn drop_copy(old: &Path, new: &Path) {
    if std::fs::read(old).is_ok_and(|old| std::fs::read(new).is_ok_and(|new| new == old)) {
        let _ = std::fs::remove_file(new);
    }
}

/// A rename that fails rather than replaces. `std::fs::rename` replaces.
#[cfg(windows)]
fn move_file(old: &Path, new: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_COPY_ALLOWED, MOVEFILE_WRITE_THROUGH,
    };
    // The long form of the folder, so that a deep path is not refused.
    let wide = |path: &Path| -> Vec<u16> {
        let long = match (path.parent(), path.file_name()) {
            (Some(folder), Some(name)) => std::fs::canonicalize(folder).map(|f| f.join(name)),
            _ => Ok(path.to_path_buf()),
        };
        let long = long.unwrap_or_else(|_| path.to_path_buf());
        long.as_os_str().encode_wide().chain([0]).collect()
    };
    // SAFETY: both strings end in a NUL and outlive the call.
    let moved = unsafe {
        MoveFileExW(
            wide(old).as_ptr(),
            wide(new).as_ptr(),
            // A copy to another drive is on disk before the source is deleted.
            MOVEFILE_COPY_ALLOWED | MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_file(old: &Path, new: &Path) -> std::io::Result<()> {
    if new.exists() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(old, new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::tests::file_holding;

    #[test]
    fn a_new_name_is_one_component_and_keeps_the_extension() {
        let old = Path::new("docs").join("a.md");
        let to = |name: &str| renamed(&old, name);
        assert_eq!(to(" b "), Some(old.with_file_name("b.md")));
        assert_eq!(to("v1.2"), Some(old.with_file_name("v1.2.md")));
        assert_eq!(to("b.markdown"), Some(old.with_file_name("b.markdown")));
        for bad in [
            "", "  ", ".", "..", "b.", "a/b", r"a\b", "a:b", "a*b", "a\nb", "CON", "nul.md",
            "com1", "LPT9.txt",
        ] {
            assert_eq!(to(bad), None, "{bad:?}");
        }
    }

    fn open(path: &Path) -> Mutex<Session> {
        let mut session = Session::default();
        let read = session.begin_open();
        assert!(session.commit(path.into(), b"x".to_vec(), Default::default(), read));
        Mutex::new(session)
    }

    #[test]
    fn the_session_follows_the_file() {
        let (dir, file) = file_holding("x");
        let state = open(&file);
        let id = lock_session(&state).token;
        let to = dir.path().join("renamed.md");
        assert_eq!(relocate(&state, id, &to), Ok(Some(file.clone())));
        assert!(!file.exists() && to.exists());
        let session = lock_session(&state);
        assert_eq!(session.path, Some(to.clone()));
        assert_eq!(session.visited[&id], to);
        assert_eq!(session.save_target, Some(document::write_target(&to)));
    }

    #[test]
    fn only_device_names_are_taken() {
        let old = Path::new("a.md");
        for name in ["console", "com10", "COM0", "conx.md"] {
            assert!(renamed(old, name).is_some(), "{name}");
        }
    }

    #[test]
    fn a_move_drops_what_belonged_to_the_old_path() {
        let (dir, file) = file_holding("x");
        let state = open(&file);
        let id = lock_session(&state).token;
        let (since, media) = {
            let mut session = lock_session(&state);
            session.visited.insert(id + 1, "elsewhere.md".into());
            (session.read_start(), session.media)
        };
        assert_eq!(relocate(&state, id, &file), Ok(None));
        assert!(since == lock_session(&state).read_start());
        relocate(&state, id, &dir.path().join("b.md")).unwrap();
        let session = lock_session(&state);
        assert!(since != session.read_start());
        assert_eq!(session.media, media + 1);
        assert_eq!(session.visited[&(id + 1)], Path::new("elsewhere.md"));
    }

    #[test]
    fn a_source_left_by_a_copy_is_noticed() {
        let (dir, file) = file_holding("x");
        let copy = dir.path().join("copy.md");
        std::fs::copy(&file, &copy).unwrap();
        assert!(left_behind(&file, &copy));
        std::fs::remove_file(&file).unwrap();
        assert!(!left_behind(&file, &copy));
        let upper = copy.with_file_name("COPY.md");
        assert!(!cfg!(windows) || !left_behind(&copy, &upper));
    }

    #[test]
    fn only_a_true_copy_is_removed_again() {
        let (dir, file) = file_holding("moved");
        let new = dir.path().join("new.md");
        std::fs::write(&new, "moved").unwrap();
        drop_copy(&file, &new);
        assert!(!new.exists());
        std::fs::write(&new, "moved").unwrap();
        std::fs::write(&file, "made anew").unwrap();
        drop_copy(&file, &new);
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "moved");
    }

    #[test]
    fn another_file_is_never_replaced() {
        let (dir, file) = file_holding("x");
        let other = dir.path().join("other.md");
        std::fs::write(&other, "kept").unwrap();
        let state = open(&file);
        let id = lock_session(&state).token;
        assert_eq!(relocate(&state, id, &other), Err(NAME_TAKEN.into()));
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "kept");
        assert_eq!(lock_session(&state).path, Some(file.clone()));
        // The same file under another case is a rename, not a replacement.
        let upper = file.with_file_name(file.file_name().unwrap().to_ascii_uppercase());
        assert_eq!(relocate(&state, id, &upper), Ok(Some(file)));
        assert_eq!(relocate(&state, id + 1, &other), Err(MOVE_FAILED.into()));
    }
}
