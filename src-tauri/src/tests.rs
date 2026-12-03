use super::*;
use std::path::PathBuf;
fn options(lang: &str, mode: &str, cpu: bool) -> Options {
    Options {
        save_only: false,
        model: "base".into(),
        lang: lang.into(),
        mode: mode.into(),
        cpu,
        hint: String::new(),
    }
}
fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(name)
}
#[test]
fn queue_recovery_and_deletion() {
    let root = tempfile::tempdir().unwrap();
    let s = Store::init(root.path().into()).unwrap();
    let m = models::model("base").unwrap();
    fs::write(models::path(&s, &m), b"bad weights").unwrap();
    let file = fixture("tests/fixtures/greetings.mp3")
        .display()
        .to_string();
    let b = queue(&s, vec![file.clone(), file], options("ko", "auto", true)).unwrap();
    assert_eq!((b.added, b.skipped), (1, 1));
    let id = s.jobs().unwrap().remove(0).id;
    change_job(&s, &id, "cancel").unwrap();
    assert_eq!(s.jobs().unwrap()[0].status, "cancelled");
    change_job(&s, &id, "retry").unwrap();
    assert!(models::verify(&models::path(&s, &m), &m, || Ok(())).is_err());
    s.db()
        .unwrap()
        .execute("UPDATE jobs SET status='transcribing'", [])
        .unwrap();
    let s = Store::init(root.path().into()).unwrap();
    assert_eq!(s.jobs().unwrap()[0].status, "failed");
    change_job(&s, &id, "delete").unwrap();
    assert!(s.jobs().unwrap().is_empty());
    assert!(fixture("tests/fixtures/greetings.mp3").exists());
}
#[test]
fn batch_is_atomic() {
    let root = tempfile::tempdir().unwrap();
    let s = Store::init(root.path().into()).unwrap();
    fs::write(models::path(&s, &models::model("base").unwrap()), b"x").unwrap();
    assert!(queue(
        &s,
        vec![
            fixture("tests/fixtures/greetings.mp3")
                .display()
                .to_string(),
            root.path().join("missing.mp3").display().to_string()
        ],
        options("auto", "auto", false)
    )
    .is_err());
    assert!(s.jobs().unwrap().is_empty())
}
#[test]
fn manifest_and_timestamps() {
    let catalog = models::catalog();
    assert_eq!(catalog.len(), 7);
    for m in catalog {
        assert!(m
            .url
            .starts_with("https://huggingface.co/ggerganov/whisper.cpp/resolve/"));
        assert_eq!(m.sha256.len(), 64)
    }
    assert_eq!(store::stamp(3622080), "01:00:22");
    assert_eq!(store::stem("긴 녹음.1.m4a"), "긴 녹음.1_transcript.md")
}
#[test]
#[ignore = "requires packaged sidecars, verified Base weights and generated public audio fixtures"]
fn real_recordings() {
    let root = tempfile::tempdir().unwrap();
    let s = Store::init(root.path().into()).unwrap();
    fs::hard_link(
        fixture(".build/ggml-base.bin"),
        models::path(&s, &models::model("base").unwrap()),
    )
    .unwrap();
    let bin = std::env::var_os("MEWNO_TEST_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            fixture("src-tauri/target/release/bundle/macos/Mewno.app/Contents/MacOS")
        });
    let rt = Runtime {
        store: s.clone(),
        bin,
        stop: Default::default(),
    };
    for (file, lang, mode, cpu) in [
        ("tests/fixtures/greetings.mp3", "auto", "auto", false),
        (".build/greetings.m4a", "ko", "auto", true),
        (".build/greetings.wav", "ko", "wav", true),
        (".build/test-video.mp4", "auto", "auto", false),
        (".build/hour.wav", "ko", "wav", true),
    ] {
        let src = fixture(file);
        queue(
            &s,
            vec![src.display().to_string()],
            options(lang, mode, cpu),
        )
        .unwrap();
        assert!(rt.next().unwrap());
        let job = s.jobs().unwrap().remove(0);
        assert_eq!(job.status, "completed", "{file}: {}", job.message);
        let seg = s.segments(&job.id).unwrap();
        assert_eq!(job.detected, "ko");
        assert!(seg
            .iter()
            .any(|s| s.raw.contains("반갑습니다") || s.raw.contains("안녕")));
        assert!(seg.windows(2).all(|p| p[0].start <= p[1].start));
        assert!(seg.last().unwrap().end <= job.duration);
        if file.contains("hour") {
            assert!(seg.first().unwrap().start >= 3600000)
        }
        println!(
            "{file} → {} ms, {} segments, first offset {}",
            job.duration,
            seg.len(),
            seg[0].start
        );
        s.edit(&job.id, 0, "수정된 한국어 문장").unwrap();
        let reopened = Store::init(root.path().into()).unwrap();
        let saved = reopened.segments(&job.id).unwrap();
        assert_eq!(saved[0].raw, seg[0].raw);
        assert!(store::markdown(&job, &saved).contains("수정된 한국어 문장"));
    }
    let silent = root.path().join("silent.wav");
    let mut w = hound::WavWriter::create(
        &silent,
        hound::WavSpec {
            channels: 1,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for _ in 0..16000 {
        w.write_sample(0i16).unwrap()
    }
    w.finalize().unwrap();
    queue(
        &s,
        vec![silent.display().to_string()],
        options("ko", "wav", true),
    )
    .unwrap();
    rt.next().unwrap();
    assert!(s.jobs().unwrap()[0].message.contains("무음"));
    let source = fixture("tests/fixtures/greetings.mp3");
    queue(
        &s,
        vec![source.display().to_string()],
        options("ko", "auto", true),
    )
    .unwrap();
    let id = s.jobs().unwrap().remove(0).id;
    thread::scope(|scope| {
        let worker = scope.spawn(|| rt.next().unwrap());
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while s.jobs().unwrap()[0].status != "transcribing" {
            assert!(
                std::time::Instant::now() < deadline,
                "job never entered inference"
            );
            thread::sleep(Duration::from_millis(10));
        }
        change_job(&s, &id, "cancel").unwrap();
        assert!(worker.join().unwrap());
    });
    assert_eq!(s.jobs().unwrap()[0].status, "cancelled");
    assert!(s.segments(&id).unwrap().is_empty());
    change_job(&s, &id, "retry").unwrap();
    rt.next().unwrap();
    assert_eq!(s.jobs().unwrap()[0].status, "completed");
}

#[test]
fn finalized_capture_recovery_is_idempotent() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::init(root.path().into()).unwrap();
    fs::write(models::path(&store, &models::model("base").unwrap()), b"x").unwrap();
    let folder = root.path().join("recordings/session");
    fs::create_dir_all(&folder).unwrap();
    let journal = serde_json::to_vec(&options("ko", "wav", false)).unwrap();
    fs::write(folder.join("options.json"), &journal).unwrap();
    let mut wav = hound::WavWriter::create(
        folder.join("녹음 test.wav.partial"),
        hound::WavSpec {
            channels: 1,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for _ in 0..160 {
        wav.write_sample(0_i16).unwrap()
    }
    wav.finalize().unwrap();
    capture::recover(&store).unwrap();
    assert!(store.jobs().unwrap().is_empty());
    fs::rename(
        folder.join("녹음 test.wav.partial"),
        folder.join("녹음 test.wav"),
    )
    .unwrap();
    capture::recover(&store).unwrap();
    fs::write(folder.join("options.json"), &journal).unwrap();
    capture::recover(&store).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
}

#[test]
#[ignore = "requires an unlocked Mac, authorized hardware, and a public speech fixture"]
fn hardware_capture() {
    use std::{process::Command, time::Instant};
    let mode = std::env::var("MEWNO_CAPTURE_MODE").expect("mic or system");
    let root = tempfile::tempdir().unwrap();
    let store = Store::init(root.path().into()).unwrap();
    fs::hard_link(
        fixture(".build/ggml-base.bin"),
        models::path(&store, &models::model("base").unwrap()),
    )
    .unwrap();
    let recorder = capture::Capture::default();
    let mut opts = options("ko", "wav", false);
    opts.save_only = mode == "mic";
    recorder
        .start(
            store.clone(),
            mode.clone(),
            String::new(),
            String::new(),
            true,
            opts,
            Default::default(),
        )
        .unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let s = recorder.status.lock().unwrap().clone();
        if s.phase == "recording" {
            break;
        }
        if s.phase == "error" || Instant::now() >= until {
            recorder.close();
            panic!("Capture unavailable: {}", s.message);
        }
        thread::sleep(Duration::from_millis(150));
    }
    let wait_phase = |phase: &str| {
        let end = Instant::now() + Duration::from_secs(4);
        while Instant::now() < end {
            if recorder.status.lock().unwrap().phase == phase {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        false
    };
    recorder.control("pause").unwrap();
    let paused = wait_phase("paused");
    let paused_seconds = recorder.status.lock().unwrap().seconds;
    thread::sleep(Duration::from_millis(550));
    let stayed = recorder.status.lock().unwrap().seconds == paused_seconds;
    recorder.control("resume").unwrap();
    let resumed = wait_phase("recording");
    let mut player = Command::new("/usr/bin/afplay")
        .arg(fixture("tests/fixtures/greetings.mp3"))
        .spawn()
        .unwrap();
    let until = Instant::now() + Duration::from_secs(18);
    let mut peak = 0.0_f64;
    while Instant::now() < until {
        let s = recorder.status.lock().unwrap().clone();
        peak = peak.max(s.level);
        if s.phase == "error" {
            break;
        }
        thread::sleep(Duration::from_millis(120));
    }
    let _ = player.kill();
    let _ = player.wait();
    recorder.close();
    let s = recorder.status.lock().unwrap().clone();
    assert_eq!(
        s.phase,
        if mode == "mic" { "saved" } else { "queued" },
        "{}",
        s.message
    );
    assert_eq!(s.wave.len(), 64);
    assert!(paused && stayed && resumed);
    assert!(peak > 0.001, "No audible input");
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 1);
    if mode == "mic" {
        assert_eq!(jobs[0].status, "recorded");
        start_saved_transcription(&store, &jobs[0].id, options("ko", "wav", false)).unwrap();
        assert!(
            start_saved_transcription(&store, &jobs[0].id, options("ko", "wav", false)).is_err()
        );
    }
    let path = store.path(&jobs[0].id).unwrap();
    let dir = path.parent().unwrap();
    let health = fs::read_to_string(dir.join("capture-health.jsonl")).unwrap();
    let last: serde_json::Value = serde_json::from_str(health.lines().last().unwrap()).unwrap();
    assert_eq!(last["event"], "helperExit");
    assert_eq!(last["success"], true);
    assert_eq!(last["reportedFile"], true);
    let snapshots = health
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap());
    assert!(
        snapshots
            .filter_map(|snapshot| snapshot["health"].as_array().cloned())
            .any(|tracks| {
                !tracks.is_empty()
                    && tracks.iter().all(|track| {
                        track["framesReceived"].as_u64().unwrap_or_default() > 0
                            && track["framesWritten"].as_u64().unwrap_or_default() > 0
                            && track["lastCallbackUptime"].as_f64().unwrap_or_default() > 0.
                            && track["fileBytes"].as_u64()
                                == track["timelineFrames"].as_u64().map(|n| 44 + 2 * n)
                    })
            }),
        "no checkpoint with valid input and writer evidence"
    );
    assert_eq!(dir.join("마이크.wav").is_file(), mode != "system");
    assert_eq!(dir.join("시스템 소리.wav").is_file(), mode != "mic");
    let rt = Runtime {
        store: store.clone(),
        bin: binary_dir().unwrap(),
        stop: Default::default(),
    };
    assert!(rt.next().unwrap());
    assert_eq!(store.jobs().unwrap()[0].status, "completed");
    let segments = store.segments(&jobs[0].id).unwrap();
    let greeting = segments.iter().any(|line| line.raw.contains("안녕"));
    let preview_greeting = s.preview.contains("안녕");
    println!("mode={mode} peak={peak:.4} duration={:.2} preview_end={} preview_chars={} preview_greeting={preview_greeting} final_segments={} final_greeting={greeting}",
        s.seconds,s.preview_end,s.preview.chars().count(),segments.len());
    assert!(
        s.preview_end >= 12
            && !s.preview.trim().is_empty()
            && !s.preview.contains("읽을 수 없어요")
    );
    assert!(!segments.is_empty());
    // With headphones or muted speakers, a physical microphone captures the room.
    // Require the known phrase only when the playback signal reaches the selected input.
    if mode != "mic" || std::env::var_os("MEWNO_AUDIBLE_SPEAKER").is_some() {
        assert!(
            greeting && preview_greeting,
            "Known digital or audible speech was not recognized"
        );
    }
}

#[test]
fn recording_title_and_queue_survive_reopen_and_failure() {
    let tmp = tempfile::tempdir().unwrap();
    let store = Store::init(tmp.path().into()).unwrap();
    let folder = store
        .0
        .join("recordings")
        .join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&folder).unwrap();
    let id = folder.file_name().unwrap().to_str().unwrap();
    let mut opts = options("ko", "wav", true);
    opts.save_only = true;
    let journal = serde_json::to_vec(&opts).unwrap();
    let mut plan = lecture::Lecture::default();
    plan.prepare(&store).unwrap();
    assert!(plan.title.starts_with("녹음_"));
    plan.reason = Some("예약 시각 종료".into());
    fs::write(
        folder.join("session.json"),
        serde_json::to_vec(&plan).unwrap(),
    )
    .unwrap();
    fs::write(folder.join("options.json"), &journal).unwrap();
    let path = folder.join("mix.wav");
    fs::write(&path, b"incomplete").unwrap();
    capture::recover(&store).unwrap();
    assert!(store.jobs().unwrap().is_empty());
    let mut w = hound::WavWriter::create(
        &path,
        hound::WavSpec {
            channels: 1,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for _ in 0..160 {
        w.write_sample(12_i16).unwrap()
    }
    w.finalize().unwrap();
    let original = fs::read(&path).unwrap();
    capture::recover(&store).unwrap();
    fs::write(folder.join("options.json"), journal).unwrap();
    capture::recover(&store).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
    assert_eq!(store.jobs().unwrap()[0].status, "recorded");
    store
        .db()
        .unwrap()
        .execute("UPDATE jobs SET name='운영체제 / 3주차' WHERE id=?", [id])
        .unwrap();
    assert_eq!(
        lecture::export_name("운영체제 / 3주차", "wav"),
        "운영체제 _ 3주차.wav"
    );
    fs::write(
        models::path(&store, &models::model("base").unwrap()),
        b"invalid model",
    )
    .unwrap();
    start_saved_transcription(&store, id, opts.clone()).unwrap();
    assert!(start_saved_transcription(&store, id, opts).is_err());
    let store = Store::init(tmp.path().into()).unwrap();
    assert_eq!(store.jobs().unwrap()[0].status, "queued");
    let rt = Runtime {
        store: store.clone(),
        bin: tmp.path().into(),
        stop: Default::default(),
    };
    assert!(rt.next().unwrap());
    let j = store.jobs().unwrap().remove(0);
    assert_eq!(j.status, "failed");
    assert_eq!(j.reason.as_deref(), Some("예약 시각 종료"));
    assert_eq!(j.name, "운영체제 / 3주차");
    assert_eq!(fs::read(store.path(id).unwrap()).unwrap(), original);
}

#[test]
#[ignore = "requires the built recording helper in MEWNO_TEST_BIN"]
fn recovery_from_one_valid_track_retains_originals_and_registers_once() {
    use std::io::Write;
    let temp = tempfile::tempdir().unwrap();
    let store = Store::init(temp.path().into()).unwrap();
    let folder = store
        .0
        .join("recordings")
        .join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&folder).unwrap();
    let journal = serde_json::to_vec(&options("ko", "wav", false)).unwrap();
    fs::write(folder.join("options.json"), &journal).unwrap();
    let mut lecture = lecture::Lecture::default();
    lecture.prepare(&store).unwrap();
    fs::write(
        folder.join("session.json"),
        serde_json::to_vec(&lecture).unwrap(),
    )
    .unwrap();
    let mix = folder.join("mix.wav");
    fs::write(&mix, b"incomplete mix").unwrap();
    let mic = folder.join("마이크.wav");
    let mut writer = hound::WavWriter::create(
        &mic,
        hound::WavSpec {
            channels: 1,
            sample_rate: 48000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for _ in 0..48000 {
        writer.write_sample(2000_i16).unwrap();
    }
    writer.finalize().unwrap();
    let valid = fs::read(&mic).unwrap();
    fs::write(folder.join("시스템 소리.wav"), &valid[..44]).unwrap();
    // A process kill can leave a stale length and an unfinished final sample.
    let mut raw = valid;
    raw[4..8].copy_from_slice(&36_u32.to_le_bytes());
    raw[40..44].fill(0);
    raw.push(0xff);
    fs::write(&mic, &raw).unwrap();
    capture::recover(&store).unwrap();
    let mut wav = hound::WavReader::open(&mix).unwrap();
    assert_eq!(wav.duration(), 16000);
    assert!(wav.samples::<i16>().all(|s| s.unwrap() == 2000));
    assert_eq!(fs::read(&mic).unwrap(), raw);
    assert!(folder.read_dir().unwrap().flatten().any(|f| f
        .file_name()
        .to_string_lossy()
        .starts_with("damaged-")
        && fs::read(f.path()).unwrap() == b"incomplete mix"));
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].reason.as_deref(), Some("중단된 녹음 복구"));
    assert_eq!(jobs[0].status, "queued");
    fs::write(folder.join("options.json"), journal).unwrap();
    fs::OpenOptions::new()
        .append(true)
        .open(&mix)
        .unwrap()
        .write_all(b"registered")
        .unwrap();
    let bytes = fs::read(&mix).unwrap();
    capture::recover(&store).unwrap();
    assert_eq!(fs::read(&mix).unwrap(), bytes);
    assert_eq!(store.jobs().unwrap().len(), 1);
}

#[test]
#[ignore = "requires the built recording helper in MEWNO_TEST_BIN"]
fn unavailable_chrome_tab_leaves_no_recording() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::init(root.path().into()).unwrap();
    let recorder = capture::Capture::default();
    let mut options = options("auto", "wav", false);
    options.save_only = true;
    let result = recorder.start(
        store.clone(),
        "tab".into(),
        String::new(),
        uuid::Uuid::new_v4().to_string(),
        false,
        options,
        Default::default(),
    );
    assert!(result.unwrap_err().contains("Chrome 탭 연결이 끊겼어요"));
    assert!(store.jobs().unwrap().is_empty());
    let recordings = store.0.join("recordings");
    assert!(!recordings.exists() || recordings.read_dir().unwrap().next().is_none());
}

#[test]
#[ignore = "driven by MEWNO_TEST_FOUR through chrome-windows.mjs"]
fn four_chrome_sessions() {
    let out = PathBuf::from(std::env::var_os("MEWNO_QA_OUTPUT").unwrap());
    let sources: Vec<String> =
        serde_json::from_str(&std::env::var("MEWNO_QA_SOURCES").unwrap()).unwrap();
    assert_eq!(sources.len(), 4);
    fs::create_dir(out.join("store")).expect("use a fresh QA directory");
    let store = Store::init(out.join("store")).unwrap();
    fs::hard_link(
        fixture(".build/ggml-base.bin"),
        models::path(&store, &models::model("base").unwrap()),
    )
    .unwrap();
    let sessions = capture::Sessions::default();
    let mut ids = Vec::new();
    for (i, src) in sources.into_iter().enumerate() {
        let c = Arc::new(capture::Capture::default());
        let mut opts = options("auto", "wav", false);
        opts.save_only = i % 2 == 0;
        let lecture = lecture::Lecture {
            title: format!("QA-{i}"),
            duration: (i == 0).then_some(8.0),
            ..Default::default()
        };
        c.start(
            store.clone(),
            "tab".into(),
            String::new(),
            src,
            false,
            opts,
            lecture,
        )
        .unwrap();
        ids.push(c.status.lock().unwrap().id.clone());
        sessions.0.lock().unwrap().push(c);
    }
    fs::write(out.join("ready"), b"").unwrap();
    thread::sleep(Duration::from_secs(3));
    let b = sessions.get(Some(&ids[1])).unwrap();
    b.control("pause").unwrap();
    thread::sleep(Duration::from_secs(1));
    assert_eq!(b.status.lock().unwrap().phase, "paused");
    b.control("resume").unwrap();
    thread::sleep(Duration::from_secs(13));
    let states = sessions.list().unwrap();
    assert_eq!(states[0].phase, "saved", "{}", states[0].message);
    for s in &states[1..] {
        assert_eq!(s.phase, "recording", "{}", s.message);
        assert!(s.seconds > 12.0 && s.wave.iter().any(|pair| pair[1] > 0.0));
        assert!(s
            .tracks
            .iter()
            .any(|track| track.frames_written > 0 && track.file_bytes > 44));
    }
    fs::write(out.join("close-C"), b"").unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(8);
    let c = sessions.get(Some(&ids[2])).unwrap();
    while c.status.lock().unwrap().active() && std::time::Instant::now() < deadline {
        thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(
        c.status.lock().unwrap().lecture.reason.as_deref(),
        Some("탭 연결 종료")
    );
    thread::sleep(Duration::from_secs(1));
    assert!(
        sessions
            .get(Some(&ids[3]))
            .unwrap()
            .status
            .lock()
            .unwrap()
            .seconds
            > states[3].seconds + 0.5
    );
    for id in &ids {
        let c = sessions.get(Some(id)).unwrap();
        c.control("stop").unwrap();
        c.control("stop").unwrap();
    }
    for id in &ids {
        sessions.get(Some(id)).unwrap().close();
    }
    capture::recover(&store).unwrap();
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 4);
    for (i, id) in ids.iter().enumerate() {
        let job = jobs.iter().find(|job| &job.id == id).unwrap();
        assert_eq!(job.name, format!("QA-{i}"));
        assert_eq!(job.status, if i % 2 == 0 { "recorded" } else { "queued" });
        fs::copy(
            store.path(id).unwrap(),
            out.join(format!("{}.wav", ["A", "B", "C", "D"][i])),
        )
        .unwrap();
    }
    fs::write(
        out.join("states.json"),
        serde_json::to_vec_pretty(&states).unwrap(),
    )
    .unwrap();
}

#[test]
fn new_mixed_recording_is_rejected_without_creating_files() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::init(root.path().into()).unwrap();
    let capture = capture::Capture::default();
    assert!(capture
        .start(
            store.clone(),
            "both".into(),
            String::new(),
            String::new(),
            false,
            options("auto", "wav", false),
            Default::default()
        )
        .is_err());
    assert!(!store.0.join("recordings").exists());
    assert!(store.jobs().unwrap().is_empty());
}
