//! .ora をダブルクリックしたときに、このアプリで開く。今の利用者の設定だけを変え、管理者の権限は要らない
#[cfg(windows)]
mod windows {
    use std::io;
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    const CLASSES: &str = "Software\\Classes";
    const ID: &str = "ccpaint.ora";

    fn command() -> io::Result<String> {
        Ok(format!("\"{}\" \"%1\"", std::env::current_exe()?.display()))
    }

    fn classes() -> io::Result<RegKey> {
        Ok(RegKey::predef(HKEY_CURRENT_USER).create_subkey(CLASSES)?.0)
    }

    /// exe を別の場所へ移したら、登録していないとみなす
    pub fn is_registered() -> bool {
        let check = || -> io::Result<bool> {
            let classes = classes()?;
            let kind: String = classes.open_subkey(".ora")?.get_value("")?;
            let open: String = classes.open_subkey(format!("{ID}\\shell\\open\\command"))?.get_value("")?;
            Ok(kind == ID && open == command()?)
        };
        check().unwrap_or(false)
    }

    pub fn register() -> io::Result<()> {
        let classes = classes()?;
        let (kind, _) = classes.create_subkey(ID)?;
        kind.set_value("", &"OpenRaster の絵")?;
        kind.create_subkey("DefaultIcon")?.0.set_value("", &format!("\"{}\",0", std::env::current_exe()?.display()))?;
        kind.create_subkey("shell\\open\\command")?.0.set_value("", &command()?)?;
        let (extension, _) = classes.create_subkey(".ora")?;
        // やめたときに戻せるよう、前の関連付けを控える
        let before: String = extension.get_value("").unwrap_or_default();
        if before != ID {
            kind.set_value("before", &before)?;
        }
        extension.set_value("", &ID)?;
        extension.create_subkey("OpenWithProgids")?.0.set_value(ID, &"")?;
        notify();
        Ok(())
    }

    pub fn unregister() -> io::Result<()> {
        let classes = classes()?;
        if let Ok((extension, _)) = classes.create_subkey(".ora") {
            if extension.get_value::<String, _>("").is_ok_and(|kind| kind == ID) {
                let before = classes.open_subkey(ID).and_then(|kind| kind.get_value::<String, _>("before")).unwrap_or_default();
                if before.is_empty() { extension.delete_value("")? } else { extension.set_value("", &before)? }
            }
            let _ = extension.create_subkey("OpenWithProgids").and_then(|(list, _)| list.delete_value(ID));
        }
        match classes.delete_subkey_all(ID) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        notify();
        Ok(())
    }

    /// エクスプローラーのアイコンをすぐに変える
    fn notify() {
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) }
    }
}

#[cfg(windows)]
pub use windows::*;

#[cfg(not(windows))]
mod other {
    use std::io;

    pub fn is_registered() -> bool {
        false
    }
    pub fn register() -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub fn unregister() -> io::Result<()> {
        Ok(())
    }
}

#[cfg(not(windows))]
pub use other::*;
