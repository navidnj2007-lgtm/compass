//! The sync passphrase at rest: encrypted with Windows DPAPI, so only this
//! Windows user on this machine can turn config.json back into the passphrase.
//! It is decrypted only for the moment of a request and never logged or shown.

use base64::{engine::general_purpose::STANDARD, Engine};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

const ENTROPY: &[u8] = b"compass-widgets/v1";

fn blob(bytes: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    }
}

unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
    LocalFree(out.pbData as _);
    v
}

pub fn protect(plain: &str) -> Result<String, String> {
    let input = blob(plain.as_bytes());
    let entropy = blob(ENTROPY);
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe {
        CryptProtectData(&input, null(), &entropy, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
    };
    if ok == 0 {
        return Err("Windows could not encrypt the passphrase.".into());
    }
    Ok(STANDARD.encode(unsafe { take(out) }))
}

pub fn unprotect(stored: &str) -> Result<String, String> {
    let bytes = STANDARD
        .decode(stored.trim())
        .map_err(|_| "The saved passphrase is damaged. Connect again.".to_string())?;
    let input = blob(&bytes);
    let entropy = blob(ENTROPY);
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe {
        CryptUnprotectData(&input, null_mut(), &entropy, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
    };
    if ok == 0 {
        return Err("The saved passphrase can't be read on this account. Connect again.".into());
    }
    String::from_utf8(unsafe { take(out) })
        .map_err(|_| "The saved passphrase is damaged. Connect again.".to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn round_trip() {
        let enc = super::protect("correct horse ✓").unwrap();
        assert!(!enc.contains("horse"));
        assert_eq!(super::unprotect(&enc).unwrap(), "correct horse ✓");
        assert!(super::unprotect("bm90IGRwYXBp").is_err());
    }
}
