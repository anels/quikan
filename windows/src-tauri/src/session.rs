//! What Rust remembers between commands: the open document and the open
//! folder. Only this side knows their paths: see `lib.rs`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::State;

use crate::document::{self, Error, Format};
use crate::{protocol, watch, workspace};

#[derive(Default)]
pub(crate) struct Session {
    pub(crate) path: Option<PathBuf>,
    pub(crate) save_target: Option<PathBuf>,
    pub(crate) overwrite: Option<Overwrite>,
    pub(crate) overwrite_id: u64,
    /// What the file held when last read or written here.
    pub(crate) disk: Vec<u8>,
    /// The UI kept its own text over `disk`: saving it is a conflict.
    pub(crate) stale: bool,
    pub(crate) format: Format,
    pub(crate) token: u64,
    /// Part of the addresses of local pictures. Counts the reloads the reader
    /// asked for: a new address is the only way to make the page load a picture again.
    pub(crate) media: u64,
    /// Counts commits and saves. With `token` it tells a read whether `disk`
    /// changed since it started; a new document changes the token instead.
    pub(crate) revision: u64,
    /// Counts opens asked for, and new documents: only the newest may commit.
    pub(crate) opens: u64,
    pub(crate) pending: Option<(PathBuf, Option<String>)>,
    /// The key of the copy this window was started to show: see `new_window`.
    pub(crate) copy: Option<std::ffi::OsString>,
    /// Each file opened by this window, by the token it had: Back and Forward
    /// name a file by that, as the web view must not name it by its path.
    pub(crate) visited: HashMap<u64, PathBuf>,
    pub(crate) watcher: Option<watch::Watch>,
    pub(crate) workspace: Option<workspace::Workspace>,
    /// Why a folder named on the command line could not be opened.
    pub(crate) workspace_error: Option<String>,
    /// Folders opened before, most recent first. The paths stay here: the web
    /// view only ever gets names and IDs.
    pub(crate) recent: Vec<PathBuf>,
    /// Each folder listed for the web view. Its ID is its place here, which
    /// stays when `recent` changes.
    pub(crate) recent_ids: Vec<PathBuf>,
    pub(crate) history_file: Option<PathBuf>,
    /// A launch that named nothing, with no other quikan running, may reopen the last document.
    pub(crate) may_reopen: bool,
    /// The file exported last, for Open and Show in Folder.
    pub(crate) exported: Option<PathBuf>,
    /// Held over the document's file I/O, so that a save, a commit and a change
    /// check do not interleave while the session itself stays free. Taken
    /// before the session lock, and never on the main thread.
    pub(crate) file_io: Arc<Mutex<()>>,
}

pub(crate) struct Overwrite {
    target: PathBuf,
    version: Option<Vec<u8>>,
}

impl Session {
    pub(crate) fn folder(&self) -> Option<&Path> {
        self.path.as_deref().and_then(Path::parent)
    }

    /// What a reload reads from: taken before it reads, checked when it commits.
    pub(crate) fn read_start(&self) -> ReadStart {
        ReadStart {
            token: self.token,
            revision: self.revision,
        }
    }

    /// The file to reread for the document `id`, or `None` when another one has
    /// taken its place: the UI drops that reply, so it must not be committed.
    /// `fresh`: the reader asked, so the pictures are to be loaded again as well.
    pub(crate) fn reload_start(&mut self, id: u64, fresh: bool) -> Option<(PathBuf, Read)> {
        let path = self.path.clone().filter(|_| id == self.token)?;
        if fresh {
            self.media += 1;
        }
        let start = self.read_start();
        let read = if fresh {
            Read::Follow(start)
        } else {
            Read::Reload(start)
        };
        Some((path, read))
    }

    /// Taken by an open before it reads. Commands run in parallel, so a slow
    /// open asked for first could otherwise finish last and replace the newer one.
    pub(crate) fn begin_open(&mut self) -> Read {
        self.begin_workspace_open(None)
    }

    pub(crate) fn begin_workspace_open(&mut self, folder: Option<u64>) -> Read {
        self.opens += 1;
        Read::Open {
            open: self.opens,
            revision: self.revision,
            folder,
        }
    }

    /// Makes `path` the open document. Returns false when the read is out of
    /// date and must be thrown away: a newer open or a new document came after
    /// an open, or another document or a save came during a reload.
    pub(crate) fn commit(
        &mut self,
        path: PathBuf,
        bytes: Vec<u8>,
        format: Format,
        read: Read,
    ) -> bool {
        let current = match read {
            // Opening the file already open, while a save of it lands, read the old bytes.
            Read::Open {
                open,
                revision,
                folder,
            } => {
                open == self.opens
                    && folder.is_none_or(|id| self.workspace.as_ref().is_some_and(|w| w.id() == id))
                    && (self.path.as_ref() != Some(&path) || revision == self.revision)
            }
            Read::Reload(start) | Read::Follow(start) => start == self.read_start(),
        };
        if !current {
            return false;
        }
        self.revision += 1;
        // A reload keeps its URLs, so the preview reuses unchanged blocks and images.
        if self.path.as_ref() != Some(&path) {
            self.token += 1;
            self.visited.insert(self.token, path.clone());
        }
        self.path = Some(path);
        self.overwrite = None;
        self.disk = bytes;
        self.format = format;
        self.stale = false;
        true
    }

    /// What a `quikan-local` address is checked against: the open document's
    /// token and folder.
    pub(crate) fn local_source(&self) -> (u64, Option<PathBuf>) {
        (self.token, self.folder().map(Path::to_path_buf))
    }

    /// The editor kept its own text for the document `id` over a newer file.
    pub(crate) fn keep_mine(&mut self, id: u64) {
        if id == self.token {
            self.stale = true;
        }
    }

    /// Gives a document just saved under a new name the format it was written
    /// with, unless another one was opened since: a single line has no line
    /// ending to read back.
    ///
    /// `written` is what the save put in the file. If the file read back holds
    /// something else, another program wrote it in between, and the editor
    /// still shows its own text: the next save asks first, as after `keep_mine`.
    pub(crate) fn keep_format(&mut self, saved: &Document, format: Format, written: &[u8]) {
        if saved.id == self.token {
            self.format = format;
            if self.disk != written {
                self.stale = true;
            }
        }
    }

    /// Remembers what `open_pending` opens once the UI has asked about unsaved changes.
    pub(crate) fn request_open(&mut self, path: PathBuf, anchor: Option<String>) {
        self.pending = Some((path, anchor));
    }

    /// A delayed UI snapshot must leave the current and all newer opens alone.
    pub(crate) fn retain_visits(&mut self, current: u64, keep: &[u64]) {
        let current = current.min(self.token);
        self.visited
            .retain(|id, _| *id >= current || keep.contains(id));
    }

    /// Starts an untitled document. The new token turns away saves and reloads
    /// meant for the one before.
    pub(crate) fn clear_document(&mut self) {
        self.token += 1;
        self.opens += 1;
        self.path = None;
        self.save_target = None;
        self.overwrite = None;
        self.disk.clear();
        self.stale = false;
        self.format = Format {
            bom: false,
            crlf: cfg!(windows),
            cr: false,
        };
        self.watcher = None;
    }

    /// Makes `next` the open folder, or closes it with `None`, and stops the
    /// old folder's search.
    pub(crate) fn replace_workspace(&mut self, next: Option<workspace::Workspace>) {
        if let Some(old) = std::mem::replace(&mut self.workspace, next) {
            old.cancel();
        }
    }
}

/// Follows a link to `path`, which is canonical. The files are looked at
/// outside the lock: a stalled share would stop the main thread, which takes it too.
pub(crate) fn follow(state: &Mutex<Session>, path: PathBuf, anchor: Option<String>) -> Followed {
    let open = lock_session(state).path.clone();
    // The open document may be a link or a short name.
    if open
        .and_then(|open| dunce::canonicalize(open).ok())
        .as_ref()
        == Some(&path)
    {
        return Followed::Here { anchor };
    }
    lock_session(state).request_open(path, anchor);
    Followed::Open
}

/// Where a reload started. Commands run in parallel, so a save can land while
/// a reload reads the file.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ReadStart {
    token: u64,
    revision: u64,
}

/// What a read that ends in `Session::commit` started as.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Read {
    Open {
        open: u64,
        revision: u64,
        folder: Option<u64>,
    },
    Reload(ReadStart),
    /// A reload the reader asked for: where a link leads to another file by now, it goes there.
    Follow(ReadStart),
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Followed {
    /// Nothing: the browser or another program has it, or it goes nowhere.
    Elsewhere,
    /// Ask about unsaved changes, then call `open_pending`.
    Open,
    /// The link names the open document: only scroll.
    Here { anchor: Option<String> },
    /// The note it names is not there.
    Missing,
}

pub(crate) type Shared<'a> = State<'a, Mutex<Session>>;

/// Decodes `bytes`, just read from `path`, and commits them. Returns the locked
/// session and the editor's text, or `None` for an out-of-date read.
///
/// The file is then read again: the watcher drops events for a path that is not
/// committed yet, so a write since the first read would go unreported.
pub(crate) fn commit_read(
    state: &Mutex<Session>,
    path: PathBuf,
    target: PathBuf,
    bytes: Vec<u8>,
    read: Read,
) -> Result<Option<(MutexGuard<'_, Session>, String)>, Error> {
    let (mut text, format) = document::decode(&bytes)?;
    let file_io = file_io(state);
    let _io = hold(&file_io);
    if matches!(read, Read::Reload(_)) {
        // Asked before the session is locked: a share can stall here.
        let known = lock_session(state).save_target.clone();
        if known.is_some_and(|known| !document::same_target(&known, &target)) {
            return Err(Error::Conflict);
        }
    }
    let since = {
        let mut session = lock_session(state);
        if !session.commit(path.clone(), bytes, format, read) {
            return Ok(None);
        }
        session.save_target = Some(target.clone());
        session.read_start()
    };
    // Mid-write, deleted or no longer text: the watcher reports what follows.
    let newer = document::read_bytes(&target).and_then(|bytes| {
        let decoded = document::decode(&bytes)?;
        Ok((bytes, decoded))
    });
    let mut session = lock_session(state);
    if since != session.read_start() {
        return Ok(None);
    }
    if let Ok((bytes, (newer_text, format))) = newer {
        text = newer_text;
        session.disk = bytes;
        session.format = format;
    }
    Ok(Some((session, text)))
}

pub(crate) fn file_io(state: &Mutex<Session>) -> Arc<Mutex<()>> {
    lock_session(state).file_io.clone()
}

pub(crate) fn hold(file_io: &Mutex<()>) -> MutexGuard<'_, ()> {
    #[cfg(test)]
    if matches!(file_io.try_lock(), Err(std::sync::TryLockError::WouldBlock)) {
        tests::WAITING.with_borrow(|waiting| waiting.as_ref().map(|w| w.send(())));
    }
    file_io.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Waits out a save in flight, so that a read started next gets the saved text
/// and is not thrown away when it commits.
pub(crate) fn wait_for_file_io(state: &Mutex<Session>) {
    drop(hold(&file_io(state)));
}

/// Saves `text` over one observed version. An overwrite approval is single use.
pub(crate) fn save_file(
    state: &Mutex<Session>,
    id: u64,
    text: &str,
    approval: Option<u64>,
) -> Result<(), Error> {
    let file_io = file_io(state);
    let _io = hold(&file_io);
    let (path, target, bytes, expected, stale) = {
        let mut session = lock_session(state);
        if id != session.token {
            return Err(Error::Conflict);
        }
        let path = session.path.clone().ok_or(Error::Conflict)?;
        let target = session.save_target.clone();
        let bytes = document::encode_over(text, session.format, &session.disk);
        let expected = match approval {
            Some(id) if id == session.overwrite_id => {
                let approval = session.overwrite.take().ok_or(Error::Conflict)?;
                if target
                    .as_ref()
                    .is_some_and(|target| target != &approval.target)
                {
                    return Err(Error::Conflict);
                }
                approval.version
            }
            Some(_) => return Err(Error::Conflict),
            None => Some(session.disk.clone()),
        };
        (
            path,
            target,
            bytes,
            expected,
            session.stale && approval.is_none(),
        )
    };
    let current = document::write_target(&path);
    if let Some(known) = target.filter(|known| *known != current) {
        if !document::same_target(&known, &current) {
            return Err(Error::Conflict);
        }
        let mut session = lock_session(state);
        if id == session.token {
            session.save_target = Some(current.clone());
        }
    }
    let target = current;
    let written = if stale {
        Err(Error::Conflict)
    } else {
        document::write_document(&path, &target, &bytes, expected.as_deref())
    };
    if matches!(written, Err(Error::Conflict)) {
        let version = document::read_version(&target)?;
        let same_target = document::write_target(&path) == target;
        let mut session = lock_session(state);
        if id != session.token || !same_target {
            return Err(Error::Conflict);
        }
        session.overwrite_id += 1;
        session.overwrite = Some(Overwrite { target, version });
        return Err(Error::ConfirmOverwrite(session.overwrite_id));
    }
    written?;
    let mut session = lock_session(state);
    // A new document took this one's place: the file is saved, nothing to record.
    if id == session.token {
        session.revision += 1;
        session.disk = bytes;
        session.overwrite = None;
        // Without an approval, a keep_mine since then stays.
        if approval.is_some() {
            session.stale = false;
        }
    }
    Ok(())
}

/// Whether `path` is the open document and holds something else than we do.
/// `None` when it cannot be read right now.
pub(crate) fn changed_on_disk(state: &Mutex<Session>, path: &Path) -> Option<bool> {
    let differs = || {
        if lock_session(state).path.as_deref() != Some(path) {
            return Some(false);
        }
        // Mid-write, deleted or too large: keep what is on screen.
        let bytes = match document::read_bytes(path) {
            Ok(bytes) => bytes,
            Err(Error::Io(_)) => return None,
            Err(_) => return Some(false),
        };
        let session = lock_session(state);
        Some(session.path.as_deref() == Some(path) && bytes != session.disk)
    };
    // Opening another document waits for this lock, so a share that stalls is
    // met without it. A save under way looks like a change until it is recorded.
    if differs()? {
        let file_io = file_io(state);
        let _io = hold(&file_io);
        return differs();
    }
    Some(false)
}

/// Starts an open once the save under way has landed: see `Session::begin_open`.
pub(crate) fn begin_open(state: &Mutex<Session>) -> Read {
    wait_for_file_io(state);
    lock_session(state).begin_open()
}

/// Survives a poisoned lock: a panicked command leaves plain fields, and
/// `token`/`stale` already reject results meant for another document.
pub(crate) fn lock_session(session: &Mutex<Session>) -> MutexGuard<'_, Session> {
    session.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Document {
    /// Which opened document this is; `save` refuses text meant for another.
    id: u64,
    name: String,
    text: String,
    base_url: String,
    read_only: bool,
    anchor: Option<String>,
    /// Per-file UI state keys on it. Only the shell page sees it, never the
    /// sandboxed preview.
    path: Option<String>,
    /// The filesystem spelling, including in case-sensitive directories.
    reading_path: Option<String>,
    /// For an unsaved copy of another document: the name saving it suggests.
    copy: Option<String>,
}

/// Whether `path` is marked read-only, `None` when it cannot be read. This asks
/// the disk, so call it before taking the session lock: a share that stalls
/// would hold up every command.
pub(crate) fn is_read_only(path: &Path) -> Option<bool> {
    let meta = std::fs::metadata(path).ok()?;
    Some(meta.permissions().readonly())
}

/// The session's document as the UI sees it. Asks the disk for nothing: the
/// caller holds the session lock.
impl Document {
    /// Marks an unsaved copy of another document, which saving names `name`.
    pub(crate) fn copy_of(mut self, name: String) -> Self {
        self.copy = Some(name);
        self
    }
}

pub(crate) fn describe(
    session: &Session,
    text: String,
    anchor: Option<String>,
    read_only: bool,
) -> Document {
    let path = session.path.as_deref();
    Document {
        id: session.token,
        name: path
            .and_then(Path::file_name)
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        text,
        base_url: protocol::scheme_url(
            "quikan-local",
            &format!("{}-{}/", session.token, session.media),
        ),
        read_only,
        anchor,
        path: path.map(|p| p.to_string_lossy().into_owned()),
        reading_path: session
            .save_target
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        copy: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::tests::file_holding;
    use std::sync::atomic::Ordering;

    impl Session {
        fn save(&mut self, id: u64, text: &str, overwrite: bool) -> Result<(), Error> {
            let approval = overwrite.then_some(self.overwrite_id);
            let state = Mutex::new(std::mem::take(self));
            let saved = save_file(&state, id, text, approval);
            *self = state.into_inner().unwrap();
            saved
        }
    }

    /// An open when `since` is `None`, else a reload that started there.
    fn read(session: &mut Session, path: &Path, since: Option<ReadStart>) -> bool {
        let read = since.map_or_else(|| session.begin_open(), Read::Reload);
        session.commit(path.to_path_buf(), b"x".to_vec(), Format::default(), read)
    }

    #[test]
    fn visits_keep_both_history_directions_and_newer_opens() {
        let mut session = Session::default();
        let mut keep = Vec::new();
        for i in 1..=10_000 {
            let path = if i % 2 == 0 { "a.md" } else { "b.md" };
            assert!(read(&mut session, Path::new(path), None));
            if i <= 200 {
                keep.push(session.token);
            }
            if i % 64 == 0 {
                session.retain_visits(session.token - 1, &keep);
                assert!(session.visited.len() <= 202);
            }
        }
        session.retain_visits(9999, &keep);
        assert_eq!(session.visited.len(), 202);
        for id in [1, 200, 9999, 10000] {
            assert!(session.visited.contains_key(&id));
        }
    }

    #[test]
    fn a_file_is_found_again_by_the_id_it_was_opened_with() {
        let mut session = Session::default();
        let (a, b) = (Path::new("a.md"), Path::new("b.md"));
        assert!(read(&mut session, a, None));
        let first = session.token;
        assert!(read(&mut session, b, None));
        let second = session.token;
        session.clear_document();
        let untitled = session.token;
        assert!(read(&mut session, a, None));
        let visited = |id| session.visited.get(&id).map(PathBuf::as_path);
        assert_eq!(visited(first), Some(a));
        assert_eq!(visited(second), Some(b));
        assert_eq!(visited(untitled), None);
        assert_eq!(visited(session.token), Some(a));
    }

    #[test]
    fn a_panic_while_the_session_was_locked_does_not_stop_later_commands() {
        let shared = std::sync::Arc::new(Mutex::new(Session::default()));
        let held = shared.clone();
        let crashed = std::thread::spawn(move || {
            let _session = held.lock().unwrap();
            panic!("a command failed with the session locked");
        })
        .join();
        assert!(crashed.is_err());
        assert!(shared.is_poisoned(), "the panic poisoned the lock");
        let mut session = lock_session(&shared);
        assert!(read(&mut session, Path::new("a.md"), None));
        assert_eq!(session.path.as_deref(), Some(Path::new("a.md")));
    }

    #[test]
    fn a_reload_that_lost_the_race_leaves_the_new_document_open() {
        let (a, b) = (Path::new("a.md"), Path::new("b.md"));
        let mut session = Session::default();
        assert!(read(&mut session, a, None));
        let start = session.read_start();
        assert!(read(&mut session, a, Some(start)), "an ordinary reload");
        let since = session.read_start();
        assert!(read(&mut session, b, None), "another document opens");
        assert!(!read(&mut session, a, Some(since)));
        assert_eq!(session.path.as_deref(), Some(b));
    }

    #[test]
    fn describing_the_document_does_not_ask_the_disk() {
        let (dir, path) = file_holding("x");
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms.clone()).unwrap();
        assert_eq!(is_read_only(&path), Some(true));
        let mut session = Session::default();
        assert!(read(&mut session, &path, None));
        // The lock is held here, so the answer has to come from the caller.
        assert!(!describe(&session, String::new(), None, false).read_only);
        assert!(describe(&session, String::new(), None, true).read_only);
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
        assert_eq!(is_read_only(&path), Some(false));
        // Out of reach is not the same as writable.
        assert_eq!(is_read_only(&dir.path().join("missing.md")), None);
    }

    #[test]
    fn a_save_as_keeps_its_line_endings_out_of_a_document_opened_since() {
        let crlf = Format {
            crlf: true,
            ..Format::default()
        };
        let mut session = Session::default();
        assert!(read(&mut session, Path::new("saved.md"), None));
        let saved = describe(&session, String::new(), None, false);
        session.keep_format(&saved, crlf, b"x");
        assert!(session.format.crlf);
        assert!(read(&mut session, Path::new("other.md"), None));
        session.keep_format(&saved, crlf, b"x");
        assert!(!session.format.crlf);
    }

    #[test]
    fn a_save_as_that_another_program_wrote_over_asks_before_the_next_save() {
        let mut session = Session::default();
        // The file read back after the write holds "x", not what was written.
        assert!(read(&mut session, Path::new("saved.md"), None));
        let saved = describe(&session, String::new(), None, false);
        session.keep_format(&saved, Format::default(), b"x");
        assert!(!session.stale, "the file is as it was written");
        session.keep_format(&saved, Format::default(), b"mine");
        assert!(session.stale);
        assert!(read(&mut session, Path::new("other.md"), None));
        session.keep_format(&saved, Format::default(), b"mine");
        assert!(!session.stale, "another document was opened since");
    }

    #[test]
    fn a_reload_asked_for_the_previous_document_reads_nothing() {
        let mut session = Session::default();
        assert!(read(&mut session, Path::new("a.md"), None));
        let old = session.token;
        assert!(read(&mut session, Path::new("b.md"), None));
        assert!(session.reload_start(old, false).is_none());
        let (path, _) = session.reload_start(session.token, false).unwrap();
        assert_eq!(path, Path::new("b.md"));
    }

    #[test]
    fn a_reload_that_read_before_a_save_does_not_bring_back_the_old_text() {
        let (_dir, path) = file_holding("old");
        let mut session = Session::default();
        assert!(read(&mut session, &path, None));
        session.disk = b"old".to_vec();
        // A reload reads the file off the lock...
        let since = session.read_start();
        let read_before_save = std::fs::read(&path).unwrap();
        // ...while a save writes the new text.
        session.save(session.token, "new", false).unwrap();
        assert!(!session.commit(
            path.clone(),
            read_before_save,
            Format::default(),
            Read::Reload(since)
        ));
        assert_eq!(session.disk, b"new");
        session
            .save(session.token, "newer", false)
            .expect("no false conflict on the next save");
    }

    #[test]
    fn workspace_open_is_discarded_if_the_folder_changes_during_the_read() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let first = crate::workspace::Workspace::open(a.path().to_path_buf()).unwrap();
        let id = first.id();
        let mut session = Session {
            workspace: Some(first),
            ..Session::default()
        };
        let read = session.begin_workspace_open(Some(id));
        session.workspace =
            Some(crate::workspace::Workspace::open(b.path().to_path_buf()).unwrap());
        assert!(!session.commit(
            a.path().join("README.md"),
            b"first".to_vec(),
            Format::default(),
            read,
        ));
        assert!(session.path.is_none());
    }

    #[test]
    fn an_open_asked_for_first_but_read_last_does_not_replace_the_newer_one() {
        let (a, b, c) = (Path::new("a.md"), Path::new("b.md"), Path::new("c.md"));
        let mut session = Session::default();
        assert!(read(&mut session, a, None));
        let slow = session.begin_open();
        let fast = session.begin_open();
        let commit = |session: &mut Session, path: &Path, read| {
            session.commit(path.to_path_buf(), b"x".to_vec(), Format::default(), read)
        };
        assert!(commit(&mut session, c, fast));
        assert!(!commit(&mut session, b, slow), "the slower, older open");
        assert_eq!(session.path.as_deref(), Some(c));
        // A new document also turns away an open still reading.
        let slow = session.begin_open();
        session.clear_document();
        assert!(!commit(&mut session, b, slow));
        assert!(session.path.is_none());
    }

    #[test]
    fn reopening_the_file_while_a_save_lands_does_not_bring_back_the_old_text() {
        let (dir, path) = file_holding("old");
        let mut session = Session::default();
        assert!(read(&mut session, &path, None));
        session.disk = b"old".to_vec();
        let reopen = session.begin_open();
        let read_before_save = std::fs::read(&path).unwrap();
        session.save(session.token, "new", false).unwrap();
        assert!(!session.commit(path.clone(), read_before_save, Format::default(), reopen));
        assert_eq!(session.disk, b"new");
        // Another file opened meanwhile is not affected by that save.
        let other = session.begin_open();
        session.save(session.token, "newer", false).unwrap();
        assert!(session.commit(
            dir.path().join("b.md"),
            b"b".to_vec(),
            Format::default(),
            other
        ));
    }

    #[test]
    fn reopening_the_file_during_a_reload_throws_the_reload_away() {
        let a = Path::new("a.md");
        let mut session = Session::default();
        assert!(read(&mut session, a, None));
        let since = session.read_start();
        // The same path keeps its token, so only the revision tells them apart.
        assert!(read(&mut session, a, None));
        assert!(!read(&mut session, a, Some(since)));
    }

    #[test]
    fn overwriting_after_keeping_my_text_keeps_the_line_endings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        let original = b"one\r\ntwo\nthree\r\n";
        std::fs::write(&path, original).unwrap();
        let (text, format) = document::decode(original).unwrap();
        let mut session = Session::default();
        let opened = session.begin_open();
        session.commit(path.clone(), original.to_vec(), format, opened);
        session.keep_mine(session.token);
        assert!(matches!(
            session.save(session.token, &text, false),
            Err(Error::ConfirmOverwrite(_))
        ));
        session.save(session.token, &text, true).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), original);
        session
            .save(session.token, &text, false)
            .expect("no longer stale");
    }

    #[test]
    fn an_overwrite_approval_does_not_cover_a_newer_disk_version() {
        let (_dir, path) = file_holding("A");
        let target = document::write_target(&path);
        let state = Mutex::new(Session::default());
        let read = lock_session(&state).begin_open();
        let id = commit_read(&state, path.clone(), target, b"A".to_vec(), read)
            .unwrap()
            .unwrap()
            .0
            .token;
        std::fs::write(&path, "B").unwrap();
        let Err(Error::ConfirmOverwrite(approved_b)) = save_file(&state, id, "my draft", None)
        else {
            panic!("must ask for B");
        };
        std::fs::write(&path, "C").unwrap();
        let Err(Error::ConfirmOverwrite(approved_c)) =
            save_file(&state, id, "my draft", Some(approved_b))
        else {
            panic!("must ask for C");
        };
        assert_eq!(std::fs::read(&path).unwrap(), b"C");
        assert!(matches!(
            save_file(&state, id, "my draft", Some(approved_b)),
            Err(Error::Conflict)
        ));
        save_file(&state, id, "my draft", Some(approved_c)).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"my draft");
    }

    #[test]
    fn a_second_save_keeps_the_only_line_ending_the_first_one_left() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        // Most lines end one way; the edit keeps only the others.
        for (original, only) in [
            ("title\r\nbody\nmore\r\nlast\n", "\n"),
            ("title\nbody\r\nmore\nx\nlast\r\n", "\r\n"),
            ("title\r\nbody\rmore\r\nlast\r", "\r"),
        ] {
            let (_, format) = document::decode(original.as_bytes()).unwrap();
            let mut session = Session::default();
            let opened = session.begin_open();
            session.commit(path.clone(), original.into(), format, opened);
            std::fs::write(&path, original).unwrap();
            for text in ["body\nlast\n", "body\nlast\n", "body\nlast!\nnew\n"] {
                session.save(session.token, text, false).unwrap();
                assert_eq!(
                    std::fs::read_to_string(&path).unwrap(),
                    text.replace('\n', only)
                );
            }
        }
    }

    #[test]
    fn a_new_document_forgets_the_open_file_and_turns_away_its_saves() {
        let (_dir, path) = file_holding("x");
        let mut session = Session::default();
        let opened = session.begin_open();
        session.commit(
            path.clone(),
            b"x".to_vec(),
            Format {
                bom: true,
                crlf: false,
                cr: true,
            },
            opened,
        );
        session.keep_mine(session.token);
        let (old, reload_start) = (session.token, session.read_start());
        session.clear_document();
        assert_ne!(session.token, old);
        assert!(session.path.is_none() && session.folder().is_none());
        assert!(session.disk.is_empty());
        assert!(!session.stale);
        assert_eq!(
            session.format,
            Format {
                bom: false,
                crlf: cfg!(windows),
                cr: false
            }
        );
        assert!(session.watcher.is_none());
        // A save meant for the file that was open is a conflict, and the file stays.
        assert!(matches!(
            session.save(old, "mine", true),
            Err(Error::Conflict)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), b"x");
        // A reload that started before is thrown away.
        assert!(!read(&mut session, &path, Some(reload_start)));
    }

    #[test]
    fn a_new_document_keeps_the_folder_and_what_waits_to_open() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session {
            workspace: Some(workspace::Workspace::open(dir.path().to_path_buf()).unwrap()),
            ..Session::default()
        };
        session.request_open(dir.path().join("b.md"), Some("sec".into()));
        session.clear_document();
        assert!(session.workspace.is_some());
        assert_eq!(
            session.pending,
            Some((dir.path().join("b.md"), Some("sec".to_string())))
        );
    }

    #[test]
    fn replacing_the_folder_stops_the_old_search() {
        let dir = tempfile::tempdir().unwrap();
        let open = || workspace::Workspace::open(dir.path().to_path_buf()).unwrap();
        let mut session = Session {
            workspace: Some(open()),
            ..Session::default()
        };
        let (handle, generation) = {
            let first = session.workspace.as_ref().unwrap();
            (first.generation_handle(), first.next_generation())
        };
        session.replace_workspace(Some(open()));
        assert_ne!(handle.load(Ordering::SeqCst), generation);
        let handle = session.workspace.as_ref().unwrap().generation_handle();
        let generation = session.workspace.as_ref().unwrap().next_generation();
        session.replace_workspace(None);
        assert!(session.workspace.is_none());
        assert_ne!(handle.load(Ordering::SeqCst), generation);
    }

    #[test]
    fn a_write_between_the_read_and_the_commit_is_not_lost() {
        let (_dir, path) = file_holding("new from outside");
        let state = Mutex::new(Session::default());
        let read = lock_session(&state).begin_open();
        let (session, text) = commit_read(&state, path.clone(), path, b"old".to_vec(), read)
            .unwrap()
            .unwrap();
        assert_eq!(text, "new from outside");
        assert_eq!(session.disk, b"new from outside");
    }

    thread_local! {
        /// Told when this thread's `hold` has to wait.
        pub(super) static WAITING: std::cell::RefCell<Option<std::sync::mpsc::Sender<()>>> =
            const { std::cell::RefCell::new(None) };
    }

    #[test]
    fn a_read_waits_for_a_running_save_before_it_commits() {
        let (_dir, path) = file_holding("saved");
        let state = std::sync::Arc::new(Mutex::new(Session::default()));
        let read = lock_session(&state).begin_open();
        let file_io = file_io(&state);
        let saving = hold(&file_io);
        let (waiting, waits) = std::sync::mpsc::channel();
        let reading = {
            let state = state.clone();
            std::thread::spawn(move || {
                WAITING.set(Some(waiting));
                let committed = commit_read(&state, path.clone(), path, b"old".to_vec(), read)
                    .map(|c| c.is_some());
                // Drops the sender: a read that never waited ends the `recv` below.
                WAITING.set(None);
                committed
            })
        };
        waits
            .recv()
            .expect("committed without waiting for the save");
        let early = lock_session(&state).path.is_some();
        drop(saving);
        assert!(reading.join().unwrap().unwrap());
        assert!(!early, "committed in the middle of a save");
    }

    /// A FIFO stands in for a slow share: a read stalls until it is written.
    #[cfg(unix)]
    fn slow_document() -> (tempfile::TempDir, PathBuf, std::sync::Arc<Mutex<Session>>) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("slow.md");
        let made = std::process::Command::new("mkfifo").arg(&path).status();
        assert!(made.unwrap().success());
        let session = Session {
            path: Some(path.clone()),
            disk: b"old".to_vec(),
            ..Session::default()
        };
        (dir, path, std::sync::Arc::new(Mutex::new(session)))
    }

    /// Long enough for a thread to reach the stalled read.
    #[cfg(unix)]
    fn settle() {
        std::thread::sleep(std::time::Duration::from_millis(300));
    }

    #[cfg(unix)]
    #[test]
    fn a_stalled_save_does_not_hold_the_session() {
        let (_dir, path, state) = slow_document();
        let saving = {
            let state = state.clone();
            std::thread::spawn(move || save_file(&state, 0, "new", None))
        };
        settle();
        let free = state.try_lock().is_ok();
        // What the main thread may do meanwhile.
        let meanwhile = free.then(|| lock_session(&state).keep_mine(0));
        std::fs::write(&path, "old").unwrap();
        saving.join().unwrap().unwrap();
        assert!(meanwhile.is_some(), "the session was locked over file I/O");
        let session = lock_session(&state);
        assert_eq!(session.disk, b"new");
        assert!(session.stale, "keep_mine during the save was lost");
    }

    #[cfg(unix)]
    #[test]
    fn a_new_document_during_a_save_is_not_given_its_text() {
        let (_dir, path, state) = slow_document();
        let saving = {
            let state = state.clone();
            std::thread::spawn(move || save_file(&state, 0, "new", None))
        };
        settle();
        let free = state.try_lock().map(|mut s| s.clear_document()).is_ok();
        std::fs::write(&path, "old").unwrap();
        saving.join().unwrap().unwrap();
        assert!(free, "the session was locked over file I/O");
        assert!(lock_session(&state).disk.is_empty());
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
    }

    #[cfg(unix)]
    #[test]
    fn a_reload_cannot_commit_in_the_middle_of_a_save() {
        let (_dir, path, state) = slow_document();
        let since = lock_session(&state).read_start();
        let saving = {
            let state = state.clone();
            std::thread::spawn(move || save_file(&state, 0, "new", None))
        };
        settle();
        let reloading = {
            let (state, path) = (state.clone(), path.clone());
            std::thread::spawn(move || {
                let read = Read::Reload(since);
                commit_read(&state, path.clone(), path, b"old".to_vec(), read).map(|c| c.is_some())
            })
        };
        settle();
        let early = reloading.is_finished();
        std::fs::write(&path, "old").unwrap();
        saving.join().unwrap().unwrap();
        assert!(!early && !reloading.join().unwrap().unwrap());
        assert_eq!(lock_session(&state).disk, b"new");
    }

    #[cfg(unix)]
    #[test]
    fn a_stalled_change_check_does_not_hold_the_session() {
        let (_dir, path, state) = slow_document();
        // Held here, so that the second read of a difference waits and says so.
        let file_io = lock_session(&state).file_io.clone();
        let saving = hold(&file_io);
        let (waiting, waits) = std::sync::mpsc::channel();
        let checking = {
            let (state, path) = (state.clone(), path.clone());
            std::thread::spawn(move || {
                WAITING.set(Some(waiting));
                let changed = changed_on_disk(&state, &path);
                WAITING.set(None);
                changed
            })
        };
        settle();
        let free = state.try_lock().is_ok();
        std::fs::write(&path, "theirs").unwrap();
        // The pipe's first reader is gone once the check waits for the lock.
        waits.recv().expect("the difference was not read again");
        drop(saving);
        std::fs::write(&path, "theirs").unwrap();
        assert_eq!(
            checking.join().unwrap(),
            Some(true),
            "the change is reported"
        );
        assert!(free, "the session was locked over file I/O");
    }

    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_is_neither_changed_nor_unchanged() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, path) = file_holding("theirs");
        let state = Mutex::new(Session {
            path: Some(path.clone()),
            disk: b"old".to_vec(),
            ..Session::default()
        });
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert_eq!(changed_on_disk(&state, &path), None);
        assert_eq!(
            changed_on_disk(&state, &dir.path().join("b.md")),
            Some(false)
        );
        drop(held);
        assert_eq!(changed_on_disk(&state, &path), Some(true));
        lock_session(&state).disk = b"theirs".to_vec();
        assert_eq!(changed_on_disk(&state, &path), Some(false));
        // Too large to open: a second look would not help.
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_len(64_000_001).unwrap();
        assert_eq!(changed_on_disk(&state, &path), Some(false));
    }

    #[test]
    fn a_link_to_the_open_document_only_scrolls() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.md", "b.md"] {
            std::fs::write(dir.path().join(name), "x").unwrap();
        }
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let state = Mutex::new(Session {
            // Not the canonical spelling.
            path: Some(dir.path().join("sub").join("..").join("a.md")),
            ..Session::default()
        });
        let link = |name: &str| dunce::canonicalize(dir.path().join(name)).unwrap();
        let anchor = Some("sec".to_string());
        assert_eq!(
            follow(&state, link("a.md"), anchor.clone()),
            Followed::Here { anchor }
        );
        assert!(lock_session(&state).pending.is_none());
        assert_eq!(follow(&state, link("b.md"), None), Followed::Open);
        assert!(lock_session(&state).pending.is_some());
    }

    #[test]
    fn a_reload_the_reader_asked_for_gives_pictures_a_new_address() {
        let mut session = Session {
            path: Some(PathBuf::from("a.md")),
            token: 7,
            ..Session::default()
        };
        let base = |session: &Session| describe(session, String::new(), None, false).base_url;
        let before = base(&session);
        assert!(before.ends_with("/7-0/"), "{before}");
        assert!(session.reload_start(7, false).is_some());
        assert!(session.reload_start(6, true).is_none());
        assert_eq!(base(&session), before);
        assert!(session.reload_start(7, true).is_some());
        assert!(base(&session).ends_with("/7-1/"));
    }

    #[test]
    fn looking_for_a_change_does_not_hold_up_opening_another_document() {
        let (_dir, path) = file_holding("x");
        let mut session = Session::default();
        assert!(read(&mut session, &path, None));
        let state = Mutex::new(session);
        // Held here, the lock would stop a look that takes it, as a look that
        // takes it would stop an open for as long as a share stalls.
        let file_io = file_io(&state);
        let held = hold(&file_io);
        let (send, seen) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| send.send(changed_on_disk(&state, &path)));
            let seen = seen.recv_timeout(std::time::Duration::from_secs(5));
            drop(held);
            assert_eq!(seen, Ok(Some(false)));
        });
    }

    /// What `load` does without a window. Returns the text shown.
    fn load(state: &Mutex<Session>, path: &Path, read: Read) -> Result<Option<String>, Error> {
        let target = document::write_target(path);
        let bytes = document::read_bytes(&target)?;
        let committed = commit_read(state, path.to_path_buf(), target, bytes, read)?;
        Ok(committed.map(|(_, text)| text))
    }

    fn load_again(state: &Mutex<Session>, fresh: bool) -> Result<Option<String>, Error> {
        let id = lock_session(state).token;
        let (path, read) = lock_session(state).reload_start(id, fresh).unwrap();
        load(state, &path, read)
    }

    #[test]
    fn a_rename_that_changes_only_the_case_keeps_save_and_reload_working() {
        for (old, new, renamed) in [
            ("notes/a.md", "notes/A.md", "notes/A.md"),
            ("notes", "Notes", "Notes/a.md"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("notes").join("a.md");
            std::fs::create_dir(dir.path().join("notes")).unwrap();
            std::fs::write(&path, "one").unwrap();
            if !dir.path().join("NOTES").exists() {
                eprintln!("skipped: this file system tells upper from lower case");
                return;
            }
            let state = Mutex::new(Session::default());
            load(&state, &path, begin_open(&state)).unwrap().unwrap();
            let id = lock_session(&state).token;
            let rename = |from: &str, to: &str| {
                std::fs::rename(dir.path().join(from), dir.path().join(to)).unwrap();
            };
            let spelled = || lock_session(&state).save_target.clone().unwrap();

            rename(old, new);
            save_file(&state, id, "two", None).expect("the same file");
            assert_eq!(std::fs::read(&path).unwrap(), b"two");
            let on_disk = std::fs::canonicalize(&path).unwrap();
            assert!(on_disk.ends_with(renamed), "{on_disk:?} keeps its new name");
            assert_eq!(spelled(), on_disk);

            rename(new, old);
            assert_eq!(load_again(&state, false).unwrap().unwrap(), "two");
            assert_eq!(spelled(), std::fs::canonicalize(&path).unwrap());
            assert_eq!(lock_session(&state).token, id, "still the same document");

            // A change made with the rename is still asked about, and the answer counts.
            rename(old, new);
            std::fs::write(&path, "theirs").unwrap();
            let Err(Error::ConfirmOverwrite(approval)) = save_file(&state, id, "mine", None) else {
                panic!("must ask");
            };
            save_file(&state, id, "mine", Some(approval)).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), b"mine");
        }
    }

    #[test]
    fn a_file_whose_name_differs_only_in_case_is_another_one_where_case_counts() {
        let dir = tempfile::tempdir().unwrap();
        let (path, other) = (dir.path().join("a.md"), dir.path().join("A.md"));
        std::fs::write(&path, "same").unwrap();
        if other.exists() {
            eprintln!("skipped: this file system takes upper and lower case for the same");
            return;
        }
        std::fs::write(&other, "same").unwrap();
        let link = dir.path().join("current.md");
        symlink(&path, &link).unwrap();
        let state = Mutex::new(Session::default());
        load(&state, &link, begin_open(&state)).unwrap().unwrap();
        let id = lock_session(&state).token;
        std::fs::remove_file(&link).unwrap();
        symlink(&other, &link).unwrap();
        assert!(matches!(load_again(&state, false), Err(Error::Conflict)));
        assert!(matches!(
            save_file(&state, id, "mine", None),
            Err(Error::Conflict)
        ));
        assert_eq!(std::fs::read(&other).unwrap(), b"same");
    }

    #[cfg(unix)]
    use std::os::unix::fs::symlink;
    #[cfg(windows)]
    use std::os::windows::fs::symlink_file as symlink;

    #[test]
    fn only_a_reload_the_reader_asked_for_follows_a_link_to_another_file() {
        // The document was opened through a link, or a link has taken its place.
        for opened in ["current.md", "v1.md"] {
            let dir = tempfile::tempdir().unwrap();
            let at = |name: &str| dir.path().join(name);
            std::fs::write(at("v1.md"), "version one").unwrap();
            std::fs::write(at("v2.md"), "version two").unwrap();
            // On Windows this needs Developer Mode or an elevated shell.
            symlink(at("v1.md"), at("current.md")).unwrap();
            let path = at(opened);
            let state = Mutex::new(Session::default());
            load(&state, &path, begin_open(&state)).unwrap().unwrap();
            let id = lock_session(&state).token;
            std::fs::remove_file(&path).unwrap();
            symlink(at("v2.md"), &path).unwrap();
            assert_eq!(changed_on_disk(&state, &path), Some(true));

            // Nobody has seen the other file yet, so nothing is taken from it or saved to it.
            for _ in 0..2 {
                assert!(matches!(load_again(&state, false), Err(Error::Conflict)));
                assert!(matches!(
                    save_file(&state, id, "mine", None),
                    Err(Error::Conflict)
                ));
            }
            assert_eq!(lock_session(&state).disk, b"version one");
            assert_eq!(std::fs::read(at("v2.md")).unwrap(), b"version two");

            let shown = load_again(&state, true).expect("F5 follows the link");
            assert_eq!(shown.unwrap(), "version two");
            assert_eq!(lock_session(&state).token, id, "still the same document");
            assert_eq!(load_again(&state, false).unwrap().unwrap(), "version two");
            save_file(&state, id, "edited", None).unwrap();
            assert_eq!(std::fs::read(at("v2.md")).unwrap(), b"edited");
        }
    }

    #[test]
    fn a_reload_the_reader_asked_for_is_dropped_after_a_save_too() {
        let (_dir, path) = file_holding("old");
        let state = Mutex::new(Session::default());
        load(&state, &path, begin_open(&state)).unwrap().unwrap();
        let id = lock_session(&state).token;
        let (_, read) = lock_session(&state).reload_start(id, true).unwrap();
        save_file(&state, id, "new", None).unwrap();
        assert!(load(&state, &path, read).unwrap().is_none());
        assert_eq!(lock_session(&state).disk, b"new");
    }

    #[test]
    fn keeping_the_text_of_one_document_does_not_touch_the_next() {
        let mut session = Session::default();
        assert!(read(&mut session, Path::new("a.md"), None));
        let old = session.token;
        assert!(read(&mut session, Path::new("b.md"), None));
        session.keep_mine(old);
        assert!(!session.stale);
    }
}
