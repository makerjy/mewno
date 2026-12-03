mod capture;
mod engine;
mod lecture;
mod models;
mod notifications;
mod profile;
mod store;
use engine::Runtime;
use models::{Downloads, Transfer};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use store::{err, Result, Store};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
#[derive(Default)]
struct FinderImports(Mutex<Vec<String>>);
#[tauri::command]
fn take_imports(inbox: State<FinderImports>) -> Result<Vec<String>> {
    Ok(std::mem::take(&mut *inbox.0.lock().map_err(err)?))
}
struct AppState {
    capture: Arc<capture::Sessions>,
    store: Store,
    downloads: Arc<Downloads>,
    stop: Arc<AtomicBool>,
    worker: Mutex<Option<thread::JoinHandle<()>>>,
}
#[derive(Deserialize, Serialize, Clone)]
struct Options {
    #[serde(default)]
    save_only: bool,
    model: String,
    lang: String,
    mode: String,
    hint: String,
    cpu: bool,
}
#[derive(Serialize)]
struct Batch {
    added: usize,
    skipped: usize,
}
fn validate_options(s: &Store, o: &Options) -> Result<()> {
    let m = models::model(&o.model)?;
    if !models::path(s, &m).is_file() {
        return Err("모델 관리에서 사용할 모델을 먼저 받아 주세요.".into());
    }
    validate_metadata(o)
}
fn validate_metadata(o: &Options) -> Result<()> {
    models::model(&o.model)?;
    if !["auto", "ko", "en", "ja", "zh", "de", "fr", "es"].contains(&o.lang.as_str())
        || !["auto", "wav"].contains(&o.mode.as_str())
        || o.hint.chars().count() > 220
    {
        return Err("언어 또는 고급 설정을 확인해 주세요.".into());
    }
    Ok(())
}
fn queue(s: &Store, paths: Vec<String>, o: Options) -> Result<Batch> {
    validate_options(s, &o)?;
    let mut db = s.db()?;
    let tx = db.transaction().map_err(err)?;
    let mut added = 0;
    let total = paths.len();
    for source in paths {
        let path = fs::canonicalize(&source)
            .map_err(|_| format!("파일 위치를 확인해 주세요: {source}"))?;
        if !path.is_file() {
            return Err("폴더 대신 음성 또는 영상 파일을 선택해 주세요.".into());
        }
        let p = path.to_str().ok_or("파일 경로를 읽을 수 없어요.")?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        added+=tx.execute("INSERT INTO jobs(id,path,name,model,lang,mode,hint,cpu,status)
            SELECT ?,?,?,?,?,?,?,?,'queued' WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE path=? AND status NOT IN ('failed','cancelled','completed'))",
            params![uuid::Uuid::new_v4().to_string(),p,name,o.model,o.lang,o.mode,o.hint.trim(),o.cpu,p]).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(Batch {
        added,
        skipped: total - added,
    })
}
const MEDIA_EXTENSIONS: &[&str] = &[
    "m4a", "mp3", "wav", "aif", "aiff", "caf", "flac", "aac", "mp4", "mov", "m4v", "ogg", "opus",
    "webm", "mkv", "wma",
];

#[tauri::command]
fn paste_media() -> Result<Vec<String>> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_void, CStr};
        extern "C" {
            fn mewno_paste_files() -> *mut c_char;
            fn free(ptr: *mut c_void);
        }
        // The bridge returns an owned UTF-8 JSON buffer allocated by strndup.
        let ptr = unsafe { mewno_paste_files() };
        if ptr.is_null() {
            return Err("복사한 파일 정보를 읽을 수 없어요.".into());
        }
        let result =
            serde_json::from_slice::<Vec<String>>(unsafe { CStr::from_ptr(ptr) }.to_bytes());
        unsafe { free(ptr.cast()) };
        let mut paths = result.map_err(err)?;
        paths.retain(|path| {
            let file = Path::new(path);
            file.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    MEDIA_EXTENSIONS
                        .iter()
                        .any(|allowed| ext.eq_ignore_ascii_case(allowed))
                })
                && file.is_file()
        });
        Ok(paths)
    }
    #[cfg(not(target_os = "macos"))]
    Err("파일 붙여넣기는 현재 macOS에서 사용할 수 있어요.".into())
}
#[tauri::command]
async fn pick_media(app: tauri::AppHandle) -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("전사할 음성 · 영상 파일 선택")
            .add_filter("음성 · 영상", MEDIA_EXTENSIONS)
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .map(|p| {
                p.into_path()
                    .map_err(err)
                    .map(|p| p.to_string_lossy().into_owned())
            })
            .collect()
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn capture_devices(mode: String) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || capture::devices(mode))
        .await
        .map_err(err)?
}
#[tauri::command]
fn open_capture_privacy() -> Result<()> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy")
        .status()
        .map_err(err)?;
    if status.success() {
        Ok(())
    } else {
        Err("시스템 설정의 개인정보 보호 및 보안을 열어 주세요.".into())
    }
}
#[tauri::command]
fn capture_wave(state: State<AppState>, id: Option<String>) -> Result<Vec<[f32; 2]>> {
    Ok(state
        .capture
        .get(id.as_deref())?
        .status
        .lock()
        .map_err(err)?
        .wave
        .iter()
        .copied()
        .collect())
}
#[tauri::command]
fn transcribe_recording(state: State<AppState>, id: String, options: Options) -> Result<()> {
    start_saved_transcription(&state.store, &id, options)
}
fn start_saved_transcription(store: &Store, id: &str, mut options: Options) -> Result<()> {
    options.mode = "wav".into();
    validate_options(store, &options)?;
    let changed=store.db()?.execute("UPDATE jobs SET status='queued', model=?,lang=?,hint=?,cpu=?,mode='wav' WHERE id=? AND status='recorded'",
        params![options.model,options.lang,options.hint,options.cpu,id]).map_err(err)?;
    if changed != 1 {
        return Err("이미 전사를 시작한 녹음이에요.".into());
    }
    Ok(())
}
#[tauri::command]
fn recording_playback(
    state: State<AppState>,
    id: String,
    action: String,
    seek: Option<f64>,
) -> Result<Value> {
    if !matches!(
        action.as_str(),
        "open" | "play" | "pause" | "seek" | "mute" | "unmute" | "status" | "close"
    ) {
        return Err("재생 동작을 확인해 주세요.".into());
    }
    let path = fs::canonicalize(state.store.path(&id)?).map_err(err)?;
    if !path.starts_with(fs::canonicalize(state.store.0.join("recordings")).map_err(err)?) {
        return Err("녹음본을 선택해 주세요.".into());
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, CString};
        extern "C" {
            fn mewno_playback(
                path: *const c_char,
                action: *const c_char,
                seek: f64,
                current: *mut f64,
                duration: *mut f64,
            ) -> i32;
        }
        let file = CString::new(path.as_os_str().as_encoded_bytes()).map_err(err)?;
        let cmd = CString::new(action).map_err(err)?;
        let (mut current, mut duration) = (0., 0.);
        let playing = unsafe {
            mewno_playback(
                file.as_ptr(),
                cmd.as_ptr(),
                seek.unwrap_or(-1.),
                &mut current,
                &mut duration,
            )
        };
        if playing < 0 {
            return Err("녹음 파일을 재생할 수 없어요.".into());
        }
        return Ok(json!({"playing":playing==1,"current":current,"duration":duration}));
    }
    #[allow(unreachable_code)]
    Err("이 운영체제의 녹음 재생 백엔드가 필요합니다.".into())
}
#[tauri::command]
fn recorded_audio(app: tauri::AppHandle, state: State<AppState>, id: String) -> Result<PathBuf> {
    let path = fs::canonicalize(state.store.path(&id)?).map_err(err)?;
    if !path.starts_with(fs::canonicalize(state.store.0.join("recordings")).map_err(err)?) {
        return Err("직접 녹음한 파일만 들을 수 있어요.".into());
    }
    app.asset_protocol_scope().allow_file(&path).map_err(err)?;
    Ok(path)
}
#[tauri::command]
fn capture_start(
    state: State<AppState>,
    mode: String,
    device: String,
    source: String,
    live: bool,
    options: Options,
    lecture: Option<lecture::Lecture>,
) -> Result<String> {
    let mut sessions = state.capture.0.lock().map_err(err)?;
    if mode == "tab"
        && sessions.iter().any(|c| {
            c.status
                .lock()
                .is_ok_and(|s| s.mode == "tab" && s.source == source && s.active())
        })
    {
        return Err("이 Chrome 탭은 이미 녹음 중이에요.".into());
    }
    let session = Arc::new(capture::Capture::default());
    session.start(
        state.store.clone(),
        mode,
        device,
        source,
        live,
        options,
        lecture.unwrap_or_default(),
    )?;
    let id = session.status.lock().map_err(err)?.id.clone();
    // Keep finished siblings visible while their recording group is still running.
    // A new group starts with a clean session list; saved jobs remain in history.
    if !sessions
        .iter()
        .any(|c| c.status.lock().is_ok_and(|s| s.active()))
    {
        sessions.clear();
    } else {
        let mut finished = sessions
            .iter()
            .filter(|c| c.status.lock().is_ok_and(|s| !s.active()))
            .count();
        sessions.retain(|c| {
            if finished > 3 && c.status.lock().is_ok_and(|s| !s.active()) {
                finished -= 1;
                return false;
            }
            true
        });
    }
    sessions.push(session);
    Ok(id)
}
#[tauri::command]
fn capture_control(state: State<AppState>, action: String, id: Option<String>) -> Result<()> {
    if action.starts_with('{') {
        return Err("잘못된 동작".into());
    }
    let id = id.ok_or("제어할 녹음을 선택해 주세요.")?;
    state.capture.get(Some(&id))?.control(&action)
}
#[tauri::command]
fn configure_capture(
    state: State<AppState>,
    id: String,
    mut lecture: lecture::Lecture,
) -> Result<()> {
    lecture.prepare(&state.store)?;
    state
        .capture
        .get(Some(&id))?
        .control(&serde_json::to_string(&lecture).map_err(err)?)
}
fn chrome_manifest(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .home_dir()
        .map_err(err)?
        .join("Library/Application Support/Google/Chrome/NativeMessagingHosts/app.mewno.tab.json"))
}
#[tauri::command]
fn chrome_connection(app: tauri::AppHandle) -> Result<Value> {
    use std::os::unix::fs::PermissionsExt;
    let folder = app
        .path()
        .resource_dir()
        .map_err(err)?
        .join("chrome-extension");
    let registration = fs::read(chrome_manifest(&app)?)
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok());
    let expected = fs::read(folder.join("host.json"))
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok());
    let registered =
        registration
            .as_ref()
            .zip(expected.as_ref())
            .is_some_and(|(actual, bundled)| {
                actual["name"] == bundled["name"]
                    && actual["type"] == bundled["type"]
                    && actual["allowed_origins"] == bundled["allowed_origins"]
                    && actual["path"].as_str().is_some_and(|path| {
                        Path::new(path).is_absolute()
                            && fs::metadata(path).is_ok_and(|meta| {
                                meta.is_file() && meta.permissions().mode() & 0o111 != 0
                            })
                    })
            });
    Ok(
        json!({"folder": folder, "registered": registered, "present": Path::new("/Applications/Google Chrome.app").is_dir() || registered}),
    )
}
#[tauri::command]
fn open_chrome_extension_folder(app: tauri::AppHandle) -> Result<()> {
    let folder = app
        .path()
        .resource_dir()
        .map_err(err)?
        .join("chrome-extension");
    if !folder.join("manifest.json").is_file() {
        return Err("앱에 포함된 Chrome 확장 폴더를 찾을 수 없어요.".into());
    }
    let status = std::process::Command::new("/usr/bin/open")
        .arg(folder)
        .status()
        .map_err(err)?;
    if !status.success() {
        return Err("Finder에서 Chrome 확장 폴더를 열지 못했어요.".into());
    }
    Ok(())
}
#[tauri::command]
fn setup_chrome(app: tauri::AppHandle, open_page: Option<bool>) -> Result<String> {
    let host = binary_dir().map_err(err)?.join("mewno-record");
    let extension = app
        .path()
        .resource_dir()
        .map_err(err)?
        .join("chrome-extension");
    if !host.is_file() || !extension.join("manifest.json").is_file() {
        return Err("앱에 포함된 Chrome 확장 또는 녹음 도우미를 찾을 수 없어요.".into());
    }
    let mut manifest: Value =
        serde_json::from_slice(&fs::read(extension.join("host.json")).map_err(err)?)
            .map_err(err)?;
    manifest["path"] = json!(host);
    let destination = chrome_manifest(&app)?;
    let dir = destination
        .parent()
        .ok_or_else(|| err("Chrome 설정 폴더를 찾지 못했어요."))?;
    fs::create_dir_all(dir).map_err(err)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    serde_json::to_writer(temp.as_file_mut(), &manifest).map_err(err)?;
    temp.persist(destination).map_err(err)?;
    if open_page.unwrap_or(true) {
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-b", "com.google.Chrome", "chrome://extensions/"])
            .status()
            .map_err(err)?;
        if !status.success() {
            return Err("Chrome을 열지 못했어요. Google Chrome 설치를 확인해 주세요.".into());
        }
    }
    Ok(extension.to_string_lossy().into_owned())
}
#[tauri::command]
fn rename_recording(state: State<AppState>, id: String, name: String) -> Result<()> {
    let name = lecture::title(&name)?;
    if name.is_empty() {
        return Err("녹음 이름을 입력해 주세요.".into());
    }
    let n = state.store.db()?.execute("UPDATE jobs SET name=? WHERE id=? AND EXISTS(SELECT 1 FROM recordings WHERE job=jobs.id)",params![name,id]).map_err(err)?;
    if n != 1 {
        return Err("녹음 기록을 찾을 수 없어요.".into());
    }
    Ok(())
}
#[tauri::command]
fn enqueue(state: State<AppState>, paths: Vec<String>, options: Options) -> Result<Batch> {
    queue(&state.store, paths, options)
}
#[tauri::command]
fn snapshot(state: State<AppState>) -> Result<Value> {
    let models: Vec<_> = models::catalog()
        .into_iter()
        .map(|m| {
            let installed = models::path(&state.store, &m)
                .metadata()
                .is_ok_and(|v| v.len() == m.bytes);
            json!({"id":m.id,"bytes":m.bytes,"license":m.license,"installed":installed})
        })
        .collect();
    let transfer: Transfer = state.downloads.state.lock().map_err(err)?.clone();
    Ok(
        json!({"jobs":state.store.jobs()?,"models":models,"transfer":transfer,"captures":state.capture.list()?}),
    )
}
#[tauri::command]
async fn device(state: State<'_, AppState>) -> Result<Value> {
    let root = state.store.0.clone();
    tauri::async_runtime::spawn_blocking(move || profile::detect(&root))
        .await
        .map_err(err)
}
#[tauri::command]
fn install_model(state: State<AppState>, id: String) -> Result<()> {
    models::install(state.store.clone(), state.downloads.clone(), id)
}
#[tauri::command]
fn cancel_download(state: State<AppState>) {
    state.downloads.cancel.store(true, Ordering::Release)
}
#[tauri::command]
fn delete_model(state: State<AppState>, id: String) -> Result<()> {
    let m = models::model(&id)?;
    let transfer = state.downloads.state.lock().map_err(err)?;
    if transfer.id == id && matches!(transfer.stage.as_str(), "download" | "verify") {
        return Err("다운로드가 끝난 뒤 삭제할 수 있어요.".into());
    }
    if state
        .capture
        .list()?
        .iter()
        .any(|s| s.active() && s.model == id)
    {
        return Err("녹음 중인 모델이에요.".into());
    }
    let busy:bool=state.store.db()?.query_row("SELECT EXISTS(SELECT 1 FROM jobs WHERE model=? AND status NOT IN ('failed','cancelled','completed','recorded'))",[id],|r|r.get(0)).map_err(err)?;
    if busy {
        return Err("대기 중이거나 전사 중인 모델이에요.".into());
    }
    fs::remove_file(models::path(&state.store, &m)).map_err(err)
}
#[tauri::command]
fn retry_with_model(state: State<AppState>, id: String, model: String) -> Result<()> {
    let target = models::model(&model)?;
    if !models::path(&state.store, &target)
        .metadata()
        .is_ok_and(|m| m.len() == target.bytes)
    {
        return Err("사용할 모델을 먼저 설치해 주세요.".into());
    }
    if state
        .store
        .db()?
        .execute(
            "UPDATE jobs SET status='queued',message='',model=? WHERE id=? AND status='failed'",
            params![model, id],
        )
        .map_err(err)?
        != 1
    {
        return Err("이미 작업 상태가 바뀌었어요.".into());
    }
    Ok(())
}
#[tauri::command]
fn job_action(state: State<AppState>, id: String, action: String) -> Result<()> {
    change_job(&state.store, &id, &action)
}
fn change_job(store: &Store, id: &str, action: &str) -> Result<()> {
    let sql=match action {
        "cancel"=>"UPDATE jobs SET status=CASE WHEN status='queued' THEN 'cancelled' ELSE 'cancelling' END WHERE id=? AND status IN ('queued','analyzing','preprocessing','loading','transcribing')",
        "retry"=>"UPDATE jobs SET status='queued',message='' WHERE id=? AND status IN ('failed','cancelled')",
        "delete"=>"DELETE FROM jobs WHERE id=? AND status IN ('failed','cancelled','completed','recorded')",
        _=>return Err("알 수 없는 작업이에요.".into())
    };
    if store.db()?.execute(sql, [id]).map_err(err)? != 1 {
        return Err("작업 상태가 변경됐어요. 목록을 확인해 주세요.".into());
    }
    Ok(())
}
#[tauri::command]
fn result(app: tauri::AppHandle, state: State<AppState>, id: String) -> Result<Value> {
    let path = state.store.path(&id)?;
    let completed: bool = state
        .store
        .db()?
        .query_row(
            "SELECT status='completed' FROM jobs WHERE id=?",
            [&id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !completed {
        return Err("전사가 끝난 뒤 결과를 열 수 있어요.".into());
    }
    let identity: Option<String> = state
        .store
        .db()?
        .query_row("SELECT identity FROM sources WHERE job=?", [&id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?;
    let media = if identity.is_some() && store::identity(&path).ok() == identity {
        app.asset_protocol_scope().allow_file(&path).map_err(err)?;
        Some(path)
    } else {
        None
    };
    Ok(json!({"segments":state.store.segments(&id)?,"path":media}))
}
#[tauri::command]
fn edit_segment(state: State<AppState>, id: String, seq: i64, text: String) -> Result<()> {
    state.store.edit(&id, seq, &text)
}
#[tauri::command]
async fn export_wav(app: tauri::AppHandle, state: State<'_, AppState>, id: String) -> Result<bool> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let job = store
            .jobs()?
            .into_iter()
            .find(|j| j.id == id && j.recording)
            .ok_or("녹음을 찾을 수 없어요.")?;
        let Some(dest) = app
            .dialog()
            .file()
            .add_filter("WAV", &["wav"])
            .set_file_name(lecture::export_name(&job.name, "wav"))
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = dest.into_path().map_err(err)?;
        let parent = path.parent().ok_or("저장 폴더를 확인해 주세요.")?;
        if fs::canonicalize(parent).map_err(err)?.starts_with(&store.0) {
            return Err("앱 저장소 밖의 폴더를 선택해 주세요.".into());
        }
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
        std::io::copy(
            &mut fs::File::open(store.path(&id)?).map_err(err)?,
            &mut tmp,
        )
        .map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        tmp.persist(path).map_err(err)?;
        Ok(true)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn export_md(app: tauri::AppHandle, state: State<'_, AppState>, id: String) -> Result<bool> {
    let s = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let job = s
            .jobs()?
            .into_iter()
            .find(|j| j.id == id && j.status == "completed")
            .ok_or("결과를 찾을 수 없어요.")?;
        let Some(dest) = app
            .dialog()
            .file()
            .add_filter("Markdown", &["md"])
            .set_file_name(if job.recording {
                lecture::export_name(&job.name, "md")
            } else {
                store::stem(&job.name)
            })
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let p = dest.into_path().map_err(err)?;
        if p.extension() != Some(std::ffi::OsStr::new("md")) {
            return Err("확장자 .md로 저장해 주세요.".into());
        }
        if fs::canonicalize(&p)
            .ok()
            .is_some_and(|c| c == s.path(&id).unwrap_or_default())
        {
            return Err("원본과 다른 이름으로 저장해 주세요.".into());
        }
        let mut tmp =
            tempfile::NamedTempFile::new_in(p.parent().ok_or("저장 폴더를 확인해 주세요.")?)
                .map_err(err)?;
        tmp.write_all(store::markdown(&job, &s.segments(&id)?).as_bytes())
            .map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        tmp.persist(p).map_err(err)?;
        Ok(true)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
fn preferences(state: State<AppState>) -> Result<Option<String>> {
    state
        .store
        .db()?
        .query_row("SELECT v FROM prefs WHERE k='settings'", [], |r| r.get(0))
        .optional()
        .map_err(err)
}
#[tauri::command]
fn set_preferences(state: State<AppState>, value: String) -> Result<()> {
    state
        .store
        .db()?
        .execute("INSERT OR REPLACE INTO prefs VALUES('settings',?)", [value])
        .map_err(err)?;
    Ok(())
}
fn binary_dir() -> std::io::Result<PathBuf> {
    #[cfg(test)]
    if let Some(bin) = std::env::var_os("MEWNO_TEST_BIN") {
        return Ok(PathBuf::from(bin));
    }

    Ok(std::env::current_exe()?
        .parent()
        .unwrap_or(Path::new("."))
        .to_owned())
}
fn main() {
    tauri::Builder::default()
        .manage(FinderImports::default())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            notifications::init();
            let store = Store::init(app.path().app_data_dir()?)?;
            capture::recover(&store)?;
            let stop = Arc::new(AtomicBool::new(false));
            let rt = Runtime {
                store: store.clone(),
                bin: binary_dir()?,
                stop: stop.clone(),
            };
            let sessions = Arc::new(capture::Sessions::default());
            let running = sessions.clone();
            let worker = thread::spawn(move || {
                while !rt.stop.load(Ordering::Acquire) {
                    if running
                        .list()
                        .is_ok_and(|list| list.iter().any(|s| s.active()))
                    {
                        thread::sleep(Duration::from_millis(350));
                        continue;
                    }
                    match rt.next() {
                        Ok(true) => continue,
                        Ok(false) => (),
                        Err(e) => eprintln!("작업 목록 읽기 실패: {e}"),
                    }
                    thread::sleep(Duration::from_millis(350))
                }
            });
            app.manage(AppState {
                capture: sessions,
                store,
                downloads: Default::default(),
                stop,
                worker: Mutex::new(Some(worker)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notifications::notification_permission,
            notifications::notification_clicks,
            capture_devices,
            open_capture_privacy,
            capture_wave,
            transcribe_recording,
            recorded_audio,
            recording_playback,
            capture_start,
            capture_control,
            configure_capture,
            rename_recording,
            export_wav,
            setup_chrome,
            chrome_connection,
            open_chrome_extension_folder,
            take_imports,
            pick_media,
            paste_media,
            enqueue,
            snapshot,
            device,
            install_model,
            cancel_download,
            delete_model,
            job_action,
            retry_with_model,
            result,
            edit_segment,
            export_md,
            preferences,
            set_preferences
        ])
        .build(tauri::generate_context!())
        .expect("Mewno 시작 실패")
        .run(|app, event| {
            if let tauri::RunEvent::Opened { ref urls } = event {
                let inbox = app.state::<FinderImports>();
                if let Ok(mut paths) = inbox.0.lock() {
                    paths.extend(
                        urls.iter()
                            .filter_map(|u| u.to_file_path().ok())
                            .filter(|p| p.is_file())
                            .map(|p| p.to_string_lossy().into_owned()),
                    );
                };
            }
            if matches!(event, tauri::RunEvent::Exit) {
                let s = app.state::<AppState>();
                for c in s.capture.0.lock().unwrap().iter() {
                    c.close();
                }
                s.stop.store(true, Ordering::Release);
                s.downloads.cancel.store(true, Ordering::Release);
                s.downloads.join();
                if let Some(worker) = s.worker.lock().unwrap().take() {
                    let _ = worker.join();
                };
            }
        });
}

#[cfg(test)]
mod tests;
