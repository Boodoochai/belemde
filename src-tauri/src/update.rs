use serde::Serialize;
use std::time::Duration;
use tauri::{async_runtime::Mutex, AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

const RELEASES: &str = "https://github.com/Boodoochai/belemde-releases/releases/download";
const PORTABLE_TARGET: &str = "windows-x86_64-portable";

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Installed,
    Portable,
}

#[derive(Default)]
struct Candidate {
    update: Option<Update>,
    bytes: Option<Vec<u8>>,
}

pub struct Updates {
    pub mode: Mode,
    candidate: Mutex<Candidate>,
}

impl Updates {
    pub fn new(portable: bool) -> Self {
        use tauri::utils::{config::BundleType, platform::bundle_type};
        Self {
            mode: if portable || bundle_type() != Some(BundleType::Nsis) {
                Mode::Portable
            } else {
                Mode::Installed
            },
            candidate: Mutex::new(Candidate::default()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    version: String,
    portable_url: Option<Url>,
}

fn asset_url(version: &str, mode: Mode) -> Result<Url, url::ParseError> {
    let filename = match mode {
        Mode::Installed => format!("belemde_{version}_x64-setup.exe"),
        Mode::Portable => format!("belemde-{version}-windows-x64-portable-review.zip"),
    };
    Url::parse(&format!("{RELEASES}/v{version}/{filename}"))
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    state: State<'_, Updates>,
) -> Result<Option<Offer>, String> {
    let mut candidate = state.candidate.lock().await;
    let mut builder = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .configure_client(|client| client.https_only(true))
        // Tauri's default hook hides the window before ShellExecute. Keep it
        // usable if Windows rejects launch. Child processes use kill-on-close Jobs.
        .on_before_exit(|| {});
    if matches!(state.mode, Mode::Portable) {
        builder = builder.target(PORTABLE_TARGET);
    }
    let next = builder
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let Some(update) = next else {
        *candidate = Candidate::default();
        return Ok(None);
    };
    let expected = asset_url(&update.version, state.mode).map_err(|e| e.to_string())?;
    if update.download_url != expected {
        return Err("В манифесте указан неожиданный адрес файла обновления.".into());
    }
    let offer = Offer {
        version: update.version.clone(),
        portable_url: matches!(state.mode, Mode::Portable).then_some(expected),
    };
    if candidate.update.as_ref().is_none_or(|previous| {
        previous.version != update.version || previous.signature != update.signature
    }) {
        candidate.bytes = None;
    }
    candidate.update = Some(update);
    Ok(Some(offer))
}

#[tauri::command]
pub async fn download_update(
    version: String,
    app: AppHandle,
    state: State<'_, Updates>,
) -> Result<(), String> {
    if !matches!(state.mode, Mode::Installed) {
        return Err("Для этой копии доступен portable ZIP.".into());
    }
    let mut candidate = state.candidate.lock().await;
    let Some(mut update) = candidate.update.clone().filter(|item| item.version == version) else {
        return Err("Версия обновления изменилась. Проверьте её ещё раз.".into());
    };
    if candidate.bytes.is_some() {
        return Ok(());
    }
    update.timeout = Some(Duration::from_secs(300));
    let mut downloaded = 0u64;
    let mut shown_percent = None;
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                let Some(total) = total.filter(|size| *size > 0) else {
                    return;
                };
                let percent = (downloaded.saturating_mul(100) / total).min(100);
                if shown_percent != Some(percent) {
                    shown_percent = Some(percent);
                    let _ = app.emit("update-progress", percent);
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    candidate.bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn install_update(
    version: String,
    app: AppHandle,
    state: State<'_, Updates>,
) -> Result<(), String> {
    if !matches!(state.mode, Mode::Installed) {
        return Err("Для этой копии доступен portable ZIP.".into());
    }
    let mut candidate = state.candidate.lock().await;
    let Some(update) = candidate.update.clone().filter(|item| item.version == version) else {
        return Err("Версия обновления изменилась. Проверьте её ещё раз.".into());
    };
    let Some(bytes) = candidate.bytes.take() else {
        return Err("Сначала скачайте обновление.".into());
    };
    if let Some(window) = app.get_webview_window("main") {
        app.state::<super::window_startup::Startup>().save(&window.as_ref().window());
    }
    let result = super::blocking(move || {
        let state = app.state::<super::AppState>();
        let running = state.cancel.lock().map_err(|e| e.to_string())?;
        if running.is_some() {
            return Ok((bytes, Err("Дождитесь завершения запуска или отладки.".into())));
        }
        let installed = update.install(&bytes).map_err(|e| e.to_string());
        Ok((bytes, installed))
    })
    .await?;
    candidate.bytes = Some(result.0);
    result.1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an update channel and its signature-verification configuration"]
    fn published_update_verifies_both_assets() {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        let config: tauri::utils::config::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        context.config_mut().plugins = config.plugins;
        context.config_mut().version = Some("0.0.0".into());
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        tauri::async_runtime::block_on(async {
            for (mode, target) in [
                (Mode::Installed, "windows-x86_64"),
                (Mode::Portable, PORTABLE_TARGET),
            ] {
                let update = app
                    .updater_builder()
                    .target(target)
                    .timeout(Duration::from_secs(180))
                    .configure_client(|client| client.https_only(true))
                    .build()
                    .unwrap()
                    .check()
                    .await
                    .unwrap()
                    .expect("published update");
                assert_eq!(update.download_url, asset_url(&update.version, mode).unwrap());
                let bytes = update.download(|_, _| {}, || {}).await.unwrap();
                let mut wrong_version = update.clone();
                wrong_version.version = "99999.0.0".into();
                assert!(wrong_version.verify(&bytes).is_err());
                println!("Verified {target} {} ({} bytes)", update.version, bytes.len());
            }
        });
    }
}
