//! Stops Windows shutdown, restart and logoff from dropping unsaved text.
//!
//! tao leaves `WM_QUERYENDSESSION` to Windows, which answers yes, and exits on
//! `WM_ENDSESSION`. The window answers no while there is unsaved text; Windows
//! then names quikan on its shutdown screen, where the user can cancel.

#![cfg(windows)]

use std::sync::{Mutex, MutexGuard, PoisonError};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::Shutdown::{ShutdownBlockReasonCreate, ShutdownBlockReasonDestroy};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    WM_ENDSESSION, WM_NCDESTROY, WM_QUERYENDSESSION,
};

const SUBCLASS: usize = 0x514b4e;

/// The reason as a NUL-terminated wide string.
static REASON: Mutex<Option<Vec<u16>>> = Mutex::new(None);

/// Locks the reason. A panic elsewhere with it held must not turn the window
/// procedure's next call into a panic, which cannot unwind out of Windows.
fn lock_reason() -> MutexGuard<'static, Option<Vec<u16>>> {
    REASON.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Why the session should not end yet; `None` when nothing is unsaved.
pub fn set_reason(reason: Option<&str>) {
    *lock_reason() = reason.map(|text| text.encode_utf16().chain([0]).collect());
}

/// Call on the thread that owns `window`.
pub fn guard(window: HWND) {
    // SAFETY: the procedure has the signature required and removes itself
    // before the window goes away.
    unsafe { SetWindowSubclass(window, Some(procedure), SUBCLASS, 0) };
}

unsafe extern "system" fn procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    // SAFETY: Windows calls this on the window's own thread with a live window.
    unsafe {
        match message {
            WM_QUERYENDSESSION => {
                if let Some(reason) = lock_reason().as_ref() {
                    ShutdownBlockReasonCreate(window, reason.as_ptr());
                    return 0;
                }
            }
            // The shutdown was called off.
            WM_ENDSESSION if wparam == 0 => {
                ShutdownBlockReasonDestroy(window);
            }
            WM_NCDESTROY => {
                RemoveWindowSubclass(window, Some(procedure), SUBCLASS);
            }
            _ => {}
        }
        DefSubclassProc(window, message, wparam, lparam)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, SendMessageW,
    };

    #[test]
    fn the_session_may_not_end_over_unsaved_text() {
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // SAFETY: a plain hidden window on this thread, destroyed below.
        let window = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                0,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!window.is_null());
        guard(window);
        // SAFETY: the window is alive and owned by this thread.
        let may_end = || unsafe { SendMessageW(window, WM_QUERYENDSESSION, 0, 0) } != 0;
        assert!(may_end(), "nothing is unsaved");
        set_reason(Some("Unsaved changes"));
        assert!(!may_end(), "unsaved text");
        set_reason(None);
        assert!(may_end(), "saved again");
        unsafe { DestroyWindow(window) };
    }
}
