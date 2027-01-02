//! The folder session: the open folder, and the file index that the tree,
//! search and quick open read. For the rules on paths see `lib.rs`.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde::Serialize;

use crate::{document, paths};

// Error codes the UI translates: keys in windows/src/i18n.ts.
pub const NO_FOLDER: &str = "no_folder";
pub const OPEN_FOLDER_FAILED: &str = "open_folder_failed";
pub const NOT_A_READABLE_FILE: &str = "not_a_readable_file";
const OUTSIDE_FOLDER: &str = "outside_folder";
const NOT_A_FOLDER: &str = "not_a_folder";
pub(crate) const UNREADABLE_FOLDER: &str = "unreadable_folder";

/// `paths::MARKDOWN` plus plain text. The tree, search and the Open dialog
/// show `.txt`, but a link to one hands it to its app (`paths::link_action`).
pub const READABLE: [&str; 3] = ["md", "markdown", "txt"];

const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_HITS_PER_FILE: usize = 100;
/// Matches kept for one search.
const MAX_HITS: usize = 1000;
const MAX_HIT_LINE: usize = 240;
/// Characters of a long line shown before the match. A row of the narrow result
/// list shows only the first few dozen.
const BEFORE_HIT: usize = 20;
const MAX_RECENT: usize = 10;

/// Every search in the process gets a new number, so a result from a closed
/// folder can never be taken for one from the folder opened after it.
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);
/// Every opened folder gets a new id, so a slow read of a replaced folder can
/// be told apart from the folder that replaced it.
static NEXT_WORKSPACE: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Relative to the root, `/` separators.
    pub path: String,
    pub name: String,
    pub dir: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub line: usize,
    pub text: String,
    /// How many matches start on this line. `text` may show only some of them.
    pub matches: usize,
}

/// The open folder. Lives in `Session` next to the document; opening another
/// folder replaces it and cancels its running search. The generation methods
/// are called while holding the session lock, so two callers cannot race the
/// pair of load and store inside `next_generation`.
pub struct Workspace {
    root: PathBuf,
    id: u64,
    /// The search the UI wants now. A running search stops once this moves.
    generation: Arc<AtomicU64>,
}

impl Workspace {
    pub fn open(root: PathBuf) -> std::io::Result<Self> {
        let root = dunce::canonicalize(root)?;
        if !root.is_dir() {
            return Err(std::io::ErrorKind::NotADirectory.into());
        }
        Ok(Self {
            root,
            id: NEXT_WORKSPACE.fetch_add(1, Ordering::SeqCst),
            generation: Arc::new(AtomicU64::new(0)),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn id(&self) -> u64 {
        self.id
    }

    pub fn generation_handle(&self) -> Arc<AtomicU64> {
        Arc::clone(&self.generation)
    }

    /// Cancels the running search and returns the generation of the next one.
    pub fn next_generation(&self) -> u64 {
        let next = NEXT_GENERATION.fetch_add(1, Ordering::SeqCst);
        self.generation.store(next, Ordering::SeqCst);
        next
    }

    pub fn cancel(&self) {
        self.next_generation();
    }
}

pub(crate) fn is_readable(path: &Path) -> bool {
    paths::has_extension(path, &READABLE)
}

/// `relative` resolved inside `root` and limited to what the app can show.
pub fn readable_in(root: &Path, relative: &str) -> Option<PathBuf> {
    let path = paths::resolve_in_base(root, relative)?;
    (path.is_file() && is_readable(&path)).then_some(path)
}

/// One directory level for the tree. `relative` is "" for the root. The entries
/// are named below `relative` even where a link leads elsewhere in the folder,
/// so each row of the tree has a path of its own.
pub fn children(root: &Path, relative: &str) -> Result<Vec<Entry>, String> {
    let (dir, folder) = if relative.is_empty() {
        (root.to_path_buf(), String::new())
    } else {
        paths::resolve_in_base(root, relative)
            .zip(paths::safe_components(relative))
            .map(|(dir, parts)| (dir, parts.join("/")))
            .ok_or_else(|| OUTSIDE_FOLDER.to_string())?
    };
    if !dir.is_dir() {
        return Err(NOT_A_FOLDER.into());
    }
    let mut out = Vec::new();
    let entries = std::fs::read_dir(&dir).map_err(|_| UNREADABLE_FOLDER.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if let Some(found) = entry_for(root, &folder, &path, &meta) {
            out.push(found);
        }
    }
    out.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

/// Every readable file below `root`, for quick open. Stops when `cancelled`
/// says the folder was replaced.
pub fn files(root: &Path, cancelled: &dyn Fn() -> bool) -> Vec<Entry> {
    let Ok(root) = dunce::canonicalize(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    // Real folders first, so one that a link also leads to keeps its own name,
    // the one the tree shows. A link is followed only to what is still unseen.
    // Of two links to one folder, the first one read gives the name.
    let mut links = std::collections::VecDeque::from([(root.clone(), String::new())]);
    while let Some((dir, folder)) = links.pop_front() {
        walk(
            &root, &dir, &folder, &mut seen, &mut links, cancelled, &mut out,
        );
    }
    out.sort_by_key(|entry| entry.path.to_lowercase());
    out
}

/// Walks the readable files under `root`, reporting matching lines in batches
/// per file. Stops when `cancelled` says the UI moved on, or at the hit cap.
/// Returns (hits reported, whether any were left out).
pub fn find_hits(
    root: &Path,
    query: &str,
    cancelled: &dyn Fn() -> bool,
    mut emit: impl FnMut(Vec<Hit>),
) -> (usize, bool) {
    let query = fold(query);
    let words: Vec<&str> = query.split_whitespace().collect();
    let entries = files(root, cancelled);
    if cancelled() {
        return (0, true);
    }
    let mut total = 0;
    let mut capped = false;
    for entry in entries {
        if cancelled() {
            return (total, true);
        }
        // The containment guard again: a junction can lead out of the folder.
        let Some(path) = readable_in(root, &entry.path) else {
            continue;
        };
        let Ok(file) = std::fs::File::open(&path) else {
            continue;
        };
        let mut bytes = Vec::new();
        // One byte over the cap tells an oversized file apart from a full one.
        if file
            .take(MAX_SEARCH_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .is_err()
        {
            continue;
        }
        if bytes.len() as u64 > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        // A NUL byte early in the file means it is not text worth searching.
        if bytes.iter().take(8192).any(|b| *b == 0) {
            continue;
        }
        let Ok((text, _)) = document::decode(&bytes) else {
            continue;
        };
        let mut hits = Vec::new();
        // Use the same normalized line endings as the editor.
        let lines = document::split_lines(&text);
        // Searched as one text, as a match can go on to the next line.
        let mut folded = String::with_capacity(text.len());
        let mut starts = Vec::with_capacity(lines.len());
        for (line, ending) in &lines {
            starts.push(folded.len());
            folded.push_str(&fold(line));
            folded.push_str(ending);
        }
        let mut from = 0;
        while let Some((at, end)) = find_words(&folded, &words, from) {
            from = end;
            let index = starts.partition_point(|&start| start <= at) - 1;
            if let Some(hit) = hits
                .last_mut()
                .filter(|hit: &&mut Hit| hit.line == index + 1)
            {
                hit.matches += 1;
                continue;
            }
            if hits.len() == MAX_HITS_PER_FILE {
                capped = true;
                break;
            }
            hits.push(Hit {
                path: entry.path.clone(),
                line: index + 1,
                text: clip(lines[index].0, at - starts[index]),
                matches: 1,
            });
        }
        // With the list full, one more match is looked for: only then is it cut.
        capped |= total + hits.len() > MAX_HITS;
        hits.truncate(MAX_HITS - total);
        if !hits.is_empty() {
            total += hits.len();
            emit(hits);
        }
        if capped && total == MAX_HITS {
            break;
        }
    }
    (total, capped)
}

/// The start and end of the first match of `words` at or after `from`. As the Mac's
/// `EditorSearchController.expression`: between two words is whitespace with at most one "\n".
fn find_words(text: &str, words: &[&str], mut from: usize) -> Option<(usize, usize)> {
    let (first, others) = words.split_first()?;
    while let Some(start) = text[from..].find(first).map(|at| from + at) {
        let end = others.iter().try_fold(start + first.len(), |end, word| {
            let next = text[end..].trim_start();
            let space = &text[end..text.len() - next.len()];
            (!space.is_empty() && space.matches('\n').count() <= 1 && next.starts_with(word))
                .then(|| text.len() - next.len() + word.len())
        });
        if let Some(end) = end {
            return Some((start, end));
        }
        from = start + first.chars().next()?.len_utf8();
    }
    None
}

// Match a single character as the editor does. Expanding İ to i and a
// combining dot makes a search for plain i find half a character.
fn folded_char(c: char) -> char {
    match c {
        'ς' => 'σ',
        'İ' => c,
        _ => c.to_lowercase().next().unwrap_or(c),
    }
}

fn fold(text: &str) -> String {
    text.chars().map(folded_char).collect()
}

/// The part of `line` a result shows. The match is at byte `at` of the folded line.
fn clip(line: &str, at: usize) -> String {
    let trimmed = line.trim();
    if trimmed.chars().count() <= MAX_HIT_LINE {
        return trimmed.to_string();
    }
    let mut folded = 0;
    let before = line.chars().take_while(|c| {
        folded += folded_char(*c).len_utf8();
        folded <= at
    });
    let indent = line.chars().take_while(|c| c.is_whitespace()).count();
    let start = before.count().saturating_sub(indent + BEFORE_HIT);
    let mut shown = String::from(if start > 0 { "…" } else { "" });
    let room = MAX_HIT_LINE - shown.chars().count();
    let mut rest = trimmed.chars().skip(start);
    if rest.clone().count() <= room {
        shown.extend(rest);
    } else {
        shown.extend(rest.by_ref().take(room - 1));
        shown.push('…');
    }
    shown
}

pub fn remember(list: &mut Vec<PathBuf>, root: &Path) {
    list.retain(|path| path != root);
    list.insert(0, root.to_path_buf());
    list.truncate(MAX_RECENT);
}

/// What `workspaces.json` holds: a plain array of paths. An empty first one says
/// that the last folder was closed; a version that does not know this skips it.
#[derive(Default)]
pub struct History {
    /// Folders opened before, most recent first.
    pub recent: Vec<PathBuf>,
    /// The last folder was closed, so a launch does not open it again.
    pub closed: bool,
}

/// Reads the remembered folders, dropping the ones that were deleted or moved.
/// One on a drive that is not there now stays. So does one on a share, without a
/// look, as that can stall for seconds when it is offline, and sends credentials.
/// A missing or broken file is an empty list, not an error.
pub fn load_history(file: &Path) -> History {
    let Ok(text) = std::fs::read_to_string(file) else {
        return History::default();
    };
    let Ok(paths) = serde_json::from_str::<Vec<PathBuf>>(&text) else {
        return History::default();
    };
    let closed = paths
        .first()
        .is_some_and(|path| path.as_os_str().is_empty());
    let mut out: Vec<PathBuf> = Vec::new();
    for path in paths {
        let found = if paths::is_network_target(&path) {
            Some(path)
        } else {
            match dunce::canonicalize(&path) {
                Ok(path) => Some(path).filter(|path| path.is_dir()),
                Err(_) => Some(path).filter(|path| path.parent().is_some_and(|up| !up.is_dir())),
            }
        };
        out.extend(found.filter(|path| !out.contains(path)));
        if out.len() == MAX_RECENT {
            break;
        }
    }
    History {
        recent: out,
        closed,
    }
}

/// Writes down that `open` is the open folder, or that none is. Every window
/// writes this file, so the list there comes first and `recent`, this window's
/// own, only adds what is missing.
pub fn update_history(file: &Path, open: Option<&Path>, recent: &[PathBuf]) {
    let mut list = load_history(file).recent;
    for path in recent {
        if !list.contains(path) {
            list.push(path.clone());
        }
    }
    if let Some(root) = open {
        remember(&mut list, root);
    }
    list.truncate(MAX_RECENT);
    save_history(file, &list, open.is_none());
}

/// Writes the list; a failure only costs the next launch's restore. The write
/// goes through a temp file, so a crash mid-write cannot lose the old list.
pub fn save_history(file: &Path, list: &[PathBuf], closed: bool) {
    let Some(folder) = file.parent() else { return };
    let _ = std::fs::create_dir_all(folder);
    let mark = closed.then(PathBuf::new);
    let lines: Vec<&PathBuf> = mark.iter().chain(list).collect();
    let Ok(text) = serde_json::to_string_pretty(&lines) else {
        return;
    };
    // A name of its own: another window may be writing too.
    let Ok(mut temp) = tempfile::NamedTempFile::new_in(folder) else {
        return;
    };
    if temp.write_all(text.as_bytes()).is_ok() {
        let _ = temp.persist(file);
    }
}

/// Adds `dir`'s visible entries to `out`, descending into folders. `folder` is
/// `dir` relative to the root. `seen` holds canonical folders, so a junction
/// pointing back up cannot loop, and a folder resolving outside `root` is never
/// entered. A linked folder below `dir` is not entered but added to `links`, for
/// the caller to walk once every real folder has been.
fn walk(
    root: &Path,
    dir: &Path,
    folder: &str,
    seen: &mut HashSet<PathBuf>,
    links: &mut std::collections::VecDeque<(PathBuf, String)>,
    cancelled: &dyn Fn() -> bool,
    out: &mut Vec<Entry>,
) {
    if cancelled() {
        return;
    }
    let Some(canonical) = paths::canonical_inside(root, dir) else {
        return;
    };
    if !seen.insert(canonical) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if cancelled() {
            return;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        let Some(found) = entry_for(root, folder, &path, &meta) else {
            continue;
        };
        if found.dir && meta.file_type().is_symlink() {
            links.push_back((path, found.path));
        } else if found.dir {
            walk(root, &path, &found.path, seen, links, cancelled, out);
        } else {
            out.push(found);
        }
    }
}

/// The entry for `path`, which lies in `folder` (relative to the root).
fn entry_for(root: &Path, folder: &str, path: &Path, meta: &std::fs::Metadata) -> Option<Entry> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    // Dot names cover .git and the like on every platform; the attribute is
    // what Explorer hides on Windows. A name the open path would refuse (a
    // device name, a trailing dot, a link to another kind of file) is not
    // listed either, so clicking never fails.
    if name.starts_with('.') || is_hidden(meta) || paths::safe_components(&name).is_none() {
        return None;
    }
    let target = if meta.file_type().is_symlink() {
        // Refuses a link to a share before following it: that would reach out to
        // it, which can stall for seconds and sends the user's credentials.
        paths::canonical_inside(root, path)?
    } else {
        path.to_path_buf()
    };
    let meta = std::fs::metadata(path).ok()?;
    let readable = meta.is_file() && is_readable(path) && is_readable(&target);
    (meta.is_dir() || readable).then(|| Entry {
        path: if folder.is_empty() {
            name.clone()
        } else {
            format!("{folder}/{name}")
        },
        name,
        dir: meta.is_dir(),
    })
}

/// `path` below `root` as the tree names it, or `None` when it is not below it.
pub(crate) fn relative(root: &Path, path: &Path) -> Option<String> {
    let parts: Vec<_> = path
        .strip_prefix(root)
        .ok()?
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect();
    Some(parts.join("/"))
}

#[cfg(windows)]
fn is_hidden(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
    meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
}

#[cfg(not(windows))]
fn is_hidden(_: &std::fs::Metadata) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    use crate::paths::tests::junction;
    use std::fs;

    /// A root with nested, hidden, binary, oversized and unreadable files.
    fn fixture() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        let at = |name: &str| root.path().join(name);
        fs::create_dir_all(at("sub/deep")).unwrap();
        fs::create_dir_all(at(".hidden")).unwrap();
        fs::create_dir_all(at(".git")).unwrap();
        // A folder named like a readable file: listing must not offer it.
        fs::create_dir_all(at("notes.md")).unwrap();
        fs::write(at("a.md"), "first\nneedle here\nlast\n").unwrap();
        fs::write(at("sub/b.txt"), "nothing\n").unwrap();
        fs::write(at("sub/deep/c.md"), "x\n\nneedle again\n").unwrap();
        fs::write(at(".hidden/d.md"), "needle hidden\n").unwrap();
        fs::write(at(".git/e.md"), "needle git\n").unwrap();
        fs::write(at("img.png"), [0x89, b'P', b'N', b'G']).unwrap();
        fs::write(at("binary.md"), b"needle\0binary").unwrap();
        let mut big = vec![b'x'; MAX_SEARCH_FILE_BYTES as usize + 1];
        big[..6].copy_from_slice(b"needle");
        fs::write(at("big.md"), big).unwrap();
        root
    }

    fn hits_in(root: &Path, query: &str) -> Vec<Hit> {
        let mut hits = Vec::new();
        find_hits(root, query, &|| false, |batch| hits.extend(batch));
        hits
    }

    fn paths_of(list: Vec<Entry>) -> Vec<String> {
        list.into_iter().map(|entry| entry.path).collect()
    }

    #[test]
    fn children_list_one_visible_level() {
        let root = fixture();
        // Workspace::open canonicalizes the root; on macOS the temp dir is under a link.
        let base = dunce::canonicalize(root.path()).unwrap();
        let names: Vec<_> = children(&base, "")
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        // Folders first, then files; hidden folders and unreadable files are out.
        assert_eq!(names, ["notes.md", "sub", "a.md", "big.md", "binary.md"]);
        assert_eq!(
            paths_of(children(&base, "sub").unwrap()),
            ["sub/deep", "sub/b.txt"]
        );
    }

    #[test]
    fn files_past_260_characters_are_listed_opened_and_searched() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let deep = ["d".repeat(100), "e".repeat(100), "f".repeat(100)].join("/");
        fs::create_dir_all(root.join(&deep)).unwrap();
        let file = format!("{deep}/a.md");
        fs::write(root.join(&file), "needle").unwrap();
        let only = std::slice::from_ref(&file);
        assert_eq!(paths_of(children(&root, &deep).unwrap()), only);
        assert_eq!(paths_of(files(&root, &|| false)), only);
        assert!(readable_in(&root, &file).is_some());
        assert_eq!(find_hits(&root, "needle", &|| false, |_| {}), (1, false));
    }

    #[cfg(windows)]
    #[test]
    fn what_is_inside_a_linked_folder_is_listed_under_the_link() {
        let dir = fixture();
        let root = dunce::canonicalize(dir.path()).unwrap();
        junction(&root.join("link"), &root.join("sub"));
        // One that leads back up must not list itself again under the same path.
        junction(&root.join("sub").join("loop"), &root);
        let paths = |folder: &str| paths_of(children(&root, folder).unwrap());
        assert_eq!(paths("sub"), ["sub/deep", "sub/loop", "sub/b.txt"]);
        assert_eq!(paths("link"), ["link/deep", "link/loop", "link/b.txt"]);
        assert_eq!(paths("link/deep"), ["link/deep/c.md"]);
        assert!(paths("sub/loop").contains(&"sub/loop/sub".to_string()));
        assert_eq!(
            paths("sub/loop/sub"),
            [
                "sub/loop/sub/deep",
                "sub/loop/sub/loop",
                "sub/loop/sub/b.txt"
            ]
        );
        // The names stay usable, and a detour does not change them.
        assert!(readable_in(&root, "link/deep/c.md").is_some());
        assert_eq!(paths(r"sub/../link\deep/"), ["link/deep/c.md"]);
    }

    #[test]
    fn a_link_is_listed_only_when_what_it_leads_to_can_be_opened() {
        let dir = fixture();
        let root = dunce::canonicalize(dir.path()).unwrap();
        for (target, link) in [("img.png", "image.md"), ("a.md", "alias.md")] {
            #[cfg(unix)]
            let made = std::os::unix::fs::symlink(root.join(target), root.join(link));
            #[cfg(windows)]
            let made = std::os::windows::fs::symlink_file(root.join(target), root.join(link));
            if let Err(error) = made {
                // Windows lets only an administrator or Developer Mode make one.
                assert!(std::env::var_os("CI").is_none(), "no link on CI: {error}");
                eprintln!("skipped: {error}");
                return;
            }
        }
        for list in [children(&root, "").unwrap(), files(&root, &|| false)] {
            let names: Vec<_> = list.iter().map(|e| e.name.as_str()).collect();
            assert!(names.contains(&"alias.md"), "{names:?}");
            assert!(!names.contains(&"image.md"), "{names:?}");
        }
    }

    #[test]
    fn children_refuse_paths_outside_the_root() {
        let root = fixture();
        for raw in ["..", "../x", r"C:\Windows", "a.md/../../x"] {
            assert!(children(root.path(), raw).is_err(), "{raw:?}");
        }
        assert!(children(root.path(), "missing").is_err());
    }

    #[test]
    fn files_cover_the_tree_and_skip_what_is_hidden_or_unreadable() {
        let root = fixture();
        let paths = paths_of(files(root.path(), &|| false));
        assert_eq!(
            paths,
            ["a.md", "big.md", "binary.md", "sub/b.txt", "sub/deep/c.md"]
        );
    }

    #[test]
    fn everything_a_link_opens_as_a_document_is_readable() {
        assert!(paths::MARKDOWN.iter().all(|ext| READABLE.contains(ext)));
        assert!(is_readable(Path::new("NOTES.MD")) && is_readable(Path::new("a.txt")));
        assert!(!is_readable(Path::new("a.png")) && !is_readable(Path::new("md")));
    }

    #[test]
    fn readable_in_is_containment_plus_extension() {
        let root = fixture();
        assert!(readable_in(root.path(), "sub/deep/c.md").is_some());
        assert!(readable_in(root.path(), "img.png").is_none());
        assert!(readable_in(root.path(), "../outside.md").is_none());
        assert!(readable_in(root.path(), "sub").is_none());
        // A directory named like a readable file is not one.
        assert!(readable_in(root.path(), "notes.md").is_none());
    }

    #[test]
    fn find_hits_reports_lines_and_skips_what_is_not_text() {
        let root = fixture();
        let mut hits = Vec::new();
        let (count, stopped) = find_hits(root.path(), "needle", &|| false, |batch| {
            assert!(!batch.is_empty());
            hits.extend(batch)
        });
        assert!(!stopped);
        let found: Vec<_> = hits.iter().map(|h| (h.path.as_str(), h.line)).collect();
        // big.md is over the size cap, binary.md holds a NUL, hidden folders are skipped.
        assert_eq!(found, [("a.md", 2), ("sub/deep/c.md", 3)]);
        assert_eq!(count, 2);
    }

    #[test]
    fn find_hits_says_when_a_file_has_more_hits_than_are_listed() {
        for (lines, more) in [(MAX_HITS_PER_FILE, false), (MAX_HITS_PER_FILE + 1, true)] {
            let root = tempfile::tempdir().unwrap();
            fs::write(root.path().join("a.md"), "needle\n".repeat(lines)).unwrap();
            let (count, truncated) = find_hits(root.path(), "needle", &|| false, |_| {});
            assert_eq!(
                (count, truncated),
                (MAX_HITS_PER_FILE, more),
                "{lines} lines"
            );
        }
    }

    #[test]
    fn a_line_is_listed_once_and_says_how_many_matches_it_holds() {
        let root = tempfile::tempdir().unwrap();
        let counted = |text: &str, query: &str| {
            fs::write(root.path().join("a.md"), text).unwrap();
            let hits = hits_in(root.path(), query);
            hits.iter().map(|h| (h.line, h.matches)).collect::<Vec<_>>()
        };
        assert_eq!(counted("foo foo foo\nbar\nfoo\n", "foo"), [(1, 3), (3, 1)]);
        // A match belongs to the line it starts on.
        assert_eq!(counted("a b a\nb a b\n", "a b"), [(1, 2), (2, 1)]);
        // The cap is on lines: all of the last one counts, and nothing after it.
        let lines = "foo foo\n".repeat(MAX_HITS_PER_FILE + 1);
        assert_eq!(
            counted(&lines, "foo"),
            (1..=MAX_HITS_PER_FILE)
                .map(|line| (line, 2))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn find_hits_counts_lines_as_the_editor_does() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("cr.md"), "# a\r\rb\r\rneedle\r").unwrap();
        fs::write(root.path().join("mixed.md"), "a\rb\r\nneedle\nz\n").unwrap();
        let hits = hits_in(root.path(), "needle");
        let found: Vec<_> = hits.iter().map(|h| (h.path.as_str(), h.line)).collect();
        assert_eq!(found, [("cr.md", 5), ("mixed.md", 3)]);
    }

    /// FolderSearchTests runs the same cases on the Mac.
    #[test]
    fn find_hits_agrees_with_the_shared_cases() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../shared/fixtures/folder-search.json"))
                .unwrap();
        let cases = cases["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let root = tempfile::tempdir().unwrap();
            let bytes = if let Some(text) = case["text"].as_str() {
                text.as_bytes().to_vec()
            } else {
                serde_json::from_value::<Vec<u8>>(case["bytes"].clone()).unwrap()
            };
            fs::write(root.path().join("a.md"), bytes).unwrap();
            let lines: Vec<_> = hits_in(root.path(), case["query"].as_str().unwrap())
                .iter()
                .map(|hit| hit.line as u64)
                .collect();
            let expected: Vec<_> = case["lines"]
                .as_array()
                .unwrap()
                .iter()
                .map(|line| line.as_u64().unwrap())
                .collect();
            assert_eq!(lines, expected, "{}", case["name"]);
        }
    }

    #[test]
    fn dotted_i_is_distinct_from_plain_i_in_the_editor() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("a.md"), "İ\nI\nx").unwrap();
        assert_eq!(
            hits_in(root.path(), "i")
                .iter()
                .map(|h| h.line)
                .collect::<Vec<_>>(),
            [2]
        );
        assert_eq!(hits_in(root.path(), "İ")[0].line, 1);
    }

    #[test]
    fn find_hits_takes_every_sigma_for_the_same_letter() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("a.md"), "οδός\nΟΔΌΣ\nοδόσημο\nΟΔΌΣΗΜΟ\n").unwrap();
        for query in ["ΟΔΌΣ", "οδός", "οδόσ"] {
            let found = find_hits(root.path(), query, &|| false, |_| {});
            assert_eq!(found, (4, false), "{query}");
        }
    }

    #[test]
    fn find_hits_stops_when_the_ui_moved_on() {
        let root = fixture();
        let batches = std::cell::Cell::new(0);
        let (_, stopped) = find_hits(root.path(), "needle", &|| batches.get() > 0, |_| {
            batches.set(batches.get() + 1)
        });
        assert!(stopped);
        assert_eq!(batches.get(), 1);
    }

    #[test]
    fn search_caps_hits_per_file_and_in_total() {
        let root = tempfile::tempdir().unwrap();
        // Ten files just under a full batch, then one that would overflow the
        // total cap: the last batch must be cut, not emitted whole.
        for file in 0..10 {
            let text: String = (0..99)
                .map(|line| format!("needle {file}-{line}\n"))
                .collect();
            fs::write(root.path().join(format!("f{file}.md")), text).unwrap();
        }
        let text: String = (0..150)
            .map(|line| format!("needle last-{line}\n"))
            .collect();
        fs::write(root.path().join("last.md"), text).unwrap();
        let mut total = 0;
        let (count, stopped) = find_hits(root.path(), "needle", &|| false, |batch| {
            assert!(batch.len() <= MAX_HITS_PER_FILE);
            total += batch.len();
        });
        assert!(stopped, "the total cap should end the search");
        assert_eq!(count, MAX_HITS);
        assert_eq!(total, MAX_HITS);
    }

    #[test]
    fn a_search_that_ends_exactly_at_the_cap_left_nothing_out() {
        let root = tempfile::tempdir().unwrap();
        let write = |name: &str, lines: usize| {
            fs::write(root.path().join(name), "needle\n".repeat(lines)).unwrap()
        };
        let search = || {
            let mut batches = Vec::new();
            let end = find_hits(root.path(), "needle", &|| false, |hits| {
                batches.push(hits.len())
            });
            (end, batches)
        };
        let full = vec![MAX_HITS_PER_FILE; MAX_HITS / MAX_HITS_PER_FILE];
        for file in 0..full.len() {
            write(&format!("f{file}.md"), MAX_HITS_PER_FILE);
        }
        fs::write(root.path().join("last.md"), "nothing\n").unwrap();
        assert_eq!(search(), ((MAX_HITS, false), full.clone()));
        write("last.md", 1);
        assert_eq!(search(), ((MAX_HITS, true), full));
    }

    #[test]
    fn a_match_far_into_a_long_line_is_in_the_text_shown() {
        let clipped = |line: String| {
            let root = tempfile::tempdir().unwrap();
            fs::write(root.path().join("long.md"), line).unwrap();
            let mut hits = hits_in(root.path(), "Needle");
            assert_eq!(hits.len(), 1);
            hits.remove(0).text
        };
        let (before, after) = ("x".repeat(600), "y".repeat(400));
        let near = format!("…{}neEdle", "x".repeat(20));
        assert_eq!(clipped(format!("{before}neEdle")), near);
        assert_eq!(clipped(format!("  \t{before}neEdle ")), near);
        let middle = clipped(format!("{before}neEdle{after}"));
        assert!(
            middle.starts_with(&near) && middle.ends_with("y…"),
            "{middle}"
        );
        assert_eq!(middle.chars().count(), MAX_HIT_LINE);
        // Lowercasing makes these letters longer, which must not move the cut.
        assert_eq!(
            clipped(format!("{}neEdle", "İ".repeat(600))),
            format!("…{}neEdle", "İ".repeat(20))
        );
        let start = clipped(format!("neEdle{after}"));
        assert!(
            start.starts_with("neEdle") && start.ends_with('…'),
            "{start}"
        );
        assert_eq!(start.chars().count(), MAX_HIT_LINE);
        // A line that fits is shown whole.
        let short = format!("{}neEdle", "x".repeat(200));
        assert_eq!(clipped(short.clone()), short);
    }

    #[test]
    fn a_file_exactly_at_the_size_cap_is_searched() {
        let root = tempfile::tempdir().unwrap();
        let mut exact = vec![b'x'; MAX_SEARCH_FILE_BYTES as usize];
        exact[..6].copy_from_slice(b"needle");
        fs::write(root.path().join("exact.md"), exact).unwrap();
        let mut over = vec![b'x'; MAX_SEARCH_FILE_BYTES as usize + 1];
        over[..6].copy_from_slice(b"needle");
        fs::write(root.path().join("over.md"), over).unwrap();
        let hits = hits_in(root.path(), "needle");
        let paths: Vec<_> = hits.into_iter().map(|h| h.path).collect();
        assert_eq!(paths, ["exact.md"]);
    }

    #[test]
    fn a_cancelled_walk_reports_nothing() {
        let root = fixture();
        let calls = std::cell::Cell::new(0);
        let cancelled = || {
            calls.set(calls.get() + 1);
            calls.get() > 1
        };
        let mut batches = 0;
        let (count, stopped) = find_hits(root.path(), "needle", &cancelled, |_| batches += 1);
        assert!(stopped);
        assert_eq!(count, 0);
        assert_eq!(batches, 0);
    }

    #[cfg(windows)]
    #[test]
    fn the_hidden_attribute_hides_a_file() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("secret.md");
        fs::write(&path, "needle").unwrap();
        let status = std::process::Command::new("attrib")
            .arg("+h")
            .arg(&path)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(files(root.path(), &|| false).is_empty());
    }

    #[test]
    fn a_new_generation_cancels_the_old_one() {
        let root = fixture();
        let workspace = Workspace::open(root.path().to_path_buf()).unwrap();
        let handle = workspace.generation_handle();
        let first = workspace.next_generation();
        assert_eq!(handle.load(Ordering::SeqCst), first);
        workspace.cancel();
        assert_ne!(handle.load(Ordering::SeqCst), first);
        let second = workspace.next_generation();
        assert_ne!(first, second);
        assert_eq!(handle.load(Ordering::SeqCst), second);
        let other = Workspace::open(root.path().to_path_buf()).unwrap();
        assert_ne!(workspace.id(), other.id());
    }

    #[test]
    fn recent_folders_are_deduped_capped_and_rechecked() {
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("history.json");
        let make = |name: &str| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(&path).unwrap();
            dunce::canonicalize(&path).unwrap()
        };
        let (a, b) = (make("a"), make("b"));
        let mut list = Vec::new();
        remember(&mut list, &a);
        remember(&mut list, &b);
        remember(&mut list, &a);
        assert_eq!(list, [a.clone(), b.clone()]);
        save_history(&history, &list, false);
        assert_eq!(load_history(&history).recent, [a.clone(), b.clone()]);
        // A file is not a folder, and a duplicate entry collapses.
        std::fs::write(dir.path().join("plain.md"), "x").unwrap();
        save_history(
            &history,
            &[a.clone(), b.clone(), a.clone(), dir.path().join("plain.md")],
            false,
        );
        assert_eq!(load_history(&history).recent, [a.clone(), b.clone()]);
        // A folder that is gone is dropped when the list is read.
        std::fs::remove_dir_all(&b).unwrap();
        assert_eq!(load_history(&history).recent, [a]);
        assert!(load_history(&dir.path().join("none.json"))
            .recent
            .is_empty());
        std::fs::write(dir.path().join("broken.json"), "not json").unwrap();
        assert!(load_history(&dir.path().join("broken.json"))
            .recent
            .is_empty());
    }

    #[test]
    fn a_folder_on_a_share_is_remembered_without_looking_for_it() {
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("history.json");
        let local = dunce::canonicalize(dir.path()).unwrap();
        // How a mapped drive and \\wsl.localhost resolve, and a share typed by hand.
        let shares = [r"\\?\UNC\no-such-host\docs", r"\\no-such-host\notes"];
        let list = [shares[0].into(), local, shares[1].into(), shares[0].into()];
        save_history(&history, &list, false);
        assert_eq!(load_history(&history).recent, list[..3]);
    }

    #[test]
    fn a_closed_folder_is_written_so_that_older_versions_still_read_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let history = dir.path().join("history.json");
        let folder = dunce::canonicalize(dir.path()).unwrap();
        for closed in [true, false] {
            save_history(&history, std::slice::from_ref(&folder), closed);
            let read = load_history(&history);
            assert_eq!((read.recent, read.closed), (vec![folder.clone()], closed));
            // An older version reads an array of paths and skips those it cannot find.
            let text = fs::read_to_string(&history).unwrap();
            let paths: Vec<PathBuf> = serde_json::from_str(&text).unwrap();
            let found: Vec<_> = paths.iter().filter(|p| p.exists()).collect();
            assert_eq!(found, [&folder]);
        }
        // What an older version wrote.
        fs::write(&history, serde_json::to_string(&[&folder]).unwrap()).unwrap();
        let read = load_history(&history);
        assert_eq!((read.recent, read.closed), (vec![folder], false));
    }

    #[test]
    fn recent_folders_stop_at_the_cap() {
        let mut list = Vec::new();
        for i in 0..MAX_RECENT + 3 {
            remember(&mut list, Path::new(&format!("f{i}")));
        }
        assert_eq!(list.len(), MAX_RECENT);
        assert!(list[0].ends_with(format!("f{}", MAX_RECENT + 2)));
    }

    #[test]
    fn a_file_is_not_a_folder() {
        let root = fixture();
        assert!(Workspace::open(root.path().join("a.md")).is_err());
    }

    #[test]
    fn a_cancelled_file_walk_stops() {
        let root = fixture();
        assert!(files(root.path(), &|| true).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn junctions_outside_are_skipped_and_loops_end() {
        let root = fixture();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.md"), "needle secret\n").unwrap();
        junction(&root.path().join("out"), outside.path());
        junction(&root.path().join("loop"), root.path());
        let paths = paths_of(files(root.path(), &|| false));
        assert!(!paths.iter().any(|p| p.starts_with("out/")), "{paths:?}");
        assert!(
            !children(root.path(), "")
                .unwrap()
                .iter()
                .any(|e| e.name == "out"),
            "the tree offered a junction out of the folder"
        );
        let hits = hits_in(root.path(), "secret");
        assert!(hits.is_empty(), "{hits:?}");
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_also_reached_through_a_link_is_listed_under_its_own_name() {
        let dir = fixture();
        let root = dunce::canonicalize(dir.path()).unwrap();
        // Both links sort, and are read, before "sub" itself.
        junction(&root.join("latest"), &root.join("sub"));
        fs::create_dir_all(root.join("early")).unwrap();
        junction(
            &root.join("early").join("alias"),
            &root.join("sub").join("deep"),
        );
        let listed: Vec<_> = files(&root, &|| false)
            .into_iter()
            .map(|entry| entry.path)
            .filter(|path| path.ends_with("b.txt") || path.ends_with("c.md"))
            .collect();
        assert_eq!(listed, ["sub/b.txt", "sub/deep/c.md"]);
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_reached_only_through_links_is_still_listed_once() {
        let dir = fixture();
        let outside_tree = dunce::canonicalize(dir.path()).unwrap();
        let root = outside_tree.join("sub");
        // "deep" is hidden from the walk by name, so only the link leads to it.
        fs::rename(root.join("deep"), root.join(".deep")).unwrap();
        junction(&root.join("one"), &root.join(".deep"));
        junction(&root.join("two"), &root.join(".deep"));
        assert_eq!(paths_of(files(&root, &|| false)), ["b.txt", "one/c.md"]);
    }

    #[cfg(windows)]
    #[test]
    fn a_link_to_a_share_is_not_listed() {
        let dir = fixture();
        // Canonical, as `Workspace::open` makes it: a temp path may be an 8.3 short name.
        let root = dunce::canonicalize(dir.path()).unwrap();
        junction(&root.join("inner"), &root.join("sub"));
        // Spelled like a way to a share, but it leads back into the folder.
        let target = format!(r"\\?\GLOBALROOT\??\{}", root.join("sub").display());
        std::os::windows::fs::symlink_dir(target, root.join("share")).unwrap();
        let listed = |name: &str| {
            let meta = fs::symlink_metadata(root.join(name)).unwrap();
            entry_for(&root, "", &root.join(name), &meta).is_some()
        };
        assert!(listed("inner"), "an ordinary link inside the folder");
        assert!(!listed("share"));
    }

    #[test]
    fn a_recent_folder_stays_while_its_drive_is_away_but_not_once_it_is_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(dir.path()).unwrap();
        let history = base.join("history.json");
        let (drive, away, here) = (base.join("usb"), base.join("away"), base.join("here"));
        let (notes, deleted) = (drive.join("notes"), here.join("deleted"));
        fs::create_dir_all(&notes).unwrap();
        fs::create_dir_all(&deleted).unwrap();
        save_history(&history, &[notes.clone(), deleted.clone()], false);
        fs::rename(&drive, &away).unwrap();
        fs::remove_dir(&deleted).unwrap();
        update_history(&history, Some(&here), &[]);
        fs::rename(&away, &drive).unwrap();
        assert_eq!(load_history(&history).recent, [here, notes]);
    }
}
