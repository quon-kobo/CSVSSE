//! Microsoft Store (MSIX) edition: the same exe, started from an installed package.
//!
//! There the Store delivers updates and the package manifest declares the file types, so the
//! self-update and the registry-based association are not used (see lib.rs).

use std::sync::OnceLock;

use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    Storage::Packaging::Appx::{GetCurrentApplicationUserModelId, GetCurrentPackageFullName},
    UI::{
        Shell::{ASSOCF_NONE, ASSOCSTR_APPID, AssocQueryStringW, ShellExecuteW},
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

use crate::tr;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn from_wide(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/// True when this process runs from an installed package (Microsoft Store edition).
pub fn is_packaged() -> bool {
    static PACKAGED: OnceLock<bool> = OnceLock::new();
    *PACKAGED.get_or_init(|| {
        let mut len = 0u32;
        // SAFETY: a zero length with a null buffer only asks for the required size.
        // Without a package the call returns APPMODEL_ERROR_NO_PACKAGE instead.
        unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) == ERROR_INSUFFICIENT_BUFFER }
    })
}

/// Application User Model ID of the installed package, e.g. "Name_hash!CSVSSE".
fn aumid() -> Option<String> {
    let mut buf = [0u16; 512];
    let mut len = buf.len() as u32;
    // SAFETY: `len` is the size of `buf` in characters.
    let r = unsafe { GetCurrentApplicationUserModelId(&mut len, buf.as_mut_ptr()) };
    (r == ERROR_SUCCESS).then(|| from_wide(&buf))
}

/// AUMID of the app that opens files with this extension, if it is a packaged app.
fn default_app_id(ext: &str) -> Option<String> {
    let ext = wide(ext);
    let mut buf = [0u16; 512];
    let mut len = buf.len() as u32;
    // SAFETY: NUL-terminated extension, `len` is the size of `buf` in characters.
    let hr = unsafe { AssocQueryStringW(ASSOCF_NONE, ASSOCSTR_APPID, ext.as_ptr(), std::ptr::null(), buf.as_mut_ptr(), &mut len) };
    (hr == 0).then(|| from_wide(&buf))
}

/// True when .csv files open with this app.
pub fn is_default() -> bool {
    match (aumid(), default_app_id(".csv")) {
        (Some(me), Some(current)) => me.eq_ignore_ascii_case(&current),
        _ => false,
    }
}

/// Opens this app's page in Windows Settings > Default apps (the general page on older Windows).
pub fn choose_default() -> Result<(), String> {
    let uri = match aumid() {
        Some(id) => format!("ms-settings:defaultapps?registeredAUMID={id}"),
        None => "ms-settings:defaultapps".into(),
    };
    let (verb, uri) = (wide("open"), wide(&uri));
    // SAFETY: NUL-terminated strings; no window, arguments or working folder.
    let r = unsafe {
        ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), uri.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
    };
    // Values above 32 mean success.
    if r as usize > 32 {
        Ok(())
    } else {
        Err(tr("Windows の設定画面を開けませんでした。", "Could not open Windows Settings.").into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_exe_is_not_packaged() {
        assert!(!is_packaged());
        assert_eq!(aumid(), None);
        assert!(!is_default());
    }
}
