//! The two custom schemes. `quikan-web` serves the renderer shared with the macOS
//! app (embedded in the binary), with the host shim injected ahead of its scripts.
//! `quikan-local` serves the open document's images from its own folder.

use std::borrow::Cow;
use std::io::{Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::Path;

use base64::prelude::{Engine, BASE64_STANDARD};
use include_dir::{include_dir, Dir};
use tauri::http::{HeaderValue, Response, StatusCode};

use crate::paths;

static WEB: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../shared/Web");
const HOST_SHIM: &str = include_str!("host-shim.js");
/// renderer.html carries this comment right before its first renderer script, so the shim
/// runs ahead of every one of them.
const SHIM_MARKER: &str = "<!-- quikan:host-shim -->";

/// The address of `rest` under one of the schemes, as the web view spells it.
pub(crate) fn scheme_url(scheme: &str, rest: &str) -> String {
    if cfg!(windows) {
        format!("http://{scheme}.localhost/{rest}")
    } else {
        format!("{scheme}://localhost/{rest}")
    }
}

const MAX_SERVED_BYTES: u64 = 256_000_000;
/// The most one answer to a player holds. It asks for the rest as it plays, so
/// a page of large videos is never all in memory.
const MAX_PART_BYTES: u64 = 4 * 1024 * 1024;

/// The images, video and audio a document may show. Nothing else in its folder
/// is served: the preview has no reason to read a note, a key or a page. The
/// Mac app keeps this list in `LocalSchemeHandler.mimeType`, plus the formats
/// only macOS shows.
fn media_mime(path: &Path) -> Option<&'static str> {
    Some(match paths::extension(path).as_str() {
        "png" => "image/png",
        "apng" => "image/apng",
        // Edge and Chrome on Windows often save a JPEG as .jfif.
        "jpg" | "jpeg" | "jfif" | "pjpeg" | "pjp" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "m4a" | "m4b" => "audio/mp4",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "mka" => "audio/x-matroska",
        _ => return None,
    })
}

fn mime(name: &str) -> &'static str {
    let path = Path::new(name);
    match paths::extension(path).as_str() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "woff2" => "font/woff2",
        _ => media_mime(path).unwrap_or("application/octet-stream"),
    }
}

fn respond(
    status: StatusCode,
    mime: &str,
    body: Cow<'static, [u8]>,
) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        // The preview frame is sandboxed, so its origin is "null"; fonts need this.
        .header("Access-Control-Allow-Origin", "*")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .expect("static response headers are valid")
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    respond(StatusCode::NOT_FOUND, "text/plain", Cow::Borrowed(b""))
}

fn decoded(path: &str) -> String {
    paths::decode(path.trim_start_matches('/'))
}

pub fn serve_web(uri_path: &str) -> Response<Cow<'static, [u8]>> {
    let name = decoded(uri_path);
    if name == "host-shim.js" {
        return respond(
            StatusCode::OK,
            mime(&name),
            Cow::Borrowed(HOST_SHIM.as_bytes()),
        );
    }
    let Some(file) = WEB.get_file(&name) else {
        return not_found();
    };
    if name == "renderer.html" {
        let html = String::from_utf8_lossy(file.contents()).replace(
            SHIM_MARKER,
            &format!("<script src=\"host-shim.js\"></script>\n    {SHIM_MARKER}"),
        );
        return respond(StatusCode::OK, mime(&name), Cow::Owned(html.into_bytes()));
    }
    respond(StatusCode::OK, mime(&name), Cow::Borrowed(file.contents()))
}

/// `uri_path` is `/<token>-<media>/<relative path>`. The token names one opened
/// document, so a request left over from the previous one cannot read the
/// new document's folder. `media` only makes the address a new one. `range` is
/// the request's header: without an answer to it a player cannot seek.
pub fn serve_local(
    uri_path: &str,
    token: u64,
    folder: Option<&Path>,
    range: Option<&str>,
) -> Response<Cow<'static, [u8]>> {
    let Some((requested, rest)) = uri_path.trim_start_matches('/').split_once('/') else {
        return not_found();
    };
    let (requested, _media) = requested.split_once('-').unwrap_or((requested, ""));
    if requested.parse::<u64>() != Ok(token) {
        return not_found();
    }
    let Some(folder) = folder else {
        return not_found();
    };
    let once = decoded(rest);
    // marked percent-encodes an image's src and quikan.js encodes it again, so the
    // real name is usually two decodes away. Once comes first: a file may be
    // literally named "a%20b.png".
    let Some(file) = paths::resolve_in_base(folder, &once)
        .or_else(|| paths::resolve_in_base(folder, &decoded(&once)))
    else {
        return not_found();
    };
    // The resolved name counts: a link named "a.png" may lead to a note.
    let Some(mime) = media_mime(&file) else {
        return not_found();
    };
    read_media(&file, mime, range).unwrap_or_else(|_| not_found())
}

fn read_media(
    path: &Path,
    mime: &str,
    range: Option<&str>,
) -> std::io::Result<Response<Cow<'static, [u8]>>> {
    let mut file = std::fs::File::open(path)?;
    let meta = file.metadata()?;
    let length = meta.len();
    if !meta.is_file() || length > MAX_SERVED_BYTES {
        return Ok(not_found());
    }
    let mut data = Vec::new();
    let (status, part) = match range.and_then(|range| byte_range(range, length)) {
        None => {
            file.read_to_end(&mut data)?;
            (StatusCode::OK, None)
        }
        Some(range) if range.is_empty() => {
            let none = format!("bytes */{length}");
            (StatusCode::RANGE_NOT_SATISFIABLE, Some(none))
        }
        Some(range) => {
            file.seek(SeekFrom::Start(range.start))?;
            let wanted = (range.end - range.start).min(MAX_PART_BYTES);
            data.resize(wanted as usize, 0);
            file.read_exact(&mut data)?;
            let part = format!(
                "bytes {}-{}/{length}",
                range.start,
                range.start + wanted - 1
            );
            (StatusCode::PARTIAL_CONTENT, Some(part))
        }
    };
    let mut response = respond(status, mime, Cow::Owned(data));
    let headers = response.headers_mut();
    headers.insert("Accept-Ranges", HeaderValue::from_static("bytes"));
    if let Some(value) = part.and_then(|part| HeaderValue::try_from(part).ok()) {
        headers.insert("Content-Range", value);
    }
    Ok(response)
}

/// The bytes a `Range` header asks for in a file of `length`, empty when none of
/// them exist. `None` when it is not one range in bytes and is to be ignored.
fn byte_range(header: &str, length: u64) -> Option<Range<u64>> {
    let (first, last) = header.strip_prefix("bytes=")?.split_once('-')?;
    if first.is_empty() {
        let count: u64 = last.parse().ok()?;
        return Some(length.saturating_sub(count)..length);
    }
    let start: u64 = first.parse().ok()?;
    if last.is_empty() {
        return Some(start..length);
    }
    let last: u64 = last.parse().ok().filter(|last| *last >= start)?;
    Some(start..length.min(last.saturating_add(1)))
}

/// What `serve_local` would serve, as a data URL: Export as HTML embeds the
/// file's own bytes, so an animation or an SVG stays one.
pub fn data_url(uri_path: &str, token: u64, folder: Option<&Path>) -> Option<String> {
    let response = serve_local(uri_path, token, folder, None);
    if response.status() != StatusCode::OK {
        return None;
    }
    let mime = response.headers().get("content-type")?.to_str().ok()?;
    Some(format!(
        "data:{mime};base64,{}",
        BASE64_STANDARD.encode(response.body())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renderer_gets_the_shim_before_every_renderer_script_and_keeps_its_policy() {
        let html = String::from_utf8(serve_web("/renderer.html").into_body().into_owned()).unwrap();
        let shim = html.find("host-shim.js").expect("shim injected");
        assert!(shim < html.find("src=\"js/").expect("renderer parts listed"));
        assert!(shim < html.find("src=\"quikan.js\"").unwrap());
        assert!(html.contains("connect-src 'none'"));
    }

    #[test]
    fn local_files_need_the_current_token_and_stay_in_the_folder() {
        let root = tempfile::tempdir().unwrap();
        let docs = root.path().join("docs");
        std::fs::create_dir(&docs).unwrap();
        std::fs::write(docs.join("a b.png"), "x").unwrap();
        std::fs::write(root.path().join("secret.png"), "x").unwrap();
        let ok = |p: &str| serve_local(p, 7, Some(&docs), None).status() == StatusCode::OK;
        assert!(ok("/7/a%20b.png"));
        assert!(ok("/7/a%2520b.png"));
        std::fs::write(docs.join("图.png"), "x").unwrap();
        assert!(ok("/7/%25E5%259B%25BE.png"));
        assert!(!ok("/7/..%252Fsecret.png"));
        assert!(ok("/7-3/a%20b.png"));
        assert!(!ok("/6-7/a%20b.png"));
        assert!(!ok("/6/a%20b.png"));
        assert!(!ok("/7/..%2Fsecret.png"));
        assert!(!ok("/7/%5C%5Cattacker%5Cshare%5Ca.png"));
        assert!(serve_local("/7/a%20b.png", 7, None, None).status() == StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_player_gets_the_part_of_the_file_it_asks_for() {
        let docs = tempfile::tempdir().unwrap();
        std::fs::write(docs.path().join("a.wav"), "0123456789").unwrap();
        std::fs::write(docs.path().join("empty.wav"), "").unwrap();
        let ask = |name: &str, range: &str| {
            let path = format!("/7/{name}");
            let response = serve_local(&path, 7, Some(docs.path()), Some(range));
            let header = |name: &str| {
                let value = response.headers().get(name)?;
                Some(value.to_str().unwrap().to_string())
            };
            assert_eq!(header("Accept-Ranges").as_deref(), Some("bytes"));
            let part = header("Content-Range").unwrap_or_default();
            let body = String::from_utf8(response.body().to_vec()).unwrap();
            (response.status().as_u16(), part, body)
        };
        let got = |status, part: &str, body: &str| (status, part.to_string(), body.to_string());
        for (range, part, body) in [
            ("bytes=0-", "bytes 0-9/10", "0123456789"),
            ("bytes=2-4", "bytes 2-4/10", "234"),
            ("bytes=7-", "bytes 7-9/10", "789"),
            ("bytes=8-99", "bytes 8-9/10", "89"),
            ("bytes=9-9", "bytes 9-9/10", "9"),
            ("bytes=-3", "bytes 7-9/10", "789"),
            ("bytes=-99", "bytes 0-9/10", "0123456789"),
        ] {
            assert_eq!(ask("a.wav", range), got(206, part, body), "{range}");
        }
        for range in ["bytes=10-", "bytes=99-100", "bytes=-0"] {
            assert_eq!(ask("a.wav", range), got(416, "bytes */10", ""), "{range}");
        }
        assert_eq!(ask("empty.wav", "bytes=0-"), got(416, "bytes */0", ""));
        // Not one range in bytes: the whole file is a valid answer.
        for range in [
            "",
            "bytes=",
            "bytes=-",
            "bytes=4-2",
            "bytes=0-1,4-5",
            "lines=0-1",
            "bytes=a-",
        ] {
            assert_eq!(ask("a.wav", range), got(200, "", "0123456789"), "{range:?}");
        }
    }

    #[test]
    fn a_large_file_is_read_a_part_at_a_time() {
        let docs = tempfile::tempdir().unwrap();
        let length = MAX_PART_BYTES + 10;
        let file = std::fs::File::create(docs.path().join("a.mp4")).unwrap();
        file.set_len(length).unwrap();
        let ask = |range: &str| {
            let response = serve_local("/7/a.mp4", 7, Some(docs.path()), Some(range));
            let part = response.headers()["Content-Range"].to_str().unwrap();
            (part.to_string(), response.body().len() as u64)
        };
        let first = format!("bytes 0-{}/{length}", MAX_PART_BYTES - 1);
        assert_eq!(ask("bytes=0-"), (first, MAX_PART_BYTES));
        let rest = format!("bytes {MAX_PART_BYTES}-{}/{length}", length - 1);
        assert_eq!(ask(&format!("bytes={MAX_PART_BYTES}-")), (rest, 10));
    }

    #[test]
    fn export_gets_a_data_url_under_the_same_rules_as_the_preview() {
        let docs = tempfile::tempdir().unwrap();
        std::fs::write(docs.path().join("a b.gif"), "GIF89a").unwrap();
        std::fs::write(docs.path().join("notes.md"), "x").unwrap();
        let data = |p: &str| data_url(p, 7, Some(docs.path()));
        assert_eq!(
            data("/7/a%20b.gif").as_deref(),
            Some("data:image/gif;base64,R0lGODlh")
        );
        assert_eq!(data("/6/a%20b.gif"), None);
        assert_eq!(data("/7/notes.md"), None);
        assert_eq!(data("/7/..%2Fa%20b.gif"), None);
    }

    #[test]
    fn only_images_and_media_are_served_from_the_folder() {
        let docs = tempfile::tempdir().unwrap();
        for name in [
            "clip.MP4",
            "song.ogg",
            "photo.avif",
            "saved.jfif",
            "phone.MOV",
            "notes.md",
            "page.html",
            "keys.json",
            ".env",
            "noext",
        ] {
            std::fs::write(docs.path().join(name), "x").unwrap();
        }
        let served = |name: &str| {
            let response = serve_local(&format!("/7/{name}"), 7, Some(docs.path()), None);
            (response.status() == StatusCode::OK).then(|| {
                response.headers()["Content-Type"]
                    .to_str()
                    .unwrap()
                    .to_string()
            })
        };
        assert_eq!(served("clip.MP4").as_deref(), Some("video/mp4"));
        assert_eq!(served("song.ogg").as_deref(), Some("audio/ogg"));
        assert_eq!(served("photo.avif").as_deref(), Some("image/avif"));
        assert_eq!(served("saved.jfif").as_deref(), Some("image/jpeg"));
        assert_eq!(served("phone.MOV").as_deref(), Some("video/quicktime"));
        for name in ["notes.md", "page.html", "keys.json", ".env", "noext"] {
            assert_eq!(served(name), None, "{name} was served");
        }
        #[cfg(unix)]
        let linked =
            std::os::unix::fs::symlink(docs.path().join("notes.md"), docs.path().join("shot.png"));
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(
            docs.path().join("notes.md"),
            docs.path().join("shot.png"),
        );
        match linked {
            Ok(()) => assert_eq!(
                served("shot.png"),
                None,
                "a link named like an image served a note"
            ),
            // Windows lets only an administrator or Developer Mode make one; CI runs as administrator.
            Err(error) => {
                assert!(std::env::var_os("CI").is_none(), "no link on CI: {error}");
                eprintln!("skipped the link case: {error}");
            }
        }
    }
}
