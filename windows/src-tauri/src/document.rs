//! Reading and writing the open document without changing what the user did
//! not edit: the BOM and line-ending style survive a save, and a file changed
//! on disk since it was read is never overwritten silently.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::paths;

const MAX_DOCUMENT_BYTES: u64 = 64_000_000;
const BOM: &[u8] = b"\xEF\xBB\xBF";

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Format {
    pub bom: bool,
    pub crlf: bool,
    /// Old Mac style: lines end with a lone `\r`.
    pub cr: bool,
}

#[derive(Debug)]
pub enum Error {
    TooLarge,
    NotUtf8,
    ReadOnly,
    Conflict,
    ConfirmOverwrite(u64),
    CannotCoordinate,
    /// A save writes a new file and swaps it in, so a crash never leaves half a document.
    FolderDeniesNewFiles,
    Io(std::io::Error),
}

impl Error {
    /// The key the UI translates.
    fn code(&self) -> String {
        match self {
            Error::TooLarge => "too_large".into(),
            Error::NotUtf8 => "not_utf8".into(),
            Error::ReadOnly => "read_only".into(),
            Error::Conflict => "conflict".into(),
            Error::ConfirmOverwrite(id) => format!("conflict:{id}"),
            Error::CannotCoordinate => "cannot_coordinate".into(),
            Error::FolderDeniesNewFiles => "folder_denies_new_files".into(),
            Error::Io(e) => e.to_string(),
        }
    }
}

/// Lets a command return the code with `?`.
impl From<Error> for String {
    fn from(e: Error) -> Self {
        e.code()
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e)
    }
}

pub fn read_bytes(path: &Path) -> Result<Vec<u8>, Error> {
    if fs::metadata(path)?.len() > MAX_DOCUMENT_BYTES {
        return Err(Error::TooLarge);
    }
    Ok(fs::read(path)?)
}

/// The text with `\n` line endings, and how to write it back.
pub fn decode(bytes: &[u8]) -> Result<(String, Format), Error> {
    let bom = bytes.starts_with(BOM);
    let body = if bom { &bytes[BOM.len()..] } else { bytes };
    let text = std::str::from_utf8(body).map_err(|_| Error::NotUtf8)?;
    let crlf_count = text.matches("\r\n").count();
    let lf_count = text.matches('\n').count() - crlf_count;
    let cr_count = text.matches('\r').count() - crlf_count;
    let crlf = crlf_count > 0 && crlf_count >= lf_count && crlf_count >= cr_count;
    let cr = cr_count > lf_count && cr_count > crlf_count;
    // The editor treats a lone "\r" as a line break, so the text must too.
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    Ok((text, Format { bom, crlf, cr }))
}

fn encode(text: &str, format: Format) -> Vec<u8> {
    let body = text.replace("\r\n", "\n");
    let body = if format.crlf {
        body.replace('\n', "\r\n")
    } else if format.cr {
        body.replace('\n', "\r")
    } else {
        body
    };
    let mut out = if format.bom { BOM.to_vec() } else { Vec::new() };
    out.extend_from_slice(body.as_bytes());
    out
}

/// Edits this many lines apart are still told from untouched lines.
const MAX_LINE_EDITS: isize = 2000;

/// `encode` for text that replaces `old`: where `old` mixes line endings, each
/// line that survives the edit keeps its own.
pub fn encode_over(text: &str, format: Format, old: &[u8]) -> Vec<u8> {
    let body = old.strip_prefix(BOM).unwrap_or(old);
    let Ok(body) = std::str::from_utf8(body) else {
        return encode(text, format);
    };
    let before = split_lines(body);
    let mut endings = before
        .iter()
        .map(|line| line.1)
        .filter(|end| !end.is_empty());
    let first = endings.next();
    if endings.all(|end| Some(end) == first) {
        // `format` is from the last read; a save since may have left another style.
        let format = first.map_or(format, |end| Format {
            crlf: end == "\r\n",
            cr: end == "\r",
            ..format
        });
        return encode(text, format);
    }
    let usual = if format.crlf {
        "\r\n"
    } else if format.cr {
        "\r"
    } else {
        "\n"
    };
    let after = split_lines(text);
    let kept = common_lines(
        &before.iter().map(|line| line.0).collect::<Vec<_>>(),
        &after.iter().map(|line| line.0).collect::<Vec<_>>(),
    );
    let mut out = if format.bom { BOM.to_vec() } else { Vec::new() };
    // The first old and new lines not yet dealt with.
    let (mut i, mut j) = (0, 0);
    for (next_i, next_j) in kept.into_iter().chain([(before.len(), after.len())]) {
        // Between two kept lines, changed lines take the replaced lines' endings in turn.
        let changed = (j..next_j).map(|new| (new, (i + new - j < next_i).then(|| i + new - j)));
        let same = (next_j < after.len()).then_some((next_j, Some(next_i)));
        for (new, source) in changed.chain(same) {
            let (content, ending) = after[new];
            out.extend_from_slice(content.as_bytes());
            if !ending.is_empty() {
                let own = source
                    .map(|old| before[old].1)
                    .filter(|end| !end.is_empty());
                let mut ending = own.unwrap_or(usual);
                // A blank line's "\n" after a kept "\r" would read back as one CRLF.
                if ending == "\n" && content.is_empty() && out.ends_with(b"\r") {
                    ending = "\r";
                }
                out.extend_from_slice(ending.as_bytes());
            }
        }
        (i, j) = (next_i + 1, next_j + 1);
    }
    out
}

/// Each line and its ending: "\r\n", "\n", "\r", or "" for an unfinished last line.
pub(crate) fn split_lines(mut text: &str) -> Vec<(&str, &str)> {
    let mut lines = Vec::new();
    while !text.is_empty() {
        let at = text.find(['\r', '\n']).unwrap_or(text.len());
        let (content, rest) = text.split_at(at);
        let length = if rest.starts_with("\r\n") {
            2
        } else {
            rest.len().min(1)
        };
        let (ending, rest) = rest.split_at(length);
        lines.push((content, ending));
        text = rest;
    }
    lines
}

/// The `(old, new)` positions of the lines an edit left alone, in order: the
/// common start and end, and between them Myers' shortest edit script.
fn common_lines(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let start = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let end = a[start..]
        .iter()
        .rev()
        .zip(b[start..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (x_lines, y_lines) = (&a[start..a.len() - end], &b[start..b.len() - end]);
    let (n, m) = (x_lines.len() as isize, y_lines.len() as isize);
    let max = (n + m).min(MAX_LINE_EDITS);
    // `furthest[k]` is how far into `a` the best path on diagonal x - y = k got.
    let mut furthest = vec![0isize; 2 * max as usize + 3];
    let index = |k: isize| (k + max + 1) as usize;
    // Whether the path to diagonal `k` comes by inserting a line of `b`.
    let inserts =
        |v: &dyn Fn(isize) -> isize, k: isize, d: isize| k == -d || (k != d && v(k - 1) < v(k + 1));
    let mut trace: Vec<Vec<isize>> = Vec::new();
    let mut found = false;
    'search: for d in 0..=max {
        // Diagonals -d..=d as they stood before this round.
        trace.push(furthest[index(-d)..=index(d)].to_vec());
        for k in (-d..=d).step_by(2) {
            let v = |k| furthest[index(k)];
            let mut x = if inserts(&v, k, d) {
                v(k + 1)
            } else {
                v(k - 1) + 1
            };
            while x < n && x - k < m && x_lines[x as usize] == y_lines[(x - k) as usize] {
                x += 1;
            }
            furthest[index(k)] = x;
            if x >= n && x - k >= m {
                found = true;
                break 'search;
            }
        }
    }
    let mut middle = Vec::new();
    if found {
        let (mut x, mut y) = (n, m);
        for (d, round) in trace.iter().enumerate().rev() {
            let d = d as isize;
            let v = |k: isize| round[(k + d) as usize];
            let k = x - y;
            let (from_x, from_y) = if d == 0 {
                (0, 0)
            } else {
                let from_k = if inserts(&v, k, d) { k + 1 } else { k - 1 };
                (v(from_k), v(from_k) - from_k)
            };
            while x > from_x && y > from_y && x_lines[x as usize - 1] == y_lines[y as usize - 1] {
                x -= 1;
                y -= 1;
                middle.push((start + x as usize, start + y as usize));
            }
            (x, y) = (from_x, from_y);
        }
    }
    let head = (0..start).map(|i| (i, i));
    let tail = (0..end).map(|i| (a.len() - end + i, b.len() - end + i));
    head.chain(middle.into_iter().rev()).chain(tail).collect()
}

/// Resolves a document target, including the parent of a file not yet created.
pub(crate) fn write_target(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| {
        match (
            path.parent().and_then(|p| fs::canonicalize(p).ok()),
            path.file_name(),
        ) {
            (Some(folder), Some(name)) => folder.join(name),
            _ => path.to_path_buf(),
        }
    })
}

/// Whether `target` is still the file that was resolved to `known`. A rename that changes
/// only the case, of the file or of a folder above it, gives the same file a new spelling.
pub(crate) fn same_target(known: &Path, target: &Path) -> bool {
    // A link that has taken its place leads to a file nobody has seen.
    known == target || (!paths::reaches(known, &|_| true) && write_target(known) == target)
}

/// Keeps two quikan processes from saving over the same version. The lock is in
/// the temp folder, so nothing is left beside the document. Never remove the
/// lock file: another process may be waiting for it.
pub(crate) fn lock_target(target: &Path) -> Result<fs::File, Error> {
    let folder = std::env::temp_dir().join("quikan-save-locks");
    fs::create_dir_all(&folder).map_err(|_| Error::CannotCoordinate)?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(folder.join(paths::stable_name(target)))
        .map_err(|_| Error::CannotCoordinate)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            Err(fs::TryLockError::WouldBlock) => {
                return Err(std::io::Error::from(std::io::ErrorKind::WouldBlock).into())
            }
            Err(fs::TryLockError::Error(_)) => return Err(Error::CannotCoordinate),
        }
    }
}

fn cannot_create_file(e: std::io::Error) -> Error {
    if e.kind() == std::io::ErrorKind::PermissionDenied {
        Error::FolderDeniesNewFiles
    } else {
        e.into()
    }
}

#[cfg(unix)]
fn is_linked_file(path: &Path) -> Result<bool, Error> {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::metadata(path)?;
    Ok(meta.is_file() && meta.nlink() > 1)
}

#[cfg(windows)]
fn is_linked_file(path: &Path) -> Result<bool, Error> {
    use std::mem::MaybeUninit;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandle;

    let file = fs::File::open(path)?;
    let mut info = MaybeUninit::uninit();
    // SAFETY: file owns the live handle and info points to writable storage.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    // SAFETY: success initializes the output.
    Ok(unsafe { info.assume_init() }.nNumberOfLinks > 1)
}

/// Writes atomically. `expected` is what a document may replace. Exports use
/// `None` because they never use a document's saved version.
pub fn write(path: &Path, bytes: &[u8], expected: Option<&[u8]>) -> Result<(), Error> {
    write_to(path, &write_target(path), bytes, expected, false)
}

pub(crate) fn write_document(
    path: &Path,
    target: &Path,
    bytes: &[u8],
    expected: Option<&[u8]>,
) -> Result<(), Error> {
    if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err(Error::TooLarge);
    }
    #[cfg(windows)]
    if expected.is_some() && !has_local_volume(target) {
        return Err(Error::CannotCoordinate);
    }
    write_to(path, target, bytes, expected, expected.is_none())
}

#[cfg(windows)]
fn has_local_volume(target: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW};
    use windows_sys::Win32::System::WindowsProgramming::{
        DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE,
    };

    let path: Vec<u16> = target.as_os_str().encode_wide().chain([0]).collect();
    let mut root = vec![0u16; 32_768];
    // SAFETY: path is NUL terminated; root is writable for the stated length.
    let result = unsafe { GetVolumePathNameW(path.as_ptr(), root.as_mut_ptr(), root.len() as u32) };
    // SAFETY: on success GetVolumePathNameW wrote a NUL-terminated volume root.
    result != 0
        && matches!(
            unsafe { GetDriveTypeW(root.as_ptr()) },
            DRIVE_FIXED | DRIVE_RAMDISK | DRIVE_REMOVABLE
        )
}

pub(crate) fn read_version(target: &Path) -> Result<Option<Vec<u8>>, Error> {
    match read_bytes(target) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            match fs::symlink_metadata(target) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(error) => Err(error.into()),
                Ok(_) => Err(Error::Conflict),
            }
        }
        Err(error) => Err(error),
    }
}

fn write_to(
    path: &Path,
    target: &Path,
    bytes: &[u8],
    expected: Option<&[u8]>,
    new_only: bool,
) -> Result<(), Error> {
    if let Ok(meta) = fs::metadata(target) {
        if meta.permissions().readonly() {
            return Err(Error::ReadOnly);
        }
    }
    let folder = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temp = tempfile::NamedTempFile::new_in(folder).map_err(cannot_create_file)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    let _lock = expected.map(|_| lock_target(target)).transpose()?;
    if write_target(path) != target {
        return Err(Error::Conflict);
    }
    if let Some(expected) = expected {
        match is_linked_file(target).and_then(|linked| {
            if linked {
                return Err(Error::CannotCoordinate);
            }
            read_bytes(target)
        }) {
            Ok(disk) if disk == expected => {}
            Ok(_) => return Err(Error::Conflict),
            Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(Error::Conflict)
            }
            Err(e) => return Err(e),
        }
    }
    if new_only {
        temp.persist_noclobber(target).map_err(|e| {
            if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                Error::Conflict
            } else {
                e.error.into()
            }
        })?;
    } else {
        replace(temp, target)?;
    }
    if (new_only || expected.is_some())
        && (write_target(path) != target || read_bytes(target)? != bytes)
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

/// Renaming over a file would drop its permissions, named streams and Hidden
/// flag; `ReplaceFileW` keeps the first two, and the flags are put back.
#[cfg(windows)]
fn replace_file(to: &[u16], from: &[u16]) -> std::io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
    // SAFETY: both strings are NUL-terminated and outlive the call.
    let replaced = unsafe {
        ReplaceFileW(
            to.as_ptr(),
            from.as_ptr(),
            std::ptr::null(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if replaced == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
fn replace(temp: tempfile::NamedTempFile, target: &Path) -> Result<(), Error> {
    replace_using(temp, target, replace_file)
}

#[cfg(windows)]
fn replace_using(
    temp: tempfile::NamedTempFile,
    target: &Path,
    swap: impl FnOnce(&[u16], &[u16]) -> std::io::Result<()>,
) -> Result<(), Error> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Foundation::ERROR_NOT_SUPPORTED;
    use windows_sys::Win32::Storage::FileSystem::SetFileAttributesW;

    let Ok(meta) = fs::metadata(target) else {
        temp.persist(target).map_err(|e| Error::Io(e.error))?;
        return Ok(());
    };
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<u16>>()
    };
    // Closes the handle; the file is still removed if the replace fails.
    let temp = temp.into_temp_path();
    let (to, from) = (wide(target), wide(&temp));
    if let Err(error) = swap(&to, &from) {
        if error.raw_os_error() != Some(ERROR_NOT_SUPPORTED as i32) {
            rescue(temp, target, error)?;
        } else {
            // The `\\wsl.localhost` share has no ReplaceFileW. A rename over the
            // old file works there, and leaves it whole if it fails.
            temp.persist(target).map_err(|e| Error::Io(e.error))?;
        }
    }
    // SAFETY: `to` is NUL-terminated and outlives the call.
    unsafe { SetFileAttributesW(to.as_ptr(), meta.file_attributes()) };
    Ok(())
}

/// `ReplaceFileW` can fail after taking the old file away. Then the new text is
/// all there is: put it in place, which completes the save, or at least do not
/// delete it.
#[cfg(any(windows, test))]
fn rescue(temp: tempfile::TempPath, target: &Path, error: std::io::Error) -> Result<(), Error> {
    if !target.exists() {
        if fs::rename(&temp, target).is_ok() {
            return Ok(());
        }
        let _ = temp.keep();
    }
    Err(error.into())
}

#[cfg(not(windows))]
fn replace(temp: tempfile::NamedTempFile, target: &Path) -> Result<(), Error> {
    temp.persist(target).map_err(|e| Error::Io(e.error))?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A file with `text` in it, and the folder that keeps it alive.
    pub(crate) fn file_holding(text: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        fs::write(&path, text).unwrap();
        (dir, path)
    }

    #[test]
    fn the_bom_and_line_endings_survive_a_round_trip() {
        for (original, text) in [
            ("\u{feff}# T\r\n\r\nbody\r\n", "# T\n\nbody\n"),
            ("a\nb\n", "a\nb\n"),
            ("a\rb\r", "a\nb\n"),
        ] {
            let (read, format) = decode(original.as_bytes()).unwrap();
            assert_eq!(read, text);
            assert_eq!(encode(&read, format), original.as_bytes());
        }
    }

    #[test]
    fn non_utf8_is_refused() {
        assert!(matches!(
            decode(&[0xD6, 0xD0, 0xCE, 0xC4]),
            Err(Error::NotUtf8)
        ));
    }

    #[test]
    fn an_outside_change_is_not_overwritten() {
        let (_dir, path) = file_holding("theirs");
        assert!(matches!(
            write(&path, b"mine", Some(b"old")),
            Err(Error::Conflict)
        ));
        assert_eq!(fs::read(&path).unwrap(), b"theirs");
        write(&path, b"mine", Some(b"theirs")).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"mine");
        fs::remove_file(&path).unwrap();
        assert!(matches!(
            write(&path, b"again", Some(b"mine")),
            Err(Error::Conflict)
        ));
    }

    #[test]
    fn a_save_leaves_only_the_document_in_its_folder() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("note.md");
        fs::write(&note, "old").unwrap();
        write_document(&note, &write_target(&note), b"new", Some(b"old")).unwrap();
        assert_eq!(fs::read(&note).unwrap(), b"new");
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_save_that_cannot_take_its_lock_leaves_the_file_alone() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("note.md");
        fs::write(&note, "old").unwrap();
        let target = write_target(&note);
        let lock = std::env::temp_dir()
            .join("quikan-save-locks")
            .join(paths::stable_name(&target));
        fs::create_dir_all(&lock).unwrap();
        let result = write_document(&note, &target, b"new", Some(b"old"));
        fs::remove_dir(&lock).unwrap();
        assert!(matches!(result, Err(Error::CannotCoordinate)), "{result:?}");
        assert_eq!(fs::read(&note).unwrap(), b"old");
        write_document(&note, &target, b"new", Some(b"old")).unwrap();
        assert_eq!(fs::read(&note).unwrap(), b"new");
    }

    #[test]
    fn save_as_checks_an_existing_version_and_never_claims_a_name_twice() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("note.md");
        let target = write_target(&note);
        assert_eq!(read_version(&target).unwrap(), None);
        write_document(&note, &target, b"first", None).unwrap();
        assert!(matches!(
            write_document(&note, &target, b"other", None),
            Err(Error::Conflict)
        ));
        let approved = read_version(&target).unwrap().unwrap();
        fs::write(&note, "later").unwrap();
        assert!(matches!(
            write_document(&note, &target, b"mine", Some(&approved)),
            Err(Error::Conflict)
        ));
        assert_eq!(fs::read(&note).unwrap(), b"later");
    }

    #[test]
    fn save_process() {
        let Some(folder) = std::env::var_os("QUIKAN_TEST_SAVE_DIR") else {
            return;
        };
        let dir = std::path::PathBuf::from(folder);
        let name = std::env::var("QUIKAN_TEST_SAVE_WRITER").unwrap();
        let note = dir.join("note.md");
        let initial = fs::read(&note).unwrap();
        fs::write(dir.join(format!("ready-{name}")), []).unwrap();
        wait_for(|| dir.join("start").exists());
        let output = vec![name.as_bytes()[0]; initial.len()];
        let result = loop {
            match write(&note, &output, Some(&initial)) {
                Ok(()) => break "saved",
                Err(Error::Conflict) => break "conflict",
                // On a busy machine the other save can outlast the wait for the lock.
                Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(error) => panic!("could not save: {error:?}"),
            }
        };
        fs::write(dir.join(format!("result-{name}")), result).unwrap();
    }

    fn wait_for(ready: impl Fn() -> bool) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !ready() {
            assert!(
                std::time::Instant::now() < deadline,
                "save process timed out"
            );
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
    }

    #[test]
    fn two_processes_cannot_both_save_over_the_same_version() {
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join("note.md");
        let initial = vec![b'O'; 8_000_000];
        fs::write(&note, &initial).unwrap();
        let exe = std::env::current_exe().unwrap();
        let mut writers = ["A", "B"].map(|name| {
            std::process::Command::new(&exe)
                .args(["--exact", "document::tests::save_process"])
                .env("QUIKAN_TEST_SAVE_DIR", dir.path())
                .env("QUIKAN_TEST_SAVE_WRITER", name)
                .spawn()
                .unwrap()
        });
        wait_for(|| dir.path().join("ready-A").exists() && dir.path().join("ready-B").exists());
        fs::write(dir.path().join("start"), []).unwrap();
        for writer in &mut writers {
            assert!(writer.wait().unwrap().success());
        }
        let results = ["A", "B"]
            .map(|name| fs::read_to_string(dir.path().join(format!("result-{name}"))).unwrap());
        let winner = match results.each_ref().map(String::as_str) {
            ["saved", "conflict"] => b'A',
            ["conflict", "saved"] => b'B',
            outcomes => panic!("expected one successful write, got {outcomes:?}"),
        };
        assert_eq!(fs::read(note).unwrap(), vec![winner; initial.len()]);
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_that_takes_no_new_files_is_named_as_the_reason() {
        let (dir, path) = file_holding("old");
        // Everyone, by SID because the name is translated: no new files here.
        let denied = std::process::Command::new("icacls")
            .arg(dir.path())
            .args(["/deny", "*S-1-1-0:(WD)"])
            .output()
            .unwrap();
        assert!(denied.status.success());
        fs::write(&path, "old").expect("the file itself can be changed");
        let new = dir.path().join("new.md");
        for (path, expected) in [(&path, Some(&b"old"[..])), (&new, None)] {
            let error = write(path, b"mine", expected).unwrap_err();
            assert_eq!(error.code(), "folder_denies_new_files");
        }
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert!(!new.exists());
    }

    #[cfg(windows)]
    #[test]
    fn saving_keeps_hidden_attribute_and_streams() {
        use std::os::windows::fs::MetadataExt;
        let (_dir, path) = file_holding("x");
        let stream = format!("{}:note", path.display());
        fs::write(&stream, "kept").unwrap();
        std::process::Command::new("attrib")
            .arg("+h")
            .arg(&path)
            .status()
            .unwrap();
        write(&path, b"y", None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"y");
        assert_eq!(fs::read_to_string(&stream).unwrap(), "kept");
        assert_ne!(
            fs::metadata(&path).unwrap().file_attributes() & 0x2,
            0,
            "hidden"
        );
    }

    fn temp_holding(folder: &Path, text: &str) -> tempfile::NamedTempFile {
        let mut temp = tempfile::NamedTempFile::new_in(folder).unwrap();
        temp.write_all(text.as_bytes()).unwrap();
        temp
    }

    #[test]
    fn a_rescue_that_puts_the_new_text_in_place_is_a_save() {
        let dir = tempfile::tempdir().unwrap();
        // ReplaceFileW took the old file away and then failed.
        let path = dir.path().join("a.md");
        let failed = || std::io::Error::from_raw_os_error(5);
        let temp = temp_holding(dir.path(), "new").into_temp_path();
        rescue(temp, &path, failed()).expect("the new text is in place");
        assert_eq!(fs::read(&path).unwrap(), b"new");
        // With the old file still there, nothing was saved.
        let temp = temp_holding(dir.path(), "newer").into_temp_path();
        assert!(rescue(temp, &path, failed()).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }

    /// What `ReplaceFileW` answers on the `\\wsl.localhost` share.
    #[cfg(windows)]
    fn not_supported(_: &[u16], _: &[u16]) -> std::io::Result<()> {
        Err(std::io::Error::from_raw_os_error(50))
    }

    #[cfg(windows)]
    #[test]
    fn saves_where_replace_file_is_not_supported() {
        let (dir, path) = file_holding("old");
        replace_using(temp_holding(dir.path(), "new"), &path, not_supported).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            1,
            "temp file left behind"
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_replace_that_fails_after_taking_the_old_file_away_keeps_the_new_text() {
        let (dir, path) = file_holding("old");
        let swap = |_: &[u16], _: &[u16]| {
            fs::remove_file(&path)?;
            Err(std::io::Error::from_raw_os_error(5))
        };
        replace_using(temp_holding(dir.path(), "new"), &path, swap).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }

    #[test]
    fn a_save_through_a_symlink_lands_in_its_target() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_file as symlink;
        let dir = tempfile::tempdir().unwrap();
        let (target, link) = (dir.path().join("t.md"), dir.path().join("l.md"));
        fs::write(&target, "old").unwrap();
        // On Windows this needs Developer Mode or an elevated shell.
        symlink(&target, &link).unwrap();
        write(&link, b"new", Some(b"old")).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    }

    #[cfg(windows)]
    #[test]
    fn a_failed_fallback_keeps_the_old_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, path) = file_holding("old");
        // Shared for reading and writing only, so nothing can be renamed over it.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1 | 2)
            .open(&path)
            .unwrap();
        assert!(replace_using(temp_holding(dir.path(), "new"), &path, not_supported).is_err());
        drop(held);
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            1,
            "temp file left behind"
        );
    }

    /// Needs the Ubuntu WSL distribution: `cargo test -- --ignored`.
    #[cfg(windows)]
    #[test]
    #[ignore = "needs WSL"]
    fn a_wsl_share_takes_an_export_but_no_save() {
        let dir = tempfile::tempdir_in(r"\\wsl.localhost\Ubuntu\tmp").unwrap();
        let path = dir.path().join("a.md");
        fs::write(&path, "old").unwrap();
        write(&path, b"exported", None).unwrap();
        assert!(matches!(
            write_document(&path, &write_target(&path), b"saved", Some(b"exported")),
            Err(Error::CannotCoordinate)
        ));
        assert_eq!(fs::read(&path).unwrap(), b"exported");
        assert_eq!(
            fs::read_dir(dir.path()).unwrap().count(),
            1,
            "temp file left behind"
        );
    }

    /// The temp file's name is longer than the document's, so it is the first
    /// to pass the 260 characters that plain Win32 paths allow.
    #[test]
    fn a_short_name_in_a_long_folder_saves() {
        let dir = tempfile::tempdir().unwrap();
        let mut folder = dunce::canonicalize(dir.path()).unwrap();
        while folder.as_os_str().len() < 250 {
            let room = 250 - folder.as_os_str().len();
            folder.push("d".repeat(room.clamp(1, 60)));
        }
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("a.md");
        assert!(path.as_os_str().len() < 260, "{}", path.as_os_str().len());
        write(&path, b"first", None).unwrap();
        write(&path, b"second", Some(b"first")).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"second");
    }

    fn saved(old: &[u8], edit: impl Fn(String) -> String) -> String {
        let (text, format) = decode(old).unwrap();
        String::from_utf8(encode_over(&edit(text), format, old)).unwrap()
    }

    #[test]
    fn an_edit_leaves_other_line_endings_alone() {
        let old = b"one\r\ntwo\nthree\r\nfour\rfive\n";
        assert_eq!(saved(old, |t| t), std::str::from_utf8(old).unwrap());
        // A changed line keeps the ending it had.
        assert_eq!(
            saved(old, |t| t.replace("two", "2")),
            "one\r\n2\nthree\r\nfour\rfive\n"
        );
        // Edits far apart do not touch what lies between them.
        assert_eq!(
            saved(old, |t| t.replace("one", "1").replace("five", "5")),
            "1\r\ntwo\nthree\r\nfour\r5\n"
        );
        assert_eq!(
            saved(old, |t| t.replace("two\n", "")),
            "one\r\nthree\r\nfour\rfive\n"
        );
        // New lines take the style most of the file uses (CRLF wins a tie).
        assert_eq!(
            saved(old, |t| t.replace("two\n", "two\nnew\n")),
            "one\r\ntwo\nnew\r\nthree\r\nfour\rfive\n"
        );
    }

    #[test]
    fn new_lines_follow_the_majority_in_a_mixed_file() {
        let old = b"a\rb\rc\rd\r\n";
        let got = saved(old, |text| text.replace("b\n", "b\nnew\n"));
        assert_eq!(got, "a\rb\rnew\rc\rd\r\n");
        let old = b"a\nb\nc\rd\r\n";
        let got = saved(old, |text| text.replace("b\n", "b\nnew\n"));
        assert_eq!(got, "a\nb\nnew\nc\rd\r\n");
    }

    #[test]
    fn mixed_endings_survive_without_a_final_newline() {
        let old = b"\xEF\xBB\xBFa\r\nb\nc\r\nd";
        assert_eq!(saved(old, |t| t), "\u{FEFF}a\r\nb\nc\r\nd");
        assert_eq!(saved(old, |t| t + "\ne"), "\u{FEFF}a\r\nb\nc\r\nd\r\ne");
        assert_eq!(saved(old, |t| t.replace("\nd", "")), "\u{FEFF}a\r\nb\nc");
    }

    #[test]
    fn a_kept_cr_before_an_added_blank_line_does_not_fuse_into_crlf() {
        for old in ["\n\r", "x\ny\r\rz\n"] {
            let (text, format) = decode(old.as_bytes()).unwrap();
            for at in 0..=text.len() {
                let mut edited = text.clone();
                edited.insert(at, '\n');
                let out = encode_over(&edited, format, old.as_bytes());
                assert_eq!(decode(&out).unwrap().0, edited, "{old:?} at {at}");
            }
        }
    }

    #[test]
    fn a_large_rewrite_still_saves_every_line() {
        let old = "x\r\ny\n".repeat(3000);
        let text = "z\n".repeat(5000);
        let (_, format) = decode(old.as_bytes()).unwrap();
        let out = String::from_utf8(encode_over(&text, format, old.as_bytes())).unwrap();
        assert_eq!(out.lines().count(), 5000);
        assert!(out.lines().all(|line| line == "z"));
    }

    #[test]
    fn read_only_files_are_left_alone() {
        let (_dir, path) = file_holding("x");
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&path, perms).unwrap();
        assert!(matches!(write(&path, b"y", None), Err(Error::ReadOnly)));
    }
}
