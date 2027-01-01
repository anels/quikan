//! Notices when the preview's process ends, for example because a document used
//! up its memory. The page around it lives on and gets no event of its own.

#![cfg(windows)]

use tauri::webview::PlatformWebview;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2ProcessFailedEventArgs,
    COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
};
use webview2_com::ProcessFailedEventHandler;

/// Calls `ended` each time the process of a frame in `webview` has ended. The
/// preview is the only frame with a process of its own.
pub fn watch(webview: &PlatformWebview, ended: impl Fn() + 'static) {
    let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
        if args.is_some_and(|args| is_frame(&args)) {
            ended();
        }
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: called on the web view's thread with a live controller.
    let watching = unsafe {
        let core = webview.controller().CoreWebView2();
        core.and_then(|core| core.add_ProcessFailed(&handler, &mut token))
    };
    if let Err(error) = watching {
        eprintln!("a crashed preview will not come back: {error}");
    }
}

fn is_frame(args: &ICoreWebView2ProcessFailedEventArgs) -> bool {
    let mut kind = Default::default();
    // SAFETY: `args` is alive during the event, and `kind` outlives the call.
    unsafe { args.ProcessFailedKind(&mut kind) }.is_ok()
        && kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
}
