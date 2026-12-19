#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod update;
mod window_startup;
use serde_json::{json, Value};
use sport_ide_core::{
    bundles, codeforces, companion, contest, debugger, lsp, qwen_completion,
    product::{self, Batch, FileAccess, FileData},
    runner::{self, Tool},
    workbench,
};
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Emitter, Manager};

struct AppState {
    data: PathBuf,
    access: FileAccess,
    session_write: Mutex<()>,
    cancel: workbench::Gate,
    allow_close: AtomicBool,
    local_app_data: Option<PathBuf>,
    theme: Option<String>,
    _profile_lock: fs::File,
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn lsp_available(manager: tauri::State<lsp::Manager>) -> bool {
    manager.available()
}
#[tauri::command]
fn qwen_models(manager: tauri::State<qwen_completion::Manager>) -> Vec<qwen_completion::ModelInfo> {
    manager.models()
}
#[tauri::command]
async fn qwen_install(model: String, archive: Option<String>, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let archive = archive.as_deref().map(|path| app.state::<AppState>().access.allowed_path(path)).transpose()?;
        app.state::<qwen_completion::Manager>().install(&model, archive.as_deref(), |progress| {
            let _ = app.emit("qwen-install-progress", progress);
        })
    }).await
}
#[tauri::command]
async fn qwen_warm(model: String, parallel: bool, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || app.state::<qwen_completion::Manager>().warm(&model, parallel)).await
}
#[tauri::command]
async fn qwen_stop(app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || app.state::<qwen_completion::Manager>().stop()).await
}
#[tauri::command]
async fn qwen_suggest(
    request: qwen_completion::SuggestionRequest,
    progress: tauri::ipc::Channel<String>,
    stream: bool,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    blocking(move || app.state::<qwen_completion::Manager>().suggest(request, stream, |text| {
        let _ = progress.send(text.to_owned());
    })).await
}
#[tauri::command]
fn qwen_cancel(request_id: u32, manager: tauri::State<qwen_completion::Manager>) {
    manager.cancel(request_id);
}
#[tauri::command]
fn print_document(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}
#[tauri::command]
async fn format_python(
    python: String,
    source: String,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<lsp::Manager>().format_python(&python, &source)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn lsp_start(language: String, tool: Tool, app: tauri::AppHandle) -> Result<Value, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<lsp::Manager>().start(
            &language,
            tool,
            Arc::new(move |event| {
                let _ = handle.emit("lsp-event", event);
            }),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn lsp_document(
    server: String,
    document_id: String,
    path: Option<String>,
    folder: Option<String>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let path = path
            .as_deref()
            .map(|p| state.access.allowed_path(p))
            .transpose()?;
        let folder = folder
            .as_deref()
            .map(|p| state.access.allowed_folder(p))
            .transpose()?;
        app.state::<lsp::Manager>().document(
            &server,
            &document_id,
            path.as_deref(),
            folder.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn lsp_send(
    server: String,
    message: String,
    manager: tauri::State<lsp::Manager>,
) -> Result<(), String> {
    manager.send(&server, &message)
}
#[tauri::command]
fn lsp_stop(server: String, manager: tauri::State<lsp::Manager>) -> Result<(), String> {
    manager.stop(&server)
}
#[tauri::command]
fn lsp_shutdown(manager: tauri::State<lsp::Manager>) {
    manager.shutdown();
}
#[tauri::command]
async fn lsp_definition(
    server: String,
    uri: String,
    app: tauri::AppHandle,
) -> Result<FileData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<lsp::Manager>()
            .definition(&server, &uri, &app.state::<AppState>().access)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn contest(
    action: String,
    root: Option<String>,
    parent: Option<String>,
    contest: Option<contest::Contest>,
    file_edit: Option<contest::FileEdit>,
    resolutions: Option<Vec<contest::FileResolution>>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<contest::Manager>();
        let state = app.state::<AppState>();
        let root = root.as_deref().unwrap_or("");
        match action.as_str() {
            "catalog" => serde_json::to_value(manager.catalog()?).map_err(|e| e.to_string()),
            "create" => {
                let parent = parent.unwrap_or(manager.catalog()?.parent);
                serde_json::to_value(manager.create(
                    &parent,
                    contest.ok_or("Нет данных контеста")?,
                    &state.access,
                )?)
                .map_err(|e| e.to_string())
            }
            "open" => {
                serde_json::to_value(manager.open(root, &state.access)?).map_err(|e| e.to_string())
            }
            "save" => serde_json::to_value(manager.save(
                root,
                contest.ok_or("Нет данных контеста")?,
                &state.access,
            )?)
            .map_err(|e| e.to_string()),
            "file-conflicts" => serde_json::to_value(manager.file_conflicts(root, contest, &state.access)?)
                .map_err(|e| e.to_string()),
            "resolve-files" => serde_json::to_value(manager.resolve_files(root, contest,
                resolutions.ok_or("Нет решений по файлам")?, &state.access)?).map_err(|e| e.to_string()),
            "file-edit" => serde_json::to_value(manager.edit_file(root, file_edit.ok_or("Нет операции с файлом")?, &state.access)?)
                .map_err(|e| e.to_string()),
            "backup" => {
                manager.backup(root, &contest.ok_or("Нет данных контеста")?)?;
                Ok(Value::Null)
            }
            "recovery" => serde_json::to_value(manager.recovery(root)?).map_err(|e| e.to_string()),
            "release" => {
                manager.release(root)?;
                Ok(Value::Null)
            }
            "draft" => {
                manager.draft()?;
                Ok(Value::Null)
            }
            _ => Err("Неизвестное действие контеста".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn initial(app: tauri::AppHandle) -> Result<Value, String> {
    blocking(move || {
        let state=app.state::<AppState>();

    let (session, warning) = product::read_session(&state.data, &state.access);
    Ok(
        json!({"version":env!("CARGO_PKG_VERSION"), "session":session, "warning":warning, "theme":state.theme, "data_dir":state.data,
               "update_mode":app.config().plugins.0.contains_key("updater").then(|| app.state::<update::Updates>().mode)}),
    )

    }).await
}

#[tauri::command]
async fn companion(
    action: String,
    port: Option<u16>,
    ids: Option<Vec<String>>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<companion::Manager>()
            .command(&action, port, ids.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn codeforces_statement(url: String, app: tauri::AppHandle) -> Result<codeforces::Statement, String> {
    blocking(move || codeforces::statement(&app.state::<AppState>().data, &url)).await
}

#[tauri::command]
async fn codeforces_submissions(contest: String, handle: String, page: Option<u32>) -> Result<Vec<codeforces::Submission>, String> {
    blocking(move || codeforces::submissions(&contest, &handle, page.unwrap_or(1))).await
}
#[tauri::command]
async fn codeforces_round(contest: String, standings: bool) -> Result<Value, String> {
    blocking(move || codeforces::public_round(&contest, standings)).await
}
#[tauri::command]
async fn codeforces_monitor(request: codeforces::MonitorRequest) -> Result<Value, String> {
    blocking(move || codeforces::contest_monitor(request)).await
}
#[tauri::command]
async fn codeforces_catalog() -> Result<Value, String> {
    blocking(codeforces::catalog).await
}
#[tauri::command]
async fn codeforces_virtual(contest: String, handle: String) -> Result<Value, String> {
    blocking(move || codeforces::virtual_round(&contest, &handle)).await
}

#[tauri::command]
async fn codeforces_link(action: String, request: Option<Value>, app: tauri::AppHandle) -> Result<Value, String> {
    blocking(move || app.state::<companion::Manager>().codeforces(&action, request.unwrap_or(Value::Null))).await
}

#[tauri::command]
async fn portable_bundle(
    action: String, path: String, expected_hash: Option<String>, parent: Option<String>,
    contest: Option<contest::Contest>, settings: Option<Value>, app: tauri::AppHandle,
) -> Result<Value, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        match action.as_str() {
            "export-contest" | "export-settings" => {
                transfer_target(&path, &state.data)?;
                let bytes = if action == "export-contest" {
                    bundles::ContestArchive::pack(&state.data, contest.ok_or("Откройте контест")?)?
                } else {
                    bundles::pack_settings(settings.ok_or("Нет настроек для экспорта")?)?
                };
                Ok(json!(state.access.save_transfer(&path, &bytes, expected_hash.as_deref())?))
            }
            "import-settings" => bundles::unpack_settings(&state.access.read_transfer(&path)?),
            "preview-contest" | "import-contest" => {
                let bytes = state.access.read_transfer(&path)?;
                let hash = runner::hash(&bytes);
                let archive = bundles::ContestArchive::unpack(&bytes)?;
                if action == "preview-contest" {
                    return Ok(json!({"hash":hash,"summary":archive.summary()}));
                }
                if expected_hash.as_deref() != Some(hash.as_str()) {
                    return Err("Архив изменился. Просмотрите его ещё раз.".into());
                }
                let manager = app.state::<contest::Manager>();
                let parent = parent.unwrap_or(manager.catalog()?.parent);
                archive.install_statements(&state.data)?;
                serde_json::to_value(manager.create(&parent, archive.contest, &state.access)?).map_err(|e| e.to_string())
            }
            _ => Err("Неизвестное действие с архивом".into()),
        }
    }).await
}

#[tauri::command]
fn open_codeforces_extension(app: tauri::AppHandle) -> Result<(), String> {
    let folder = app.path().resource_dir().map_err(|error| error.to_string())?.join("browser-extension");
    if !folder.join("manifest.json").is_file() {
        return Err("В этой поставке не найдена папка browser-extension.".into());
    }
    shell_open(&folder.to_string_lossy())
}

#[tauri::command]
async fn read_file(path: String, app: tauri::AppHandle) -> Result<FileData, String> {
    blocking(move || {
        let state=app.state::<AppState>();

    state.access.read(&path)

    }).await
}

#[tauri::command]
async fn choose_folder(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
    let access = state.access.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use windows::{
            core::w,
            Win32::{Foundation::HWND, System::Com::*, UI::Shell::*},
        };
        struct ComGuard;
        impl Drop for ComGuard {
            fn drop(&mut self) {
                unsafe {
                    CoUninitialize();
                }
            }
        }
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|e| e.to_string())?;
            let _com = ComGuard;
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| e.to_string())?;
            let options = dialog.GetOptions().map_err(|e| e.to_string())?;
            dialog
                .SetOptions(
                    options
                        | FOS_PICKFOLDERS
                        | FOS_FORCEFILESYSTEM
                        | FOS_PATHMUSTEXIST
                        | FOS_NOCHANGEDIR,
                )
                .map_err(|e| e.to_string())?;
            dialog
                .SetTitle(w!("Открыть папку"))
                .map_err(|e| e.to_string())?;
            if let Err(error) = dialog.Show(Some(HWND(owner as _))) {
                return if error.code().0 as u32 == 0x800704c7 {
                    Ok(None)
                } else {
                    Err(error.to_string())
                };
            }
            let result = dialog.GetResult().map_err(|e| e.to_string())?;
            let text = result
                .GetDisplayName(SIGDN_FILESYSPATH)
                .map_err(|e| e.to_string())?;
            let path = text.to_string().map_err(|e| e.to_string());
            CoTaskMemFree(Some(text.0 as _));
            let path = access.grant_folder(std::path::Path::new(&path?))?;
            Ok(Some(path.to_string_lossy().into_owned()))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn read_folder(path: String, state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let access = state.access.clone();
    tauri::async_runtime::spawn_blocking(move || access.read_folder(&path))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_file(
    path: String,
    text: String,
    expected_hash: Option<String>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    blocking(move || {
        let state=app.state::<AppState>();

    if product::private_write_target(&state.data, std::path::Path::new(&path)) {
        return Err("Это служебная папка belemde. Сохраните решение в другой папке через «Сохранить как».".into());
    }
    state.access.save(&path, &text, expected_hash.as_deref())

    }).await
}

#[tauri::command]
async fn persist(session: Value, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state=app.state::<AppState>();

    let _guard = state
        .session_write
        .lock()
        .map_err(|_| "Session write lock")?;
    product::write_session(&state.data, &session)

    }).await
}

#[tauri::command]
async fn checkpoint(session: Value, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state=app.state::<AppState>();

    let _guard = state
        .session_write
        .lock()
        .map_err(|_| "Session write lock")?;
    product::checkpoint(&state.data, &session)

    }).await
}

#[tauri::command]
async fn previous_workspace(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    blocking(move || {
        let state=app.state::<AppState>();

    product::previous_workspace(&state.data, &state.access)

    }).await
}

#[tauri::command]
async fn checkpoint_draft(session: Value, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state=app.state::<AppState>();

    let _guard = state
        .session_write
        .lock()
        .map_err(|_| "Session write lock")?;
    product::checkpoint_draft(&state.data, &session)

    }).await
}

#[tauri::command]
async fn previous_draft(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    blocking(move || {
        let state=app.state::<AppState>();

    product::previous_draft(&state.data, &state.access)

    }).await
}

#[tauri::command]
async fn archive_recovery(session: Value, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state=app.state::<AppState>();

    let _guard = state
        .session_write
        .lock()
        .map_err(|_| "Session write lock")?;
    product::archive_recovery(&state.data, &session)

    }).await
}

#[tauri::command]
async fn recovered_drafts(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    blocking(move || {
        let state=app.state::<AppState>();

    product::recovered_drafts(&state.data, &state.access)

    }).await
}

#[tauri::command]
async fn compare_output(
    row: Value,
    expected: Option<String>,
    checker: runner::Checker,
    alternatives: Option<Vec<String>>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        product::check_output_answers(&row, expected.as_deref(), alternatives.as_deref().unwrap_or_default(), &checker)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn read_workspace(
    path: String,
    state: tauri::State<'_, AppState>,
) -> Result<FileData, String> {
    let access = state.access.clone();
    tauri::async_runtime::spawn_blocking(move || access.read_workspace(&path))
        .await
        .map_err(|e| e.to_string())?
}
fn transfer_target(path: &str, data: &std::path::Path) -> Result<(), String> {
    if product::private_write_target(data, std::path::Path::new(path)) {
        return Err("Выберите папку за пределами служебных файлов belemde".into());
    }
    Ok(())
}
#[tauri::command]
async fn save_workspace(
    path: String,
    text: String,
    expected_hash: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let access = state.access.clone();
    let data = state.data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        transfer_target(&path, &data)?;
        if !bundles::valid_workspace(&text) {
            return Err("Неверный формат сеанса".into());
        }
        access.save_transfer(&path, text.as_bytes(), expected_hash.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_tests(
    path: String,
    tests: Value,
    expected_hash: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let access = state.access.clone();
    let data = state.data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        transfer_target(&path, &data)?;
        access.save_transfer(
            &path,
            &bundles::tests_zip(&tests)?,
            expected_hash.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_output(
    path: String,
    text: String,
    expected_hash: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let access = state.access.clone();
    let data = state.data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        transfer_target(&path, &data)?;
        if text.len() > 4 * 1024 * 1024 {
            return Err("Текст вывода превышает лимит".into());
        }
        access.save_transfer(&path, text.as_bytes(), expected_hash.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn discover_tools(state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let data = state.data.clone();
    let local = state.local_app_data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        serde_json::to_value(product::discover(&data, local.as_deref())).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn probe(tool: Tool, language: Option<String>, state: tauri::State<'_, AppState>) -> Result<String, String> {
    let data = state.data.clone();
    tauri::async_runtime::spawn_blocking(move || match language {
        Some(language) => product::verify_tool(&language, &tool, &data),
        None => product::probe(&tool, &data),
    })
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn choose_file(
    kind: String,
    suggested: Option<String>,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> Result<Option<Value>, String> {
    if !matches!(
        kind.as_str(),
        "open"
            | "save"
            | "tool"
            | "workspace-open"
            | "workspace-save"
            | "archive-save"
            | "archive-open"
            | "bundle-open"
            | "bundle-save"
            | "output-save"
    ) {
        return Err("Неизвестное действие".into());
    }
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
    let save = kind == "save" || kind.ends_with("-save");
    let workspace = kind.starts_with("workspace-");
    let archive = kind.starts_with("archive-");
    let bundle = kind.starts_with("bundle-");
    let output = kind == "output-save";
    let tool = kind == "tool";
    let choice = tauri::async_runtime::spawn_blocking(move || {
        use std::{
            mem::{size_of, zeroed},
            os::windows::ffi::OsStrExt,
        };
        use windows_sys::Win32::UI::Controls::Dialogs::*;
        let mut buffer = vec![0u16; 32768];
        if let Some(name) = suggested {
            let name: Vec<u16> = std::ffi::OsStr::new(&name)
                .encode_wide()
                .take(32767)
                .collect();
            buffer[..name.len()].copy_from_slice(&name);
        }
        let filter: Vec<u16> = if tool {
            "Программы\0*.exe\0Все файлы\0*.*\0\0"
        } else if workspace {
            "Сеансы belemde\0*.sportide.json;*.json\0Все файлы\0*.*\0\0"
        } else if kind == "archive-open" {
            "ZIP-пакет Qwen\0*.zip\0\0"
        } else if archive {
            "ZIP-архивы тестов\0*.zip\0Все файлы\0*.*\0\0"
        } else if bundle {
            "Архивы belemde\0*.belemde-contest;*.belemde-settings\0Все файлы\0*.*\0\0"
        } else if output {
            "Текстовые файлы\0*.txt\0Все файлы\0*.*\0\0"
        } else {
            "Исходный код\0*.cpp;*.cc;*.cxx;*.h;*.hpp;*.py;*.txt\0Все файлы\0*.*\0\0"
        }
        .encode_utf16()
        .collect();
        let title: Vec<u16> = if tool {
            "Выберите компилятор или интерпретатор"
        } else if save {
            "Сохранить файл"
        } else {
            "Открыть файл"
        }
        .encode_utf16()
        .chain(Some(0))
        .collect();
        let mut ofn: OPENFILENAMEW = unsafe { zeroed() };
        ofn.lStructSize = size_of::<OPENFILENAMEW>() as u32;
        ofn.hwndOwner = owner as _;
        ofn.lpstrFile = buffer.as_mut_ptr();
        ofn.nMaxFile = buffer.len() as u32;
        ofn.lpstrFilter = filter.as_ptr();
        ofn.lpstrTitle = title.as_ptr();
        ofn.Flags = OFN_NOCHANGEDIR
            | OFN_PATHMUSTEXIST
            | if save {
                OFN_OVERWRITEPROMPT
            } else {
                OFN_FILEMUSTEXIST
            };
        let ok = unsafe {
            if save {
                GetSaveFileNameW(&mut ofn)
            } else {
                GetOpenFileNameW(&mut ofn)
            }
        };
        if ok == 0 {
            let error = unsafe { CommDlgExtendedError() };
            return if error == 0 {
                Ok(None)
            } else {
                Err(format!("Не удалось открыть диалог: {error}"))
            };
        }
        let end = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
        String::from_utf16(&buffer[..end])
            .map(Some)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(path) = choice else { return Ok(None) };
    if tool {
        return Ok(Some(json!({"path":path,"hash":null})));
    }
    if save && product::private_write_target(&state.data, std::path::Path::new(&path)) {
        return Err(
            "Выберите папку для своих решений за пределами служебных файлов belemde.".into(),
        );
    }
    let path = state.access.grant(std::path::Path::new(&path))?;
    let hash = if save && path.exists() {
        Some(state.access.hash_granted(&path.to_string_lossy())?)
    } else {
        None
    };
    Ok(Some(json!({"path":path,"hash":hash})))
}

#[tauri::command]
async fn run_batch(
    batch: Batch,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Value, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.cancel.lock().map_err(|_| "Run state lock")?;
        if slot.is_some() {
            return Err("Дождитесь завершения текущего запуска".into());
        }
        *slot = Some(cancel.clone());
    }
    let data = state.data.clone();
    let id = batch.id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let rows = product::execute_batch(
            batch,
            &data,
            &cancel,
            &|test, phase| {
                let _ = app.emit("run-progress", json!({"id":id,"test":test,"phase":phase}));
            },
            &|test, response| {
                let _ = app.emit(
                    "test-complete",
                    json!({"id":id,"test":test,"response":product::desktop_result(response)}),
                );
            },
        )?;
        Ok::<_, String>(Value::Array(
            rows.iter().map(product::desktop_result).collect(),
        ))
    })
    .await
    .map_err(|e| e.to_string());
    *state.cancel.lock().map_err(|_| "Run state lock")? = None;
    result?
}
#[tauri::command]
fn cancel(state: tauri::State<AppState>) {
    if let Ok(slot) = state.cancel.lock() {
        if let Some(c) = slot.as_ref() {
            c.store(true, Ordering::SeqCst);
        }
    }
}
#[tauri::command]
async fn workbench(
    action: String,
    spec: Option<workbench::Spec>,
    id: Option<String>,
    text: Option<String>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    blocking(move || {
        let manager=app.state::<workbench::Manager>();

    manager.command(&action, spec, id.as_deref(), text)

    }).await
}

#[tauri::command]
async fn debugger(action:String,spec:Option<debugger::Spec>,id:Option<String>,args:Option<Value>,app:tauri::AppHandle)->Result<Value,String>{
    blocking(move||app.state::<debugger::Manager>().command(&action,spec,id.as_deref(),args.unwrap_or(json!({})))).await
}
#[tauri::command]
async fn history(action:String,key:String,text:Option<String>,reason:Option<String>,revision:Option<String>,app:tauri::AppHandle)->Result<Value,String>{
    blocking(move||app.state::<sport_ide_core::history::History>().command(&action,&key,text.as_deref(),reason.as_deref(),revision.as_deref())).await
}

#[tauri::command]
async fn close_window(window: tauri::Window, app: tauri::AppHandle) -> Result<(), String> {
    app.state::<window_startup::Startup>().save(&window);
    let handle=app.clone();
    blocking(move || {
        handle.state::<debugger::Manager>().shutdown();
        handle.state::<workbench::Manager>().shutdown();
        handle.state::<lsp::Manager>().shutdown();
        let _ = handle.state::<qwen_completion::Manager>().stop();
        handle.state::<companion::Manager>().shutdown();
        cancel(handle.state::<AppState>());
        Ok(())
    }).await?;
    app.state::<AppState>().allow_close.store(true, Ordering::SeqCst);
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_theme(
    theme: String, follow_system: bool, surface: String, text: String,
    window: tauri::WebviewWindow, startup: tauri::State<window_startup::Startup>,
) -> Result<(), String> {
    let appearance = window_startup::Appearance::new(&theme, follow_system, &surface, &text)?;
    startup.appearance(appearance);
    window.set_theme(appearance.theme()).map_err(|e| e.to_string())?;
    window.set_background_color(Some(appearance.color())).map_err(|e| e.to_string())
}

#[tauri::command]
fn window_ready(startup: tauri::State<window_startup::Startup>) {
    startup.ready.store(true, Ordering::Release);
}
#[tauri::command]
fn open_reference(topic: String) -> Result<(), String> {
    let url = match topic.as_str() {
        "python" => "https://www.python.org/downloads/windows/",
        "cpp" => "https://www.msys2.org/",
        "webview" => "https://developer.microsoft.com/en-us/microsoft-edge/webview2/",
        "companion" => "https://github.com/jmerle/competitive-companion#install",
        _ => return Err("Неизвестная ссылка".into()),
    };
    shell_open(url)
}

fn shell_open(target: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let operation: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let target: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(std::ptr::null_mut(), operation.as_ptr(), target.as_ptr(),
            std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
    };
    if result as isize <= 32 { Err("Не удалось открыть расположение.".into()) } else { Ok(()) }
}

// Explicit UI actions only; never interpret a URL or filename as a shell command.
#[tauri::command]
async fn open_location(kind: String, target: String, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<AppState>();
        shell_open(&product::open_location_target(&kind, &target, &state.access)?)
    }).await
}

fn show_startup_error(error: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let text: Vec<u16> = error.encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "belemde".encode_utf16().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_ICONERROR | MB_OK,
        );
    }
}

fn start() -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    let args: Vec<String> = std::env::args().collect();
    let value = |name: &str| {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let executable_dir = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .unwrap()
        .to_owned();
    let portable =
        args.iter().any(|a| a == "--portable") || executable_dir.join("portable.flag").is_file();
    let data = value("--data-dir").map(PathBuf::from).unwrap_or_else(|| {
        if portable {
            executable_dir.join("data")
        } else {
            local
                .clone()
                .unwrap_or_else(|| executable_dir.clone())
                .join(if option_env!("BELEMDE_WINDOWS_PREVIEW").is_some() {
                    "SportIDE Preview"
                } else {
                    "SportIDE Source"
                })
        }
    });
    if !data.is_absolute() {
        return Err("Папка данных должна быть задана абсолютным путём".into());
    }
    fs::create_dir_all(data.join("tmp"))
        .map_err(|e| format!("Не удалось создать папку данных: {e}"))?;
    let lock = fs::OpenOptions::new().read(true).write(true).create(true).share_mode(0).open(data.join("session.lock"))
        .map_err(|_| "Эта сессия belemde уже открыта или её папка недоступна. Закройте другое окно и попробуйте снова.".to_string())?;
    std::env::set_var("TEMP", data.join("tmp"));
    std::env::set_var("TMP", data.join("tmp"));
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", data.join("webview"));
    let (startup, window_preferences) = window_startup::Startup::load(&data);
    // WebView2 reads this while creating the controller, before its color API can take effect.
    std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", window_preferences.appearance.webview_background());
    let webdata = data.join("webview");
    tauri::Builder::default()
        .manage(startup)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::new(portable))
        .manage(qwen_completion::Manager::new(&data, &executable_dir))
        .manage(AppState {
            data,
            access: FileAccess::default(),
            session_write: Mutex::new(()),
            cancel: Arc::new(Mutex::new(None)),
            allow_close: AtomicBool::new(false),
            local_app_data: local,
            theme: value("--theme"),
            _profile_lock: lock,
        })
        .invoke_handler(tauri::generate_handler![
            initial,
            companion,
            codeforces_statement,
            codeforces_submissions,
            codeforces_link,
            codeforces_round,
            codeforces_monitor,
            codeforces_catalog,
            codeforces_virtual,
            portable_bundle,
            open_codeforces_extension,
            contest,
            lsp_available,
            qwen_models,
            qwen_install,
            qwen_warm,
            qwen_stop,
            qwen_suggest,
            qwen_cancel,
            lsp_start,
            lsp_document,
            lsp_send,
            lsp_stop,
            lsp_shutdown,
            lsp_definition,
            print_document,
            format_python,
            read_file,
            choose_folder,
            read_folder,
            save_file,
            persist,
            checkpoint,
            previous_workspace,
            checkpoint_draft,
            previous_draft,
            archive_recovery,
            recovered_drafts,
            compare_output,
            read_workspace,
            save_workspace,
            save_tests,
            save_output,
            choose_file,
            discover_tools,
            probe,
            run_batch,
            workbench,
            debugger,
            history,
            update::check_update,
            update::download_update,
            update::install_update,
            cancel,
            close_window,
            window_ready,
            set_theme,
            open_reference,
            open_location
        ])
        .setup(move |app| {
            let state = app.state::<AppState>();
            let tools = std::env::args()
                .collect::<Vec<_>>()
                .windows(2)
                .find(|a| a[0] == "--lsp-tools")
                .map(|a| PathBuf::from(&a[1]))
                .unwrap_or(
                    app.path()
                        .resource_dir()?
                        .join("language-tools/windows-x64"),
                );
            app.manage(sport_ide_core::history::History::new(&state.data));
            let debug_handle=app.handle().clone();
            app.manage(debugger::Manager::new(state.data.clone(),tools.clone(),state.cancel.clone(),Arc::new(move|v|{let _=debug_handle.emit("debug-change",v["data"].clone());})));
            app.manage(lsp::Manager::new(tools, state.data.clone()));
            app.manage(contest::Manager::new(state.data.clone()));
            let lab_handle = app.handle().clone();
            app.manage(workbench::Manager::new(
                state.data.clone(),
                state.cancel.clone(),
                Arc::new(move |event| {
                    let _ = lab_handle.emit("workbench-change", event);
                }),
            ));
            let handle = app.handle().clone();
            app.manage(companion::Manager::new(
                state.data.clone(),
                Arc::new(move |event| {
                    let _ = handle.emit("companion-change", event["data"].clone());
                }),
            ));
            let ([width, height], [min_width, min_height]) =
                window_preferences.sizes(app.primary_monitor().ok().flatten());
            let appearance = window_preferences.appearance;
            let script = format!("window.__belemdeAppearance = {};", serde_json::to_string(&appearance)?);
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("belemde")
            .inner_size(width, height)
            .min_inner_size(min_width, min_height)
            .prevent_overflow()
            .center()
            .visible(false)
            .maximized(window_preferences.mode == window_startup::Mode::Maximized)
            .theme(appearance.theme())
            .background_color(appearance.color())
            .disable_drag_drop_handler()
            .initialization_script(script)
            .on_page_load(|window, page| {
                if page.event() == tauri::webview::PageLoadEvent::Finished && page.url().scheme() != "about" {
                    let _ = window.show();
                }
            })
            .data_directory(webdata)
            .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let startup = window.state::<window_startup::Startup>();
                if !startup.ready.load(Ordering::Acquire) {
                    startup.save(window);
                    return;
                }
                if !state.allow_close.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .run(tauri::generate_context!())
        .map_err(|e| e.to_string())
}

fn main() {
    if std::env::args().any(|a| a == "--lsp-host") {
        if let Err(e) = lsp::cli() {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return;
    }
    // Real console protocol exits here: no window, browser, profile or dialogs initialized.
    if std::env::args().any(|a| a == "--runner-request" || a == "--checker-cases") {
        if let Err(error) = runner::cli() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    if let Err(error) = start() {
        show_startup_error(&error);
        std::process::exit(1);
    }
}
