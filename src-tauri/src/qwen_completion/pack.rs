use super::{check, wide, Handle, Job};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::OnceLock,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Networking::WinHttp::*, Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
};

#[derive(Deserialize)]
pub(super) struct Asset<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub description: &'a str,
    pub directory: &'a str,
    pub model: &'a str,
    pub model_bytes: u64,
    pub left: usize,
    pub right: usize,
    pub long_left: Option<usize>,
    #[serde(default)]
    pub recommended: bool,
    pub tag: &'a str,
    pub name: &'a str,
    pub bytes: u64,
    sha256: &'a str,
}

pub(super) fn assets() -> &'static [Asset<'static>] {
    static ASSETS: OnceLock<Vec<Asset<'static>>> = OnceLock::new();
    ASSETS.get_or_init(|| {
        serde_json::from_str(include_str!("../qwen-pack.json"))
            .expect("built-in completion model catalog")
    })
}

#[derive(Clone, Copy, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum Progress {
    Download { percent: u64 },
    Verify,
    Unpack,
}

pub(super) fn ready(dir: &Path, asset: &Asset) -> bool {
    dir.join(asset.model)
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() == asset.model_bytes)
        && ["llama-server.exe", "llama.dll", "ggml.dll", "ggml-base.dll"]
            .iter()
            .all(|name| dir.join(name).is_file())
}

pub(super) fn install(
    destination: &Path,
    source: Option<&Path>,
    asset: &Asset,
    report: &impl Fn(Progress),
) -> Result<(), String> {
    let parent = destination
        .parent()
        .ok_or("Нет папки данных для установки модели")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let stage = Stage::create(parent.join(format!(".install-{}", asset.directory)))?;
    let archive = stage.0.join("pack.zip");
    if let Some(source) = source {
        let file = File::open(source).map_err(|e| e.to_string())?;
        report(Progress::Verify);
        save_verified(file, &archive, asset, |_| {})?;
    } else {
        report(Progress::Download { percent: 0 });
        download(&archive, asset, report)?;
    }
    report(Progress::Unpack);
    unpack(&stage.0)?;
    let extracted = stage.0.join("ai-completion");
    if !ready(&extracted, asset) {
        return Err("Пакет модели распакован не полностью".into());
    }
    // A retry can replace app-owned files from an incomplete earlier installation.
    remove_stage(destination)?;
    fs::rename(extracted, destination).map_err(|e| e.to_string())
}

fn save_verified(
    mut source: impl Read,
    path: &Path,
    asset: &Asset,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let mut file = File::create_new(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut bytes = 0_u64;
    let mut buffer = vec![0; 256 * 1024];
    loop {
        let count = source.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        bytes += count as u64;
        if bytes > asset.bytes {
            return Err("Размер архива Qwen не совпадает с ожидаемым".into());
        }
        hash.update(&buffer[..count]);
        file.write_all(&buffer[..count])
            .map_err(|e| e.to_string())?;
        progress(bytes);
    }
    if bytes != asset.bytes || format!("{:x}", hash.finalize()) != asset.sha256 {
        return Err("Пакет Qwen повреждён или относится к другой версии".into());
    }
    file.sync_all().map_err(|e| e.to_string())
}

fn download(path: &Path, asset: &Asset, report: &impl Fn(Progress)) -> Result<(), String> {
    let resource = format!(
        "/Boodoochai/belemde-releases/releases/download/{}/{}",
        asset.tag, asset.name
    );
    // The URL is built into the application. WinHTTP applies the user's Windows proxy settings.
    let session = Handle::new(unsafe {
        WinHttpOpen(
            wide("belemde").as_ptr(),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        )
    })?;
    check(unsafe { WinHttpSetTimeouts(session.0, 15000, 15000, 30000, 30000) })?;
    let connection =
        Handle::new(unsafe { WinHttpConnect(session.0, wide("github.com").as_ptr(), 443, 0) })?;
    let request = Handle::new(unsafe {
        WinHttpOpenRequest(
            connection.0,
            wide("GET").as_ptr(),
            wide(&resource).as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE,
        )
    })?;
    let policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
    check(unsafe {
        WinHttpSetOption(
            request.0,
            WINHTTP_OPTION_REDIRECT_POLICY,
            (&policy as *const u32).cast(),
            4,
        )
    })?;
    check(unsafe { WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) })?;
    check(unsafe { WinHttpReceiveResponse(request.0, null_mut()) })?;
    let mut status = 0_u32;
    let mut len = 4;
    check(unsafe {
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&mut status as *mut u32).cast(),
            &mut len,
            null_mut(),
        )
    })?;
    if status != 200 {
        return Err(format!("Загрузка пакета Qwen завершилась с HTTP {status}"));
    }

    struct Body<'a>(&'a Handle, Instant);
    impl Read for Body<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.1.elapsed() > Duration::from_secs(1800) {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Истекло время загрузки Qwen",
                ));
            }
            let mut count = 0;
            if unsafe {
                WinHttpReadData(
                    self.0 .0,
                    buf.as_mut_ptr().cast(),
                    buf.len() as u32,
                    &mut count,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(count as usize)
        }
    }
    let last = std::cell::Cell::new(0);
    save_verified(Body(&request, Instant::now()), path, asset, |bytes| {
        let percent = bytes * 100 / asset.bytes;
        if last.replace(percent) != percent {
            report(Progress::Download { percent });
        }
    })
}

fn unpack(stage: &Path) -> Result<(), String> {
    let windows = std::env::var_os("SystemRoot").ok_or("Не найден системный PowerShell")?;
    let exe = PathBuf::from(windows).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let args = [
        "-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $d = [System.IO.Directory]::GetCurrentDirectory(); [System.IO.Compression.ZipFile]::ExtractToDirectory([System.IO.Path]::Combine($d,'pack.zip'),$d)",
    ].map(str::to_owned);
    let job = Job::new()?;
    let mut child = job.spawn(
        exe.to_str().ok_or("Неверный путь к PowerShell")?,
        &args,
        stage,
        None,
    )?;
    child.stdin.take();
    child.stdout.take();
    child.stderr.take();
    let start = Instant::now();
    loop {
        if let Some(code) = child.try_wait()? {
            return if code == 0 {
                Ok(())
            } else {
                Err("Не удалось распаковать Qwen. Проверьте свободное место.".into())
            };
        }
        if start.elapsed() >= Duration::from_secs(180) {
            job.kill();
            let _ = child.wait();
            return Err("Истекло время распаковки пакета Qwen".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
}

struct Stage(PathBuf);
impl Stage {
    fn create(path: PathBuf) -> Result<Self, String> {
        remove_stage(&path)?;
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = remove_stage(&self.0);
    }
}

fn remove_stage(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
        Ok(meta) if meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {
            fs::remove_dir_all(path).map_err(|e| e.to_string())
        }
        Ok(_) => Err("Путь установки Qwen должен указывать на обычную папку".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir() -> Stage {
        let mut id = [0_u8; 8];
        getrandom::fill(&mut id).unwrap();
        Stage::create(
            std::env::temp_dir().join(format!("belemde-qwen-test-{}", u64::from_ne_bytes(id))),
        )
        .unwrap()
    }

    #[test]
    fn download_verification_rejects_short_long_and_modified_input() {
        let root = test_dir();
        let expected = Asset {
            id: "test",
            label: "Test",
            description: "",
            directory: "test",
            model: "test.gguf",
            model_bytes: 3,
            left: 800,
            right: 120,
            long_left: None,
            recommended: false,
            tag: "v0.0.0",
            name: "test.zip",
            bytes: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        for (name, data) in [
            ("short", &b"ab"[..]),
            ("long", b"abcd"),
            ("changed", b"abd"),
        ] {
            assert!(save_verified(data, &root.0.join(name), &expected, |_| {}).is_err());
        }
        assert!(save_verified(&b"abc"[..], &root.0.join("valid"), &expected, |_| {}).is_ok());
    }

    #[test]
    #[ignore = "installs the real package from disk or the public release and starts llama.cpp"]
    fn install_real_qwen_pack_and_predict() {
        let root = test_dir();
        let profile = root.0.join("профиль Qwen");
        let manager = super::super::Manager::new(&profile, &root.0);
        let model = std::env::var("BELEMDE_QWEN_MODEL").unwrap_or_else(|_| "q4".into());
        assert!(!manager.models().iter().find(|info| info.id == model).unwrap().installed);
        let source = std::env::var_os("BELEMDE_QWEN_ARCHIVE").map(PathBuf::from);
        manager
            .install(&model, source.as_deref(), |progress| {
                if let Progress::Download { percent } = progress {
                    if percent % 20 == 0 {
                        println!("Download {percent}%");
                    }
                }
            })
            .unwrap();
        assert!(manager.models().iter().find(|info| info.id == model).unwrap().installed);
        let asset = assets().iter().find(|asset| asset.id == model).unwrap();
        assert!(!profile.join("qwen").join(format!(".install-{}", asset.directory)).exists());
        // A second installation request reuses the verified local files.
        manager
            .install(&model, None, |_| panic!("already installed"))
            .unwrap();
        let mut streamed = String::new();
        let line = manager
            .suggest(super::super::SuggestionRequest {
                model,
                request_id: 1,
                prefix: "def total(values):\n    return ".into(),
                suffix: "\n".into(),
                parallel: false,
                alternate: false,
            }, true, |chunk| streamed = chunk.to_owned())
            .unwrap();
        assert!(
            line.as_deref()
                .is_some_and(|text| text.contains("sum(values)")),
            "{line:?}"
        );
        assert!(streamed.contains("sum(values)"));
        manager.stop().unwrap();
        println!("Verified Qwen archive, profile installation and CPU completion");
    }
}
