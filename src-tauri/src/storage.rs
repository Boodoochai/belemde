use std::{fs, io::Write, path::Path};
pub fn save_checked(
    path: &Path,
    bytes: &[u8],
    expected_hash: Option<&str>,
) -> Result<String, String> {
    if !path.exists() && expected_hash.is_some() {
        return Err("CONFLICT: файл был удалён или перемещён. Используйте «Сохранить как».".into());
    }
    if path.exists() {
        if expected_hash.is_none() {
            return Err(
                "CONFLICT: файл появился на диске. Выберите его ещё раз, чтобы подтвердить замену."
                    .into(),
            );
        }
        if let Some(expected) = expected_hash {
            if crate::runner::hash(&fs::read(path).map_err(|e| e.to_string())?) != expected {
                return Err(
                    "CONFLICT: файл изменён снаружи. Откройте его заново или используйте «Сохранить как»."
                        .into(),
                );
            }
        }
        if fs::metadata(path)
            .map_err(|e| e.to_string())?
            .permissions()
            .readonly()
        {
            return Err("Файл доступен только для чтения".into());
        }
    }
    atomic_write(path, bytes)?;
    Ok(crate::runner::hash(bytes))
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    #[cfg(not(windows))]
    if fs::metadata(path).is_ok_and(|metadata| metadata.permissions().readonly()) {
        return Err("Файл доступен только для чтения.".into());
    }
    let parent = path.parent().ok_or("No parent")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(
        ".sportide-{}-{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    if let Err(error) = f.write_all(bytes).and_then(|_| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(&tmp);
        return Err(error.to_string());
    }
    drop(f);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let a: Vec<u16> = tmp.as_os_str().encode_wide().chain(Some(0)).collect();
        let b: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe {
            MoveFileExW(
                a.as_ptr(),
                b.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            let e = std::io::Error::last_os_error().to_string();
            let _ = fs::remove_file(tmp);
            return Err(e);
        }
    }
    #[cfg(not(windows))]
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(tmp);
        return Err(error.to_string());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn atomic_unicode_conflict_readonly() {
        let dir = crate::runner::own_root().join(".data/storage-test/Кириллица с пробелами");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!(
            "main-{}.py",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let initial = "print('Привет 🐍')\r\n".as_bytes();
        let hash = save_checked(&path, initial, None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), initial);
        let external = b"external change\n";
        atomic_write(&path, external).unwrap();
        assert!(save_checked(&path, b"overwrite", Some(&hash))
            .unwrap_err()
            .contains("снаружи"));
        assert_eq!(fs::read(&path).unwrap(), external);
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions).unwrap();
        assert!(save_checked(&path, b"overwrite", None).is_err());
        assert_eq!(fs::read(&path).unwrap(), external);
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&path, permissions).unwrap();
        let final_text = "Финальная версия\n".as_bytes();
        save_checked(&path, final_text, Some(&crate::runner::hash(external))).unwrap();
        assert_eq!(fs::read(&path).unwrap(), final_text);
    }
}
