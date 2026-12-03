use crate::{
    binary_dir,
    lecture::Lecture,
    models,
    store::{err, Result, Store},
    Options,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChromeTab {
    id: String,
    name: String,
    window_id: u32,
    tab_id: u32,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeCaptureSource {
    capture_id: String,
    session_id: String,
    name: String,
    window_id: u32,
    tab_id: u32,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackHealth {
    pub source: String,
    pub frames_written: u64,
    pub timeline_frames: u64,
    pub file_bytes: i64,
    pub last_callback_uptime: f64,
}

#[derive(Clone, Serialize, Default)]
pub struct Status {
    #[serde(skip)]
    pub wave: std::collections::VecDeque<[f32; 2]>,
    pub id: String,
    pub started_at_ms: u64,
    pub tracks: Vec<TrackHealth>,
    pub device: String,
    pub source: String,
    #[serde(rename = "chromeSource")]
    pub chrome_source: Option<ChromeCaptureSource>,
    pub lecture: Lecture,
    pub elapsed: f64,
    pub remaining: Option<f64>,
    pub quiet: f64,
    pub connected: bool,
    pub input_state: String,
    pub live: bool,
    pub phase: String,
    pub mode: String,
    pub model: String,
    pub lang: String,
    pub auto_transcribe: bool,
    pub seconds: f64,
    pub level: f64,
    pub access: String,
    pub message: String,
    pub preview: String,
    pub preview_end: u64,
}
#[derive(Default)]
pub struct Capture {
    pub status: Arc<Mutex<Status>>,
    input: Mutex<Option<ChildStdin>>,
    worker: Mutex<Option<thread::JoinHandle<()>>>,
}
fn backend() -> Result<PathBuf> {
    if !cfg!(target_os = "macos") {
        return Err("이 기기의 녹음 백엔드는 아직 제공되지 않아요.".into());
    }
    Ok(binary_dir().map_err(err)?.join("mewno-record"))
}
pub fn devices(mode: String) -> Result<Value> {
    let out = Command::new(backend()?)
        .arg("list")
        .arg(mode)
        .output()
        .map_err(err)?;
    if !out.status.success() {
        return Err("녹음 소스 목록을 읽을 수 없어요.".into());
    }
    serde_json::from_slice(&out.stdout).map_err(err)
}
fn mix_duration(path: &Path) -> Result<u64> {
    let mut wav = hound::WavReader::open(path).map_err(err)?;
    let spec = wav.spec();
    if spec.sample_rate != 16000
        || spec.channels != 1
        || spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
    {
        return Err("저장된 WAV 형식을 확인해 주세요.".into());
    }
    let frames = wav.duration();
    if frames < 16 {
        return Err("저장된 WAV가 너무 짧아요.".into());
    }
    wav.seek(frames - 1).map_err(err)?;
    wav.samples::<i16>()
        .next()
        .ok_or("저장된 WAV가 불완전해요.")?
        .map_err(err)?;
    Ok(u64::from(frames) * 1000 / 16000)
}
fn register(store: &Store, folder: &Path, path: &Path, options: Options) -> Result<()> {
    let id = folder.file_name().unwrap_or_default().to_string_lossy();
    let lecture = Lecture::read(folder);
    let name = lecture
        .as_ref()
        .map(|l| l.title.clone())
        .unwrap_or_else(|| {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        });
    let duration = mix_duration(path)?;
    let mut db = store.db()?;
    let tx = db.transaction().map_err(err)?;
    tx.execute("INSERT INTO jobs(id,path,name,model,lang,mode,hint,cpu,status,duration) VALUES(?,?,?,?,?,'wav',?,?,?,?)",
        rusqlite::params![id,path.to_string_lossy(),name,options.model,options.lang,options.hint,options.cpu,if options.save_only {"recorded"} else {"queued"},duration]).map_err(err)?;
    tx.execute("INSERT INTO recordings(job) VALUES(?)", [id.as_ref()])
        .map_err(err)?;
    if let Some(l) = lecture {
        tx.execute(
            "INSERT INTO lecture_meta(job,reason,transcribed,errors) VALUES(?,?,?,?)",
            rusqlite::params![id, l.reason, l.transcribed, l.errors],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    let _ = fs::remove_file(folder.join("options.json"));
    Ok(())
}
// Recover a completed mix if the process ended between finalization and the SQLite commit.
pub fn recover(store: &Store) -> Result<()> {
    let root = store.0.join("recordings");
    fs::create_dir_all(&root).map_err(err)?;
    for entry in root.read_dir().map_err(err)?.flatten() {
        let folder = entry.path();
        let journal = folder.join("options.json");
        if !journal.is_file() {
            continue;
        }
        let registered: bool = store
            .db()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM recordings WHERE job=?)",
                [entry.file_name().to_string_lossy().as_ref()],
                |r| r.get(0),
            )
            .map_err(err)?;
        if registered {
            let _ = fs::remove_file(&journal);
            continue;
        }
        if let Err(message) = recover_unregistered(store, &folder, &journal) {
            eprintln!(
                "녹음 복구 보류 ({}): {message}",
                entry.file_name().to_string_lossy()
            );
        }
    }
    Ok(())
}

fn recover_unregistered(store: &Store, folder: &Path, journal: &Path) -> Result<()> {
    let options = serde_json::from_slice(&fs::read(journal).map_err(err)?).map_err(err)?;
    let mix = folder.join("mix.wav");
    for entry in folder.read_dir().map_err(err)? {
        let entry = entry.map_err(err)?;
        let file = entry.file_name();
        let name = file.to_string_lossy();
        if name == "mix.wav"
            || (name.ends_with(".wav") && (name.starts_with("녹음 ") || name.starts_with("녹음 ")))
        {
            if mix_duration(&entry.path()).is_ok() {
                return register(store, folder, &entry.path(), options);
            }
        }
    }
    if !["마이크.wav", "시스템 소리.wav"]
        .iter()
        .any(|f| folder.join(f).is_file())
    {
        return Ok(());
    }
    let recovered = Command::new(backend()?)
        .arg("recover")
        .arg(folder)
        .status()
        .map_err(err)?;
    if !recovered.success() {
        return Err(
            "사용 가능한 입력 트랙을 복구하지 못했어요. 원본과 복구 정보를 보관합니다.".into(),
        );
    }
    if let Some(mut lecture) = Lecture::read(folder) {
        lecture.reason = Some("중단된 녹음 복구".into());
        let mut tmp = tempfile::NamedTempFile::new_in(folder).map_err(err)?;
        serde_json::to_writer(tmp.as_file_mut(), &lecture).map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        tmp.persist(folder.join("session.json")).map_err(err)?;
    }
    register(store, folder, &mix, options)
}
impl Capture {
    pub fn start(
        &self,
        store: Store,
        mode: String,
        device: String,
        source: String,
        live: bool,
        mut opts: Options,
        mut lecture: Lecture,
    ) -> Result<()> {
        if mode == "both" {
            return Err("새 녹음은 마이크 또는 시스템 소리 중 하나를 선택해 주세요.".into());
        }
        if !matches!(mode.as_str(), "mic" | "system" | "tab") {
            return Err("녹음 소스를 선택해 주세요.".into());
        }
        lecture.prepare(&store)?;
        opts.mode = "wav".into();
        if opts.save_only && !live {
            crate::validate_metadata(&opts)?;
        } else {
            crate::validate_options(&store, &opts)?;
        }
        let save_only = opts.save_only;
        let mut worker = self.worker.lock().map_err(err)?;
        if worker.as_ref().is_some_and(|w| !w.is_finished()) {
            return Err("이미 녹음 중이에요.".into());
        }
        if let Some(w) = worker.take() {
            let _ = w.join();
        }
        let id = uuid::Uuid::new_v4().to_string();
        let chrome_source = if mode == "tab" {
            let list = devices("tab".into())?;
            let tab = list["apps"]
                .as_array()
                .and_then(|tabs| {
                    tabs.iter()
                        .find(|item| item["id"].as_str() == Some(&source))
                })
                .and_then(|item| ChromeTab::deserialize(item).ok())
                .ok_or("Chrome 탭 연결이 끊겼어요. 확장을 눌러 연결한 뒤 다시 선택해 주세요.")?;
            Some(ChromeCaptureSource {
                capture_id: tab.id,
                session_id: id.clone(),
                name: tab.name,
                window_id: tab.window_id,
                tab_id: tab.tab_id,
            })
        } else {
            None
        };
        let folder = store.0.join("recordings").join(&id);
        fs::create_dir_all(&folder).map_err(err)?;
        fs::write(
            folder.join("options.json"),
            serde_json::to_vec(&opts).map_err(err)?,
        )
        .map_err(err)?;
        fs::write(
            folder.join("session.json"),
            serde_json::to_vec(&lecture).map_err(err)?,
        )
        .map_err(err)?;
        let mut child = Command::new(backend()?)
            .arg(&mode)
            .arg(&device)
            .arg(&folder)
            .arg(if live { "live" } else { "final" })
            .arg(&source)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(err)?;
        *self.input.lock().map_err(err)? = child.stdin.take();
        let output = child.stdout.take().unwrap();
        let state = self.status.clone();
        *state.lock().map_err(err)? = Status {
            started_at_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(err)?
                .as_millis() as u64,
            phase: "starting".into(),
            id,
            source,
            chrome_source,
            device,
            lecture,
            live,
            mode,
            model: opts.model.clone(),
            lang: opts.lang.clone(),
            auto_transcribe: !save_only,
            ..Default::default()
        };
        *worker = Some(thread::spawn(move || {
            let halt = Arc::new(AtomicBool::new(false));
            let (tx, rx) = mpsc::channel();
            let preview = live.then(|| {
                let (store, dir, opts, halt, state) = (
                    store.clone(),
                    folder.clone(),
                    opts.clone(),
                    halt.clone(),
                    state.clone(),
                );
                thread::spawn(move || preview_worker(store, dir, opts, rx, halt, state))
            });
            // Keep diagnostic write failures separate from recording and registration.
            let mut health = fs::File::create(folder.join("capture-health.jsonl")).ok();
            let mut last_input_state = String::new();
            let mut file = None;
            let mut reason = None;
            let mut silence_warning = false;
            let mut scheduled: Option<(i64, String)> = None;
            for line in BufReader::new(output)
                .lines()
                .map_while(std::result::Result::ok)
            {
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let input_changed = v["inputState"].as_str().is_some_and(|input| {
                    if input == last_input_state {
                        return false;
                    }
                    last_input_state.clear();
                    last_input_state.push_str(input);
                    true
                });
                if input_changed
                    || v["access"].is_string()
                    || v["health"].is_array()
                    || v["sleepSeconds"].is_number()
                {
                    if let Some(log) = health.as_mut() {
                        if writeln!(log, "{line}").is_err() {
                            health = None;
                        }
                    }
                    if v["health"].is_array() {
                        if let Ok(tracks) = Vec::<TrackHealth>::deserialize(&v["health"]) {
                            state.lock().unwrap().tracks = tracks;
                        }
                        continue;
                    }
                }
                if let Some(idx) = v["chunk"].as_u64() {
                    let _ = tx.send(idx);
                }
                if let Some(name) = v["file"].as_str() {
                    if Path::new(name).components().count() == 1 {
                        file = Some(folder.join(name));
                    }
                }
                if let Some(msg) = v["error"].as_str() {
                    reason = Some(msg.to_owned());
                }
                let mut s = state.lock().unwrap();
                if let Some(elapsed) = v["elapsed"].as_f64() {
                    s.elapsed = elapsed;
                    if let Some(input) = v["inputState"].as_str() {
                        s.input_state = input.into();
                    }
                    s.remaining = v["remaining"].as_f64().filter(|n| *n >= 0.);
                    s.quiet = v["quiet"].as_f64().unwrap_or_default();
                    s.connected = v["connected"].as_bool().unwrap_or(false);
                    let near_silence = s.quiet > 0.
                        && s.lecture
                            .silence
                            .is_some_and(|limit| limit - s.quiet <= 30.);
                    if near_silence && !silence_warning && s.lecture.warn {
                        crate::notifications::send(
                            &s.id,
                            "silence",
                            "Mewno · 무음 종료 예정",
                            &format!("{} · 계속 녹음하려면 알림을 열어 주세요.", s.lecture.title),
                            0.,
                        );
                    }
                    silence_warning = near_silence;
                    let target = s.remaining.filter(|_| s.lecture.warn).map(|n| {
                        let now = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs_f64();
                        ((now + n).round() as i64, s.lecture.title.clone())
                    });
                    let warning_already_due = scheduled.as_ref().is_some_and(|(deadline, _)| {
                        let now = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs_f64();
                        *deadline as f64 - now <= 300.
                    });
                    if target != scheduled
                        && !scheduled
                            .as_ref()
                            .zip(target.as_ref())
                            .is_some_and(|(a, b)| (a.0 - b.0).abs() <= 1 && a.1 == b.1)
                    {
                        // Edits inside an already announced five-minute window share one warning.
                        let already_announced = warning_already_due
                            && target.is_some()
                            && s.remaining.is_some_and(|n| n <= 300.);
                        if !already_announced {
                            crate::notifications::cancel(&s.id);
                        }
                        if let Some(n) =
                            s.remaining.filter(|_| s.lecture.warn && !already_announced)
                        {
                            crate::notifications::send(
                                &s.id,
                                "warn",
                                "Mewno · 녹음 종료 예정",
                                &format!(
                                    "{} · 약 {}분 후 종료됩니다.",
                                    s.lecture.title,
                                    (n / 60.).ceil().clamp(1., 5.) as u64
                                ),
                                (n - 300.).max(0.),
                            );
                        }
                        scheduled = target;
                    }
                }
                if let Ok(l) = serde_json::from_value(v["lecture"].clone()) {
                    s.lecture = l;
                }
                if let Some(msg) = v["notice"].as_str() {
                    s.message = msg.to_owned();
                }
                if let Ok(source) = ChromeCaptureSource::deserialize(&v["chromeSource"]) {
                    if s.chrome_source.as_ref().is_some_and(|previous| {
                        source.capture_id == previous.capture_id
                            && source.session_id == previous.session_id
                            && source.tab_id == previous.tab_id
                    }) {
                        s.chrome_source = Some(source);
                    }
                }
                if let Some(access) = v["access"].as_str() {
                    s.access = access.to_owned();
                }
                if let Some(phase) = v["state"].as_str() {
                    s.phase = phase.into();
                }
                if let Some(time) = v["seconds"].as_f64() {
                    s.seconds = time;
                }
                if let Some(level) = v["level"].as_f64() {
                    s.level = level;
                }
                if let (Some(mic), Some(system)) =
                    (v["levels"][0].as_f64(), v["levels"][1].as_f64())
                {
                    if s.wave.len() >= 64 {
                        s.wave.pop_front();
                    }
                    s.wave.push_back([mic as f32, system as f32]);
                }
            }
            let exit = child.wait().ok();
            let success = exit.is_some_and(|s| s.success());
            if let Some(log) = health.as_mut() {
                let outcome = serde_json::json!({
                    "event": "helperExit", "pid": child.id(), "code": exit.and_then(|s| s.code()),
                    "success": success, "reportedFile": file.is_some(), "reportedError": reason.is_some()
                });
                let _ = writeln!(log, "{outcome}");
            }
            halt.store(true, Ordering::Release);
            drop(tx);
            if let Some(w) = preview {
                let _ = w.join();
            }
            // Preview chunks are disposable. Source tracks are retained separately.
            if let Ok(entries) = folder.read_dir() {
                for e in entries
                    .flatten()
                    .filter(|e| e.file_name().to_string_lossy().starts_with("preview-"))
                {
                    let _ = fs::remove_file(e.path());
                }
            }
            let result = match (success, file) {
                (true, Some(path)) => register(&store, &folder, &path, opts),
                _ => {
                    let problem = reason.unwrap_or_else(|| "녹음이 중단됐어요.".into());
                    let wrote_audio = ["마이크.wav", "시스템 소리.wav"]
                        .iter()
                        .any(|f| folder.join(f).metadata().is_ok_and(|m| m.len() > 44));
                    if wrote_audio {
                        recover_unregistered(&store, &folder, &folder.join("options.json"))
                            .map_err(|recovery| format!("{problem} {recovery}"))
                    } else {
                        Err(problem)
                    }
                }
            };
            let mut s = state.lock().unwrap();
            s.level = 0.0;
            crate::notifications::cancel(&s.id);
            s.lecture = Lecture::read(&folder).unwrap_or_else(|| s.lecture.clone());
            if result.is_ok() && s.lecture.saved {
                crate::notifications::send(
                    &s.id,
                    "saved",
                    "Mewno · 녹음 저장 완료",
                    &format!(
                        "{} · {}",
                        s.lecture.title,
                        s.lecture.reason.as_deref().unwrap_or("종료")
                    ),
                    0.,
                )
            }
            if let Err(e) = &result {
                if s.lecture.errors {
                    crate::notifications::send(&s.id, "error", "Mewno · 녹음 오류", e, 0.)
                }
            }
            match result {
                Ok(()) => {
                    s.phase = if save_only { "saved" } else { "queued" }.into();
                    s.message = if let Some(reason) = s
                        .lecture
                        .reason
                        .as_deref()
                        .filter(|r| r.starts_with("부분 저장"))
                    {
                        format!("{reason}. 받은 구간을 저장했어요.")
                    } else if s
                        .lecture
                        .reason
                        .as_deref()
                        .is_some_and(|s| s.ends_with("시스템 소리 미검출"))
                    {
                        "녹음을 저장했지만 시스템 소리가 감지되지 않았어요. 재생 대상과 녹음 권한을 확인해 주세요.".into()
                    } else if s.lecture.reason.as_deref() == Some("중단된 녹음 복구") {
                        "중단되기 전까지 받은 녹음을 복구해 저장했어요.".into()
                    } else if s.lecture.reason.as_deref() == Some("탭 연결 종료") {
                        "Chrome 탭 연결이 끝나 받은 오디오를 저장했어요.".into()
                    } else if save_only {
                        "녹음을 저장했어요.".into()
                    } else {
                        "녹음을 저장하고 전사 대기열에 추가했어요.".into()
                    };
                }
                Err(msg) => {
                    s.phase = "error".into();
                    s.message = if folder.join("마이크.wav").exists()
                        || folder.join("시스템 소리.wav").exists()
                    {
                        format!("{msg} 원본 위치: {}", folder.display())
                    } else {
                        msg
                    };
                }
            }
        }));
        Ok(())
    }
    pub fn control(&self, action: &str) -> Result<()> {
        if !action.starts_with('{') && !matches!(action, "stop" | "pause" | "resume" | "continue") {
            return Err("알 수 없는 녹음 동작이에요.".into());
        }
        let mut lock = self.input.lock().map_err(err)?;
        if action == "stop" {
            if !self.status.lock().map_err(err)?.active() {
                return Ok(());
            }
            if let Some(mut input) = lock.take() {
                // EOF also instructs this helper to finalize. Keep the pipe closed on retries.
                writeln!(input, "stop").map_err(err)?;
            }
            return Ok(());
        }
        writeln!(lock.as_mut().ok_or("녹음이 끝났어요.")?, "{action}").map_err(err)
    }
    pub fn close(&self) {
        let _ = self.control("stop");
        self.input.lock().unwrap().take();
        if let Some(worker) = self.worker.lock().unwrap().take() {
            let _ = worker.join();
        }
    }
}
fn preview_worker(
    store: Store,
    dir: PathBuf,
    opts: Options,
    rx: mpsc::Receiver<u64>,
    halt: Arc<AtomicBool>,
    state: Arc<Mutex<Status>>,
) {
    let mut model = None;
    for id in ["tiny", "base", &opts.model] {
        if let Ok(m) = models::model(id) {
            let path = models::path(&store, &m);
            if path.is_file()
                && models::verify(&path, &m, || {
                    if halt.load(Ordering::Acquire) {
                        Err("stop".into())
                    } else {
                        Ok(())
                    }
                })
                .is_ok()
            {
                model = Some(path);
                break;
            }
        }
    }
    let Some(model) = model else { return };
    let Ok(bin) = binary_dir() else { return };
    // Share one inference slot across live previews; capture and WAV writers never wait here.
    static PREVIEW_SLOT: Mutex<()> = Mutex::new(());
    for idx in rx {
        let _slot = loop {
            if halt.load(Ordering::Acquire) {
                return;
            }
            match PREVIEW_SLOT.try_lock() {
                Ok(slot) => break slot,
                Err(std::sync::TryLockError::WouldBlock) => {
                    thread::sleep(Duration::from_millis(80))
                }
                Err(std::sync::TryLockError::Poisoned(e)) => break e.into_inner(),
            }
        };
        if halt.load(Ordering::Acquire) {
            break;
        }
        let prefix = dir.join(format!("preview-{idx}"));
        let wav = prefix.with_extension("wav");
        let mut cmd = Command::new(bin.join("whisper-cli"));
        cmd.arg("-m")
            .arg(&model)
            .arg("-f")
            .arg(&wav)
            .args(["-l", &opts.lang, "-oj", "-of"])
            .arg(&prefix);
        if opts.cpu {
            cmd.arg("-ng");
        }
        if !opts.hint.is_empty() {
            cmd.args(["--prompt", &opts.hint]);
        }
        let mut child = match cmd.stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
            Ok(c) => c,
            Err(_) => break,
        };
        let success = loop {
            if halt.load(Ordering::Acquire) {
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
            match child.try_wait() {
                Ok(Some(e)) => break e.success(),
                Err(_) => break false,
                Ok(None) => thread::sleep(Duration::from_millis(80)),
            }
        };
        let text = if success {
            crate::engine::preview_text(&prefix.with_extension("json"), idx > 0).ok()
        } else {
            None
        };
        let mut s = state.lock().unwrap();
        s.preview = text.unwrap_or_else(|| {
            "부분 전사를 읽을 수 없어요. 종료 후 전체 녹음을 전사합니다.".into()
        });
        s.preview_end = (idx + 1) * 12;
        let _ = fs::remove_file(wav);
        let _ = fs::remove_file(prefix.with_extension("json"));
    }
}

impl Status {
    pub fn active(&self) -> bool {
        matches!(
            self.phase.as_str(),
            "starting" | "recording" | "paused" | "finishing"
        )
    }
}
#[derive(Default)]
pub struct Sessions(pub Mutex<Vec<Arc<Capture>>>);
impl Sessions {
    pub fn get(&self, id: Option<&str>) -> Result<Arc<Capture>> {
        self.0
            .lock()
            .map_err(err)?
            .iter()
            .rev()
            .find(|c| {
                c.status
                    .lock()
                    .is_ok_and(|s| id.map_or(true, |id| s.id == id))
            })
            .cloned()
            .ok_or_else(|| "녹음 세션을 찾을 수 없어요.".into())
    }
    pub fn list(&self) -> Result<Vec<Status>> {
        self.0
            .lock()
            .map_err(err)?
            .iter()
            .map(|c| Ok(c.status.lock().map_err(err)?.clone()))
            .collect()
    }
}
