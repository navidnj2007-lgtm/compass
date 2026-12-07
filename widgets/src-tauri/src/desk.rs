//! The Windows-specific bits: living on the desktop, the work area, and starting
//! with Windows.

use std::ffi::c_void;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetSystemMetrics, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos,
    SystemParametersInfoW, GWLP_HWNDPARENT, GWL_EXSTYLE, HWND_BOTTOM, SM_SWAPBUTTON,
    SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Make a widget window part of the desktop rather than an app window:
/// owned by the desktop (Progman), so "Show desktop" (Win+D) leaves it in place;
/// a tool window, so it stays out of Alt+Tab and the taskbar; never activated by a
/// click, so it doesn't steal focus from what you're typing in; and at the bottom
/// of the z-order, under every normal window.
pub fn pin_to_desktop(hwnd: *mut c_void) {
    let hwnd = hwnd as HWND;
    unsafe {
        let cls = wide("Progman");
        let progman = FindWindowW(cls.as_ptr(), null());
        if !progman.is_null() {
            SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, progman as isize);
        }
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let ex = (ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & !WS_EX_APPWINDOW;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
    }
    to_bottom(hwnd as *mut c_void);
}

pub fn to_bottom(hwnd: *mut c_void) {
    unsafe {
        SetWindowPos(hwnd as HWND, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }
}

/// The primary monitor's work area (the screen minus the taskbar), in physical pixels.
pub fn work_area() -> Option<(i32, i32, i32, i32)> {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    let ok = unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut r as *mut RECT as *mut c_void, 0) };
    if ok == 0 {
        None
    } else {
        Some((r.left, r.top, r.right, r.bottom))
    }
}

/// Whether the primary mouse button is held down right now (a drag still going).
pub fn mouse_down() -> bool {
    unsafe {
        let vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
        (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0
    }
}

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_NAME: &str = "Compass Widgets";

pub fn autostart_enabled() -> bool {
    let key = wide(RUN_KEY);
    let name = wide(RUN_NAME);
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            null_mut(),
            null_mut(),
        ) == 0
    }
}

pub fn set_autostart(on: bool) -> bool {
    let key = wide(RUN_KEY);
    let name = wide(RUN_NAME);
    unsafe {
        if on {
            let exe = match std::env::current_exe() {
                Ok(p) => p,
                Err(_) => return false,
            };
            let val = wide(&format!("\"{}\"", exe.display()));
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                val.as_ptr() as *const c_void,
                (val.len() * 2) as u32,
            ) == 0
        } else {
            let r = RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr());
            r == 0 || r == 2 // ERROR_FILE_NOT_FOUND: already off
        }
    }
}
