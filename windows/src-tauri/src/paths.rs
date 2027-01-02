//! Which local files a document may reach. The Windows counterpart of
//! `LocalFileContainment.swift`, plus the rules macOS does not need: UNC,
//! drive and device paths are refused from the text alone, before any
//! filesystem call, because merely touching `\\host\share` sends credentials.

use std::path::{Path, PathBuf};

const DEVICE_NAMES: [&str; 4] = ["con", "prn", "aux", "nul"];

fn is_device_name(component: &str) -> bool {
    let stem = component
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_lowercase();
    if DEVICE_NAMES.contains(&stem.as_str()) {
        return true;
    }
    let numbered = stem
        .strip_prefix("com")
        .or_else(|| stem.strip_prefix("lpt"));
    matches!(numbered, Some("¹" | "²" | "³"))
        || matches!(numbered, Some(n) if n.len() == 1 && n.chars().all(|c| c.is_ascii_digit()))
}

/// Splits a document-supplied relative path into safe components. `None` for
/// anything rooted, carrying a `:` (drive, stream, scheme), naming a device,
/// or climbing above its starting point. Both separators count.
pub fn safe_components(raw: &str) -> Option<Vec<String>> {
    if raw.is_empty() || raw.starts_with(['/', '\\']) || raw.contains(['\0', ':']) {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    for part in raw.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            // Windows drops trailing dots and spaces, so "setup.bat." is "setup.bat".
            _ if part.ends_with(['.', ' ']) || is_device_name(part) => return None,
            _ => parts.push(part.to_string()),
        }
    }
    (!parts.is_empty()).then_some(parts)
}

pub fn is_network_target(target: &Path) -> bool {
    // Windows ignores the case of these names. GLOBALROOT leads to every device,
    // the one for shares included.
    let text = target.to_string_lossy().replace('/', "\\").to_uppercase();
    match text.strip_prefix(r"\\?\") {
        Some(rest) => rest.starts_with(r"UNC\") || rest.starts_with(r"GLOBALROOT\"),
        None => text.starts_with(r"\\"),
    }
}

/// Reads every link on the way to `path`, those inside link targets included,
/// without following any. True as soon as `bad` matches a target, so a share is
/// refused before anything touches it. A loop or very long chain is true too.
pub(crate) fn reaches(path: &Path, bad: &dyn Fn(&Path) -> bool) -> bool {
    let mut pending: Vec<std::ffi::OsString> = path
        .components()
        .rev()
        .map(|c| c.as_os_str().to_owned())
        .collect();
    let mut walked = PathBuf::new();
    let mut hops = 0;
    while let Some(part) = pending.pop() {
        walked.push(&part);
        let Ok(target) = std::fs::read_link(&walked) else {
            continue;
        };
        hops += 1;
        if hops > 32 || bad(&target) {
            return true;
        }
        // Start over inside the target: it may pass through links of its own.
        walked.pop();
        let full = if target.is_absolute() {
            target
        } else {
            walked.join(&target)
        };
        pending.extend(full.components().rev().map(|c| c.as_os_str().to_owned()));
        walked = PathBuf::new();
    }
    false
}

/// Resolves `raw` inside `base`. The result is canonical (links and junctions
/// followed) and is `base` or below it; a missing file is `None`.
pub fn resolve_in_base(base: &Path, raw: &str) -> Option<PathBuf> {
    let base = dunce::canonicalize(base).ok()?;
    let mut candidate = base.clone();
    for part in safe_components(raw)? {
        candidate.push(part);
    }
    canonical_inside(&base, &candidate)
}

/// The one containment check: `path` resolved (links and junctions followed) when
/// it is `base` or below it, else `None`. `base` must already be canonical.
/// A link to a share is refused before anything follows it.
pub(crate) fn canonical_inside(base: &Path, path: &Path) -> Option<PathBuf> {
    if reaches(path, &is_network_target) {
        return None;
    }
    // Both as the system spells them: dunce leaves `\\?\` on a long path only, and
    // the prefix is a component like any other to `starts_with`.
    let base = std::fs::canonicalize(base).ok()?;
    let resolved = std::fs::canonicalize(path).ok()?;
    // Path::starts_with compares whole components, so "docs-evil" is not in "docs".
    resolved
        .starts_with(base)
        .then(|| dunce::simplified(&resolved).to_path_buf())
}

/// Whether `raw` names a place inside `base` where nothing is. False too when a link
/// on the way leads out, so that the answer tells nothing about what is outside.
fn is_missing_in_base(base: &Path, raw: &str) -> bool {
    let (Ok(base), Some(parts)) = (dunce::canonicalize(base), safe_components(raw)) else {
        return false;
    };
    let mut path = base.clone();
    for part in parts {
        path.push(part);
        if canonical_inside(&base, &path).is_none() {
            // Not followed: a link to a missing file is there, and may lead out.
            return std::fs::symlink_metadata(&path)
                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound);
        }
    }
    false
}

/// What a link opens as a document, and what Save As offers.
pub const MARKDOWN: [&str; 2] = ["md", "markdown"];

/// A file name for what the app keeps about `path`: a hash (FNV-1a) that stays
/// the same between versions, unlike the standard library's. Windows ignores
/// case, so the name does as well.
pub(crate) fn stable_name(path: &Path) -> String {
    let name = path.to_string_lossy().to_lowercase();
    let hash = name.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
}

/// The extension, lowercased; empty when there is none.
pub(crate) fn extension(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// Whether `path` ends in one of `extensions`, case ignored.
pub fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    extensions.contains(&extension(path).as_str())
}

/// Files a link may hand to their default application. Everything else is only
/// shown in Explorer: a `.bat`, `.lnk` or `.hta` beside a README must not run
/// because someone clicked it.
fn is_safe_to_open(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "pdf" | "txt"
    )
}

#[derive(Debug, PartialEq)]
pub enum LinkAction {
    Browser(String),
    Document {
        path: PathBuf,
        anchor: Option<String>,
    },
    Open(PathBuf),
    Reveal(PathBuf),
    /// A note that is not there, in the folder where one may be opened.
    Missing,
    Ignore,
}

fn has_scheme(href: &str) -> bool {
    match href.split_once(':') {
        Some((scheme, _)) => {
            scheme.starts_with(|c: char| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
        }
        None => false,
    }
}

pub(crate) fn decode(text: &str) -> String {
    percent_encoding::percent_decode_str(text)
        .decode_utf8_lossy()
        .into_owned()
}

/// `base` is the open document's folder.
pub fn link_action(base: Option<&Path>, href: &str) -> LinkAction {
    if has_scheme(href) {
        let lower = href.to_ascii_lowercase();
        let web = ["http://", "https://", "mailto:"]
            .iter()
            .any(|p| lower.starts_with(p));
        return if web {
            LinkAction::Browser(href.to_string())
        } else {
            LinkAction::Ignore
        };
    }
    let (target, anchor) = match href.split_once('#') {
        Some((target, anchor)) => (target, Some(decode(anchor))),
        None => (href, None),
    };
    let target = target.split('?').next().unwrap_or("");
    let Some(base) = base else {
        return LinkAction::Ignore;
    };
    // A literal "%20" in a file name keeps working: try the decoded form first.
    let decoded = decode(target);
    let Some(path) = resolve_in_base(base, &decoded).or_else(|| resolve_in_base(base, target))
    else {
        let is_note = has_extension(Path::new(&decoded), &MARKDOWN);
        return if is_note && is_missing_in_base(base, &decoded) {
            LinkAction::Missing
        } else {
            LinkAction::Ignore
        };
    };
    if path.is_dir() {
        LinkAction::Ignore
    } else if has_extension(&path, &MARKDOWN) {
        LinkAction::Document { path, anchor }
    } else if is_safe_to_open(&path) {
        LinkAction::Open(path)
    } else {
        LinkAction::Reveal(path)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::fs;

    #[cfg(windows)]
    pub(crate) fn junction(link: &Path, target: &Path) {
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
    }

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let docs = root.path().join("docs");
        fs::create_dir_all(docs.join("img")).unwrap();
        fs::create_dir_all(root.path().join("docs-evil")).unwrap();
        for name in [
            "docs/a.md",
            "docs/img/p.png",
            "docs/install.bat",
            "docs/b c.md",
            "docs-evil/s.md",
            "secret.md",
        ] {
            fs::write(root.path().join(name), "x").unwrap();
        }
        (root, docs)
    }

    #[test]
    fn contained_files_resolve() {
        let (_root, docs) = fixture();
        assert!(resolve_in_base(&docs, "img/p.png").is_some());
        assert!(resolve_in_base(&docs, r"img\p.png").is_some());
        assert!(resolve_in_base(&docs, "img/../a.md").is_some());
    }

    #[test]
    fn a_path_past_260_characters_is_held_to_the_same_check() {
        let (root, docs) = fixture();
        let deep = ["d".repeat(100), "e".repeat(100), "f".repeat(100)].join("/");
        for folder in [&docs, &root.path().join("docs-evil")] {
            fs::create_dir_all(folder.join(&deep)).unwrap();
            fs::write(folder.join(&deep).join("p.png"), "x").unwrap();
        }
        let raw = format!("{deep}/p.png");
        let found = resolve_in_base(&docs, &raw).expect("inside the folder");
        assert_eq!(fs::read(&found).unwrap(), b"x");
        // The folder itself may be that deep too.
        assert!(resolve_in_base(&docs.join(&deep), "p.png").is_some());
        assert!(resolve_in_base(&docs.join(&deep), "../p.png").is_none());
        let base = dunce::canonicalize(&docs).unwrap();
        let sibling = root.path().join("docs-evil").join(&raw);
        assert_eq!(canonical_inside(&base, &sibling), None);
    }

    #[test]
    fn canonical_inside_is_the_one_containment_check() {
        let (root, docs) = fixture();
        let base = dunce::canonicalize(&docs).unwrap();
        assert_eq!(
            canonical_inside(&base, &docs.join("img/p.png")),
            Some(base.join("img").join("p.png"))
        );
        assert_eq!(canonical_inside(&base, &base), Some(base.clone()));
        // A sibling that shares a name prefix is outside.
        assert_eq!(
            canonical_inside(&base, &root.path().join("docs-evil/s.md")),
            None
        );
        assert_eq!(canonical_inside(&base, &docs.join("none.md")), None);
    }

    #[cfg(unix)]
    #[test]
    fn canonical_inside_follows_links_and_refuses_those_leaving_base() {
        use std::os::unix::fs::symlink;
        let (root, docs) = fixture();
        let base = dunce::canonicalize(&docs).unwrap();
        symlink(root.path().join("docs-evil"), docs.join("out")).unwrap();
        symlink(docs.join("img"), docs.join("pics")).unwrap();
        symlink(docs.join("loop-b"), docs.join("loop-a")).unwrap();
        symlink(docs.join("loop-a"), docs.join("loop-b")).unwrap();
        assert_eq!(canonical_inside(&base, &docs.join("out/s.md")), None);
        assert_eq!(
            canonical_inside(&base, &docs.join("pics/p.png")),
            Some(base.join("img").join("p.png"))
        );
        assert_eq!(canonical_inside(&base, &docs.join("loop-a")), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_link_to_a_share_is_refused_before_it_is_followed() {
        use std::os::windows::fs::symlink_dir;
        let (_root, docs) = fixture();
        let base = dunce::canonicalize(&docs).unwrap();
        let img = base.join("img");
        // Spelled like a way to a share, but it leads back into the folder, so only
        // the refusal keeps it out. Needs Developer Mode or an elevated shell.
        let target = format!(r"\\?\GLOBALROOT\??\{}", img.display());
        symlink_dir(&target, docs.join("share")).unwrap();
        assert!(docs.join("share/p.png").exists(), "the link works");
        assert_eq!(resolve_in_base(&docs, "share/p.png"), None);
        assert_eq!(canonical_inside(&base, &docs.join("share")), None);
        junction(&docs.join("pics"), &img);
        assert_eq!(
            resolve_in_base(&docs, "pics/p.png"),
            Some(img.join("p.png"))
        );
    }

    #[test]
    fn hostile_paths_are_refused() {
        let (_root, docs) = fixture();
        for raw in [
            r"\\attacker\share\a.png",
            "//attacker/share/a.png",
            r"\\?\C:\Windows\win.ini",
            r"C:\Windows\win.ini",
            "C:win.ini",
            r"\Windows\win.ini",
            "/etc/passwd",
            "../secret.md",
            "../docs-evil/s.md",
            "img/../../secret.md",
            "a.md:stream",
            "nul",
            "img/COM1.png",
            "install.bat.",
            "",
        ] {
            assert_eq!(resolve_in_base(&docs, raw), None, "{raw:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn junction_leading_outside_is_refused() {
        let (root, docs) = fixture();
        junction(&docs.join("out"), &root.path().join("docs-evil"));
        assert_eq!(resolve_in_base(&docs, "out/s.md"), None);
    }

    #[test]
    fn rooted_paths_are_refused_from_the_text_alone() {
        for raw in [r"\\host\share\a", "//host/share/a", r"C:\a", "/a"] {
            assert_eq!(safe_components(raw), None, "{raw}");
        }
    }

    /// Resolving one gives `None` too, as no such file is in the folder.
    #[test]
    fn device_names_are_refused_from_the_text_alone() {
        for raw in [
            "nul",
            "CON.md",
            "img/COM1.png",
            "lpt9 .txt",
            "Aux",
            "COM¹",
            "lpt²",
            "Com³",
        ] {
            assert_eq!(safe_components(raw), None, "{raw}");
        }
        for raw in ["null.md", "com.md", "com10.md", "console/a.md", "LPT⁴.md"] {
            assert!(safe_components(raw).is_some(), "{raw}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn links_in_the_middle_of_a_chain_are_checked() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("f"), "x").unwrap();
        let (hop, outer) = (root.path().join("hop"), root.path().join("outer"));
        junction(&hop, &real);
        junction(&outer, &hop);
        // `outer` points at `hop`, and only `hop` points at the folder we flag.
        assert!(reaches(&outer.join("f"), &|target| target.ends_with("real")));
        assert!(!reaches(&outer.join("f"), &|target| target.ends_with("nowhere")));
    }

    #[test]
    fn links_never_run_programs() {
        let (_root, docs) = fixture();
        let base = Some(docs.as_path());
        assert!(matches!(
            link_action(base, "install.bat"),
            LinkAction::Reveal(_)
        ));
        assert!(matches!(
            link_action(base, "img/p.png"),
            LinkAction::Open(_)
        ));
        assert!(matches!(link_action(base, "b%20c.md#my%20title"),
            LinkAction::Document { anchor: Some(a), .. } if a == "my title"));
        assert_eq!(
            link_action(base, "https://example.com/x"),
            LinkAction::Browser("https://example.com/x".into())
        );
        for href in [
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ms-msdt:x",
            r"\\attacker\share\x.md",
            "%5C%5Cattacker%5Cshare%5Cx.md",
            "../secret.md",
            "img",
        ] {
            assert_eq!(link_action(base, href), LinkAction::Ignore, "{href:?}");
        }
        assert_eq!(link_action(None, "a.md"), LinkAction::Ignore);
    }

    #[test]
    fn a_link_to_a_missing_note_in_the_folder_is_told_apart() {
        let (_root, docs) = fixture();
        let base = Some(docs.as_path());
        for href in [
            "Camera.md",
            "Camera.md#lens",
            "img/none.MARKDOWN",
            "new/deep/none.md",
            "img/../none.md",
            "b%20d.md",
        ] {
            assert_eq!(link_action(base, href), LinkAction::Missing, "{href:?}");
        }
        for href in [
            "../none.md",
            "../docs-evil/none.md",
            "new/../../none.md",
            "%2E%2E/none.md",
            "%5C%5Cattacker%5Cshare%5Cnone.md",
            r"\\attacker\share\none.md",
            "/none.md",
            "file:///none.md",
            "a.md:none.md",
            "nul.md",
            "none.bat",
            "none",
            "#none.md",
            "",
        ] {
            assert_eq!(link_action(base, href), LinkAction::Ignore, "{href:?}");
        }
        assert_eq!(link_action(None, "none.md"), LinkAction::Ignore);
        assert!(matches!(
            link_action(base, "a.md"),
            LinkAction::Document { .. }
        ));
    }

    /// Otherwise a page could ask which files there are outside its folder.
    #[test]
    fn a_link_that_leaves_the_folder_does_not_say_what_is_missing_there() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_file as symlink;
        #[cfg(unix)]
        let junction = |link: &Path, target: &Path| symlink(target, link).unwrap();
        let (root, docs) = fixture();
        junction(&docs.join("out"), &root.path().join("docs-evil"));
        junction(&docs.join("pics"), &docs.join("img"));
        // On Windows this needs Developer Mode or an elevated shell.
        symlink(root.path().join("secret.md"), docs.join("there.md")).unwrap();
        symlink(root.path().join("none.md"), docs.join("gone.md")).unwrap();
        let base = Some(docs.as_path());
        for href in [
            "out/s.md",
            "out/none.md",
            "out/new/none.md",
            "there.md",
            "gone.md",
        ] {
            assert_eq!(link_action(base, href), LinkAction::Ignore, "{href:?}");
        }
        assert_eq!(link_action(base, "pics/none.md"), LinkAction::Missing);
    }

    /// The open list exists twice (macOS is in Swift). This reads both sources,
    /// so changing one side alone fails here instead of in a user's click.
    #[test]
    fn the_macos_open_list_matches_this_one() {
        let swift = include_str!("../../../macos/quikan/Views/Renderer/WebRendererView.swift");
        let line = swift
            .lines()
            .find(|l| l.contains("safeToOpenExtensions: Set<String>"))
            .expect("the Swift list is declared on one line");
        let swift_exts: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
        let source = include_str!("paths.rs");
        let start = source.find("fn is_safe_to_open").unwrap();
        let block = &source[start..start + source[start..].find('}').unwrap()];
        let rust_exts: Vec<&str> = block.split('"').skip(1).step_by(2).collect();
        assert_eq!(swift_exts, rust_exts, "Swift: {swift_exts:?}");
    }

    #[test]
    fn a_share_is_a_network_target_however_it_is_written() {
        for share in [
            r"\\host\s",
            r"//host/s",
            r"\\?\UNC\host\s",
            r"\\?\unc\host\s",
            r"\\.\UNC\host\s",
            r"\\?\GlobalRoot\Device\Mup\host\s",
        ] {
            assert!(is_network_target(Path::new(share)), "{share}");
        }
        for local in [r"C:\unc\s", r"\\?\C:\s", r"..\unc\s", r"unc\s"] {
            assert!(!is_network_target(Path::new(local)), "{local}");
        }
    }
}
