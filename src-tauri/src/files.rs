//! ファイルの読み書き。Tauri には頼らない
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const README: &str = include_str!("../../extensions/README.md");
const TYPES: [&str; 9] = ["ora", "json", "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp"];

/// 画面から読み書きできるのは、このアプリが扱う種類だけ
pub fn check_type(path: &Path) -> Result<(), String> {
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    if TYPES.contains(&extension.as_str()) { Ok(()) } else { Err("扱えない種類のファイルです".into()) }
}

pub fn with_extension(path: PathBuf, extension: &str) -> PathBuf {
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case(extension)) {
        return path;
    }
    let mut name = path.into_os_string();
    name.push(".");
    name.push(extension);
    name.into()
}

/// 書き終えるまで元のファイルは置き換わらない
pub fn replace(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?.to_os_string();
    name.push(".ccpaint-tmp");
    let temporary = path.with_file_name(name);
    let result = File::create(&temporary)
        .and_then(|mut file| {
            file.write_all(data)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

pub fn percent_decode(text: &str) -> Result<String, String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        if byte != b'%' {
            bytes.push(byte);
            continue;
        }
        let mut digit = || rest.next().and_then(|b| (b as char).to_digit(16));
        let (Some(high), Some(low)) = (digit(), digit()) else { return Err("保存先を読み取れません".into()) };
        bytes.push((high * 16 + low) as u8);
    }
    String::from_utf8(bytes).map_err(|e| e.to_string())
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct ExtensionFile {
    /// 「brushes/pen.ts」の形
    file: String,
    /// 更新された時刻と大きさ。変わったら読み直す
    version: String,
}

/// フォルダの外を指す名前を通さない
pub fn is_extension(file: &str) -> bool {
    let Some((kind, name)) = file.split_once('/') else { return false };
    matches!(kind, "brushes" | "filters") && name.len() > 3 && name.ends_with(".ts") && !name.ends_with(".d.ts")
        && !name.contains(['/', '\\', ':'])
}

/// フォルダがなければ空
pub fn list_extensions(folder: &Path) -> io::Result<Vec<ExtensionFile>> {
    let mut found = vec![];
    for kind in ["brushes", "filters"] {
        let entries = match fs::read_dir(folder.join(kind)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        for entry in entries {
            let entry = entry?;
            let file = format!("{kind}/{}", entry.file_name().to_string_lossy());
            // 一覧を読んだ直後に消えたり書き換えられたりしたものは、次に読む
            let Ok(data) = entry.metadata() else { continue };
            if !data.is_file() || !is_extension(&file) {
                continue;
            }
            let time = data.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
            found.push(ExtensionFile { file, version: format!("{}-{}", time.as_nanos(), data.len()) });
        }
    }
    found.sort_by(|a, b| a.file.cmp(&b.file));
    Ok(found)
}

pub fn prepare_extensions(folder: &Path) -> io::Result<()> {
    for kind in ["brushes", "filters"] {
        fs::create_dir_all(folder.join(kind))?;
    }
    let readme = folder.join("README.md");
    if readme.exists() { Ok(()) } else { fs::write(readme, README) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("ccpaint-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn 上書きしても一時ファイルを残さない() {
        let folder = folder("replace");
        let path = folder.join("絵.ora");
        replace(&path, b"1").unwrap();
        replace(&path, b"22").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"22");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        assert!(replace(&folder.join("ない/絵.ora"), b"1").is_err());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn 拡張だけを一覧にする() {
        let folder = folder("list");
        assert_eq!(list_extensions(&folder).unwrap(), vec![]);
        prepare_extensions(&folder).unwrap();
        for file in ["brushes/a.ts", "brushes/a.d.ts", "brushes/memo.txt", "filters/b.ts"] {
            fs::write(folder.join(file), "x").unwrap();
        }
        let names: Vec<_> = list_extensions(&folder).unwrap().into_iter().map(|f| f.file).collect();
        assert_eq!(names, ["brushes/a.ts", "filters/b.ts"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn フォルダの外は読ませない() {
        for file in ["brushes/../../a.ts", "brushes/..\\a.ts", "src/a.ts", "brushes/c:a.ts", "a.ts", "brushes/.ts"] {
            assert!(!is_extension(file), "{file}");
        }
        assert!(check_type(Path::new("a.exe")).is_err());
        assert!(check_type(Path::new("a.ORA")).is_ok());
    }

    #[test]
    fn 名前を整える() {
        assert_eq!(with_extension("a.b".into(), "ora"), PathBuf::from("a.b.ora"));
        assert_eq!(with_extension("a.ORA".into(), "ora"), PathBuf::from("a.ORA"));
        assert_eq!(percent_decode("C%3A%5C%E7%B5%B5%20.ora").unwrap(), "C:\\絵 .ora");
        assert!(percent_decode("%E").is_err());
    }
}
