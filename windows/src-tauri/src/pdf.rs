//! Makes a PDF of an exported page. The preview is a frame, and the web view
//! prints only whole pages, so the page is loaded once more in a window of its
//! own that is never shown. The page is the export's: it runs no script and
//! may load only pictures and media, and its window may go nowhere else.

#![cfg(windows)]

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use base64::Engine;
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Environment6, ICoreWebView2NavigationCompletedEventArgs,
    ICoreWebView2_2, ICoreWebView2_7,
};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler, NavigationCompletedEventHandler,
    PrintToPdfCompletedHandler,
};
use windows_core::{Interface, BOOL, HSTRING, PWSTR};
use windows_sys::Win32::Globalization::{GetLocaleInfoEx, LOCALE_IPAPERSIZE, LOCALE_RETURN_NUMBER};

/// The error code for a page the web view could not print.
const FAILED: &str = "pdf_failed";

/// A long document with many pictures takes a while; a web view that never
/// answers must not hold the export for good.
const PATIENCE: Duration = Duration::from_secs(120);

const BLANK: &str = "about:blank";

static WINDOWS: AtomicU64 = AtomicU64::new(0);

/// Lets a test stand in for a runtime whose protocol cannot print.
#[cfg(test)]
static NO_PROTOCOL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

type Outcome = Result<(), String>;

/// The paper of the user's region: Letter where Windows says so, A4
/// everywhere else.
pub fn region_paper() -> &'static str {
    let mut size = 0u32;
    // SAFETY: with LOCALE_RETURN_NUMBER the buffer is one u32, given as two UTF-16 units.
    let read = unsafe {
        GetLocaleInfoEx(
            std::ptr::null(),
            LOCALE_IPAPERSIZE | LOCALE_RETURN_NUMBER,
            (&raw mut size).cast(),
            2,
        )
    };
    paper_for((read != 0).then_some(size))
}

/// `size` is Windows' paper number: 1 is Letter, 9 is A4.
fn paper_for(size: Option<u32>) -> &'static str {
    match size {
        Some(1) => "letter",
        _ => "a4",
    }
}

/// Width and height of `paper` in inches, as the setting names it.
fn inches(paper: &str) -> (f64, f64) {
    match paper {
        "letter" => (8.5, 11.0),
        "a3" => (11.69, 16.54),
        _ => (8.27, 11.69),
    }
}

/// The hidden window shows the empty page it starts with, then only its own.
fn may_go(to: &Url, page: &Url) -> bool {
    to.as_str() == BLANK || to == page
}

/// Prints `html` and gives the PDF's bytes to `keep`. The window stays until
/// `keep` is done: once the main window is closed, the app ends with this one.
pub fn print<T>(
    app: &AppHandle,
    html: &str,
    paper: &str,
    keep: impl FnOnce(Vec<u8>) -> Result<T, String>,
) -> Result<T, String> {
    let io = |error: std::io::Error| error.to_string();
    let dir = tempfile::tempdir().map_err(io)?;
    let (page, pdf) = (dir.path().join("page.html"), dir.path().join("page.pdf"));
    std::fs::write(&page, html).map_err(io)?;
    let address = address_of(&page)?;
    let size = inches(paper);
    let label = format!("pdf-{}", WINDOWS.fetch_add(1, Ordering::Relaxed));
    let only = address.clone();
    let blank = WebviewUrl::External(BLANK.parse().map_err(|_| FAILED.to_string())?);
    // It starts empty: the page is asked for once the handler below listens.
    let window = WebviewWindowBuilder::new(app, &label, blank)
        .visible(false)
        .skip_taskbar(true)
        .focused(false)
        .on_navigation(move |to| may_go(to, &only))
        .build()
        .map_err(|error| error.to_string())?;
    let made = make(&window, HSTRING::from(address.as_str()), &pdf, size);
    let kept = made.and_then(keep);
    let _ = window.destroy();
    kept
}

fn address_of(page: &Path) -> Result<Url, String> {
    Url::from_file_path(page).map_err(|()| FAILED.to_string())
}

/// Loads the page at `address` in `window` and prints it, by way of `pdf`.
fn make(
    window: &WebviewWindow,
    address: HSTRING,
    pdf: &Path,
    size: (f64, f64),
) -> Result<Vec<u8>, String> {
    // SAFETY: `ask` runs these on the web view's thread with its live objects.
    ask(window, move |view, report| unsafe {
        load(view, &address, report)
    })?;
    // Only the DevTools protocol can write bookmarks, and its way to do it is
    // experimental: whatever goes wrong there, the page is printed without.
    let outlined = ask(window, move |view, report| unsafe {
        print_outlined(view, size, report)
    });
    if let Some(bytes) = outlined.ok().and_then(|answer| bytes_of(&answer)) {
        return Ok(bytes);
    }
    let target = HSTRING::from(pdf.as_os_str());
    ask(window, move |view, report| unsafe {
        print_plain(view, &target, size, report)
    })?;
    std::fs::read(pdf).map_err(|error| error.to_string())
}

/// Runs `start` on the web view's thread and waits here for what it reports.
/// Each step has its own patience, so one that never answers leaves the next one its time.
fn ask<T: Send + 'static>(
    window: &WebviewWindow,
    start: impl FnOnce(&ICoreWebView2, Sender<Result<T, String>>) -> windows_core::Result<()>
        + Send
        + 'static,
) -> Result<T, String> {
    let (report, outcome) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // SAFETY: called on the web view's thread with a live controller.
            let asked = unsafe { webview.controller().CoreWebView2() }
                .and_then(|view| start(&view, report.clone()));
            if let Err(error) = asked {
                let _ = report.send(Err(error.to_string()));
            }
        })
        .map_err(|error| error.to_string())?;
    outcome
        .recv_timeout(PATIENCE)
        .unwrap_or_else(|_| Err(FAILED.to_string()))
}

/// Sends the web view to `address` and reports once the page is loaded.
unsafe fn load(
    view: &ICoreWebView2,
    address: &HSTRING,
    report: Sender<Outcome>,
) -> windows_core::Result<()> {
    let loaded = NavigationCompletedEventHandler::create(Box::new(move |view, args| {
        let (Some(view), Some(args)) = (view, args) else {
            return Ok(());
        };
        // SAFETY: the web view calls this on its own thread with live objects.
        match unsafe { is_loaded(&view, &args) } {
            Ok(Some(true)) => drop(report.send(Ok(()))),
            Ok(Some(false)) => drop(report.send(Err(FAILED.to_string()))),
            Ok(None) => {}
            Err(error) => drop(report.send(Err(error.to_string()))),
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe {
        view.add_NavigationCompleted(&loaded, &mut token)?;
        view.Navigate(address)
    }
}

/// Whether the page came up; `None` for the empty one the window started with.
unsafe fn is_loaded(
    view: &ICoreWebView2,
    args: &ICoreWebView2NavigationCompletedEventArgs,
) -> windows_core::Result<Option<bool>> {
    let mut source = PWSTR::null();
    unsafe { view.Source(&mut source)? };
    if take_pwstr(source) == BLANK {
        return Ok(None);
    }
    let mut loaded = BOOL::default();
    unsafe { args.IsSuccess(&mut loaded)? };
    Ok(Some(loaded.as_bool()))
}

/// Asks the protocol for the PDF, with bookmarks. Reports its reply as it came.
unsafe fn print_outlined(
    view: &ICoreWebView2,
    (width, height): (f64, f64),
    report: Sender<Result<String, String>>,
) -> windows_core::Result<()> {
    let params = serde_json::json!({
        "paperWidth": width,
        "paperHeight": height,
        "preferCSSPageSize": true,
        "printBackground": true,
        "generateDocumentOutline": true,
    });
    let method = "Page.printToPDF";
    #[cfg(test)]
    let method = match NO_PROTOCOL.load(Ordering::Relaxed) {
        true => "Page.noSuchMethod",
        false => method,
    };
    let answered =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, answer| {
            let _ = report.send(match result {
                Ok(()) => Ok(answer),
                Err(error) => Err(error.to_string()),
            });
            Ok(())
        }));
    unsafe {
        view.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(params.to_string()),
            &answered,
        )
    }
}

/// The PDF in `answer`, the reply of Page.printToPDF.
fn bytes_of(answer: &str) -> Option<Vec<u8>> {
    let answer: serde_json::Value = serde_json::from_str(answer).ok()?;
    let data = base64::engine::general_purpose::STANDARD
        .decode(answer.get("data")?.as_str()?)
        .ok()?;
    data.starts_with(b"%PDF-").then_some(data)
}

/// WebView2's own printing, which has no bookmarks.
unsafe fn print_plain(
    view: &ICoreWebView2,
    target: &HSTRING,
    (width, height): (f64, f64),
    report: Sender<Outcome>,
) -> windows_core::Result<()> {
    let printed = PrintToPdfCompletedHandler::create(Box::new(move |result, written| {
        let _ = report.send(match result {
            Ok(()) if written => Ok(()),
            Ok(()) => Err(FAILED.to_string()),
            Err(error) => Err(error.to_string()),
        });
        Ok(())
    }));
    unsafe {
        let settings = view
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment6>()?
            .CreatePrintSettings()?;
        // Code blocks, callouts and table stripes are backgrounds.
        settings.SetShouldPrintBackgrounds(true)?;
        settings.SetPageWidth(width)?;
        settings.SetPageHeight(height)?;
        view.cast::<ICoreWebView2_7>()?
            .PrintToPdf(target, &settings, &printed)
    }
}

#[cfg(test)]
mod tests {
    use tauri::Manager;

    use super::*;

    #[test]
    fn letter_only_where_windows_names_it() {
        assert_eq!(paper_for(Some(1)), "letter");
        assert_eq!(paper_for(Some(9)), "a4");
        assert_eq!(paper_for(None), "a4");
        assert_eq!(inches("letter"), (8.5, 11.0));
        assert_eq!(inches("a3"), (11.69, 16.54));
        assert_eq!(inches("unknown"), (8.27, 11.69));
    }

    #[test]
    fn the_window_goes_only_to_its_own_page() {
        let url = |text: &str| text.parse::<Url>().unwrap();
        let page = url("file:///C:/Temp/a/page.html");
        assert!(may_go(&url(BLANK), &page));
        assert!(may_go(&page, &page));
        for other in [
            "file:///C:/Temp/a/other.html",
            "https://example.com/",
            "http://tauri.localhost/",
        ] {
            assert!(!may_go(&url(other), &page), "{other}");
        }
    }

    #[test]
    fn only_a_pdf_is_taken_from_the_protocol() {
        for bad in [
            "",
            "{}",
            r#"{"data":1}"#,
            r#"{"data":"!"}"#,
            r#"{"data":"aGk="}"#,
        ] {
            assert_eq!(bytes_of(bad), None, "{bad}");
        }
        assert_eq!(bytes_of(r#"{"data":"JVBERi0="}"#), Some(b"%PDF-".to_vec()));
    }

    /// How often `mark` is in `pdf`.
    fn count(pdf: &[u8], mark: &[u8]) -> usize {
        pdf.windows(mark.len()).filter(|part| part == &mark).count()
    }

    /// Starts a real web view, as the app does.
    #[test]
    fn a_page_is_printed_with_its_page_breaks() {
        // Otherwise the web view keeps its profile beside the test program. It
        // holds the folder past the end of the test, so every run uses the same one.
        let profile = std::env::temp_dir().join("quikan-pdf-test");
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", profile);
        let app = tauri::Builder::default()
            .any_thread()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let (handle, (send, printed)) = (app.handle().clone(), mpsc::channel());
        std::thread::spawn(move || {
            let page =
                "<!doctype html><title>t</title><h1>one</h1><p style='break-before: page'>two</p>";
            // The second print runs while the first still has its window: the app
            // ends with its last one.
            let outcome = print(&handle, page, "a3", |pdf| {
                let windows = handle.webview_windows().len();
                NO_PROTOCOL.store(true, Ordering::Relaxed);
                let plain = print(&handle, page, "a3", Ok);
                NO_PROTOCOL.store(false, Ordering::Relaxed);
                Ok((pdf, windows, plain?))
            });
            let failed = outcome.is_err();
            let _ = send.send(outcome);
            // The app ends with its last window; a print that failed before it had one would
            // never end. An exit asked for after the end stops the whole test run with this
            // code, so 0 would hide the tests still to come.
            if failed {
                handle.exit(1);
            }
        });
        app.run_return(|_, _| {});
        let (pdf, windows, plain) = printed.recv().unwrap().unwrap();
        assert_eq!(windows, 1, "the app must not end before the PDF is saved");
        assert!(count(&pdf, b"/Outlines") > 0, "no bookmarks");
        assert_eq!(count(&plain, b"/Outlines"), 0, "printed the plain way");
        for made in [&pdf, &plain] {
            assert!(made.starts_with(b"%PDF-"));
            // "/Type /Pages" is the list of the pages, and holds the other mark too.
            let pages = count(made, b"/Type /Page") - count(made, b"/Type /Pages");
            assert_eq!(pages, 2);
            // A3 in points, 842 by 1191.
            let text = String::from_utf8_lossy(made);
            let sheet = text.split("/MediaBox").nth(1).unwrap_or_default();
            let sheet: Vec<f64> = sheet
                .split(['[', ']'])
                .nth(1)
                .unwrap_or_default()
                .split_whitespace()
                .filter_map(|n| n.parse().ok())
                .collect();
            assert!(
                (sheet[2] - 842.0).abs() < 2.0 && (sheet[3] - 1191.0).abs() < 2.0,
                "{sheet:?}"
            );
        }
    }

    #[test]
    fn the_page_has_a_file_address() {
        let dir = tempfile::tempdir().unwrap();
        let address = address_of(&dir.path().join("page.html")).unwrap();
        assert_eq!(address.scheme(), "file");
        assert!(address.as_str().ends_with("/page.html"));
    }
}
