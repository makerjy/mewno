import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { confirm } from "@tauri-apps/plugin-dialog";
import { Icon, type IconName } from "./Icon";
import { SavedAudio, Recording, capturing, type InputMode } from "./Recording";
import { ChromeConnection, useChromeConnection } from "./ChromeConnection";
import { appearanceStyle } from "./appearance";
import { Mascot, Wordmark } from "./Mascot";
import { TranscriptionFields } from "./TranscriptionFields";
import { Result } from "./Result";
import { Setup } from "./Setup";
import {
  defaults,
  recommend,
  labels,
  clock,
  type Snapshot,
  type Device,
  type Prefs,
  type Job,
} from "./types";
type Page = "recording" | "new" | "history" | "result" | "setup" | "models" | "settings";
const nav: { id: Page; icon: IconName; label: string }[] = [
  { id: "new", icon: "plus", label: "새 전사" },
  { id: "recording", icon: "mic", label: "녹음" },
  { id: "history", icon: "history", label: "내 기록" },
  { id: "models", icon: "model", label: "모델 관리" },
  { id: "settings", icon: "settings", label: "설정" },
];
const initial: Snapshot = {
  jobs: [],
  models: [],
  transfer: { id: "", stage: "", bytes: 0, error: "" },
};
const filename = (path: string) => path.split("/").pop() ?? path;
export default function App() {
  const [page, route] = useState<Page>("new"),
    [ready, setReady] = useState(false),
    [prefs, setPrefs] = useState(defaults),
    [snap, setSnap] = useState(initial),
    [device, setDevice] = useState<Device | null>(null);
  const [listening, setListening] = useState("");
  const [input, setInput] = useState<InputMode>("mic");
  const [addingRecording, setAddingRecording] = useState(false);
  const [hiddenSessions, setHiddenSessions] = useState<string[]>([]);
  const connection = useChromeConnection(ready && page === "recording");
  const [timerTarget, setTimerTarget] = useState("");
  const sessions = snap.captures ?? [];
  const visibleSessions = sessions.filter((s) => !hiddenSessions.includes(s.id));
  const activeCount = sessions.filter((s) => capturing(s.phase)).length;
  const [editing, setEditing] = useState("");
  const [editedName, setEditedName] = useState("");

  const [files, setFiles] = useState<string[]>([]),
    [drag, setDrag] = useState(false),
    [toast, setToast] = useState(""),
    [selected, select] = useState(""),
    [query, setQuery] = useState(""),
    [historyFilter, setHistoryFilter] = useState("all"),
    [submitting, setSubmitting] = useState(false);
  const [systemDark, setSystemDark] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const guard = useRef<() => Promise<boolean>>(async () => true),
    prefRef = useRef(prefs),
    prefWrites = useRef(Promise.resolve());
  const dark = prefs.theme === "dark" || (prefs.theme === "system" && systemDark),
    records = snap.jobs;
  const rec = recommend(device, prefs.preference, snap.models);
  const installedModels = snap.models.filter((m) => m.installed);
  const smallestInstalled = [...installedModels].sort((a, b) => a.bytes - b.bytes)[0];
  const recommendedInstalled = recommend(device, prefs.preference, installedModels);
  const automatic = recommendedInstalled ?? (!device ? smallestInstalled?.id : null) ?? rec;
  const recordingAutoModel = recommendedInstalled ?? smallestInstalled?.id;
  const recordingChoice = installedModels.some((m) => m.id === prefs.model) ? prefs.model : "auto";
  const recordingModel = recordingChoice === "auto" ? recordingAutoModel : recordingChoice;
  const effective = prefs.model === "auto" ? automatic : prefs.model;
  const installed = snap.models.some((m) => m.id === effective && m.installed);
  const current = records.find((r) => r.id === selected);
  const working = records.some(
    (r) => !["failed", "completed", "cancelled", "recorded"].includes(r.status),
  );
  const transcribed = records[0]?.status === "completed",
    file = files[0],
    uploadState = working ? "working" : file ? "ready" : transcribed ? "complete" : "idle";
  const refresh = async () => setSnap(await invoke<Snapshot>("snapshot"));
  function update(v: Partial<Prefs>) {
    const next = { ...prefRef.current, ...v };
    prefRef.current = next;
    setPrefs(next);
    prefWrites.current = prefWrites.current
      .then(() => invoke<void>("set_preferences", { value: JSON.stringify(next) }))
      .catch((e) => setToast("설정 저장 실패 · " + String(e)));
  }
  async function setPage(p: Page) {
    if (await guard.current()) route(p);
  }
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [saved, state] = await Promise.all([
          invoke<string | null>("preferences"),
          invoke<Snapshot>("snapshot"),
        ]);
        if (!live) return;
        const p = { ...defaults, ...(saved ? JSON.parse(saved) : {}) };
        setPrefs(p);
        prefRef.current = p;
        setSnap(state);
        route(p.ready ? "new" : "setup");
        setReady(true);
      } catch (e) {
        if (live) setToast("작업 공간 열기 실패 · " + String(e));
      }
    })();
    invoke<Device>("device")
      .then((d) => live && setDevice(d))
      .catch((e) => live && setToast(String(e)));
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const s = await invoke<Snapshot>("snapshot");
        if (live) {
          setSnap(s);
          const clicks = await invoke<[string, string][]>("notification_clicks");
          for (const [id, kind] of clicks ?? []) {
            if (
              (kind === "warn" || kind === "silence") &&
              s.captures?.some((c) => c.id === id && capturing(c.phase))
            ) {
              setTimerTarget(id);
              route("recording");
            } else if (s.jobs.some((j) => j.id === id && j.status === "completed")) {
              select(id);
              route("result");
            } else {
              setListening(id);
              setQuery(s.jobs.find((j) => j.id === id)?.name ?? "");
              route("history");
            }
          }
          const paths = await invoke<string[]>("take_imports");
          if (live && paths.length) {
            add(paths);
            void setPage("new");
          }
        }
      } catch (e) {
        if (live) setToast(String(e));
      }
      if (live) timer = setTimeout(poll, 650);
    }
    timer = setTimeout(poll, 650);
    const media = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(media.matches);
    media.addEventListener("change", sync);
    return () => {
      live = false;
      clearTimeout(timer);
      media.removeEventListener("change", sync);
    };
  }, []);
  function add(paths: string[]) {
    setFiles((old) => Array.from(new Set([...old, ...paths])));
  }
  useEffect(() => {
    let live = true;
    const off = getCurrentWebview().onDragDropEvent((e) => {
      if (!live) return;
      const p = e.payload;
      setDrag(p.type === "over" || p.type === "enter");
      if (p.type === "drop") {
        add(p.paths);
        void setPage("new");
      }
    });
    return () => {
      live = false;
      void off.then((f) => f());
    };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 6500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        void setPage("new");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (page !== "new") return;
    const paste = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select, [role=textbox]"))
      )
        return;
      event.preventDefault();
      void invoke<string[]>("paste_media")
        .then((paths) => {
          if (paths.length) add(paths);
          else setToast("Finder에서 음성 또는 영상 파일을 복사한 뒤 붙여넣어 주세요.");
        })
        .catch((error) => setToast(String(error)));
    };
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.repeat &&
        event.key.toLowerCase() === "v"
      )
        paste(event);
    };
    window.addEventListener("keydown", shortcut);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("paste", paste);
    };
  }, [page]);
  async function browse() {
    try {
      const paths = await invoke<string[]>("pick_media");
      if (paths) add(paths);
    } catch (e) {
      setToast(String(e));
    }
  }
  const hint = [
    prefs.field === "일반" ? "" : prefs.field === "직접 입력" ? prefs.customField : prefs.field,
    prefs.hint,
  ]
    .filter(Boolean)
    .join(", ");
  async function start() {
    if (!installed) {
      await setPage("models");
      return;
    }
    if (!files.length || submitting) return;
    setSubmitting(true);
    try {
      const paths = [...files];
      const b = await invoke<{ added: number; skipped: number }>("enqueue", {
        paths,
        options: { model: effective, lang: prefs.lang, mode: prefs.mode, hint, cpu: prefs.cpu },
      });
      setFiles((old) => old.filter((p) => !paths.includes(p)));
      setToast(b.added + "개 작업 추가" + (b.skipped ? " · 중복 " + b.skipped + "개 제외" : ""));
      await refresh();
    } catch (e) {
      setToast(String(e));
    } finally {
      setSubmitting(false);
    }
  }
  async function act(j: Job, action: string) {
    try {
      if (
        action === "delete" &&
        !(await confirm("이 전사 기록과 수정 내용을 삭제할까요? 원본 녹음은 보존됩니다."))
      )
        return;
      await invoke("job_action", { id: j.id, action });
      await refresh();
    } catch (e) {
      setToast(String(e));
    }
  }
  async function transcribeSaved(job: Job) {
    if (!recordingModel) {
      await setPage("models");
      return;
    }
    try {
      await invoke("transcribe_recording", {
        id: job.id,
        options: { model: recordingModel, lang: prefs.lang, mode: "wav", cpu: prefs.cpu, hint },
      });
      await refresh();
      setToast("전사 대기열에 추가했어요.");
    } catch (e) {
      setToast(String(e));
    }
  }
  function recordList(all = false, recordingsOnly = false) {
    const list = all
      ? records.filter(
          (r) =>
            r.name.toLowerCase().includes(query.trim().toLowerCase()) &&
            (historyFilter === "all" ||
              (historyFilter === "recording" ? r.recording : r.status === historyFilter)),
        )
      : (recordingsOnly ? records.filter((r) => r.recording) : records).slice(0, 3);
    return (
      <div className="records">
        {list.map((r) => (
          <div className="record" key={r.id}>
            <span className="file-icon sage">
              <Icon name="file" size={23} />
            </span>
            <div className="record-info">
              <strong>{r.name}</strong>
              <span>
                {r.duration ? clock(r.duration) + " · " : ""}Whisper {r.model} · {labels[r.status]}{" "}
                {r.message}
              </span>
            </div>
            {r.recording && (
              <details className="record-menu">
                <summary aria-label={r.name + " 관리"}>•••</summary>
                {editing === r.id ? (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        await invoke("rename_recording", { id: r.id, name: editedName });
                        setEditing("");
                        await refresh();
                      } catch (e) {
                        setToast(String(e));
                      }
                    }}
                  >
                    <input
                      aria-label="새 녹음 이름"
                      autoFocus
                      maxLength={160}
                      value={editedName}
                      onChange={(e) => setEditedName(e.target.value)}
                    />
                    <button>저장</button>
                  </form>
                ) : (
                  <button
                    onClick={() => {
                      setEditing(r.id);
                      setEditedName(r.name);
                    }}
                  >
                    이름 변경
                  </button>
                )}
                <button
                  onClick={() =>
                    invoke("export_wav", { id: r.id }).catch((e) => setToast(String(e)))
                  }
                >
                  WAV 내보내기
                </button>
                {r.reason && <small>{r.reason}</small>}
              </details>
            )}
            {r.status === "recorded" ? (
              <>
                <button
                  className="text-button"
                  onClick={() => setListening(listening === r.id ? "" : r.id)}
                >
                  듣기
                </button>
                <button className="primary" onClick={() => transcribeSaved(r)}>
                  전사하기
                </button>
              </>
            ) : r.status === "completed" ? (
              <button
                className="secondary"
                onClick={() => {
                  select(r.id);
                  void setPage("result");
                }}
              >
                결과 열기
              </button>
            ) : ["failed", "cancelled"].includes(r.status) ? (
              <button className="secondary" onClick={() => act(r, "retry")}>
                재시도
              </button>
            ) : (
              <button
                disabled={r.status === "cancelling"}
                className="secondary"
                onClick={() => act(r, "cancel")}
              >
                취소
              </button>
            )}
            {r.status === "failed" &&
              smallestInstalled &&
              smallestInstalled.bytes < (snap.models.find((m) => m.id === r.model)?.bytes ?? 0) && (
                <button
                  className="secondary"
                  onClick={() =>
                    invoke("retry_with_model", { id: r.id, model: smallestInstalled.id })
                      .then(refresh)
                      .catch((e) => setToast(String(e)))
                  }
                >
                  {smallestInstalled.id}로 재시도
                </button>
              )}
            {r.recording && listening === r.id && <SavedAudio id={r.id} notify={setToast} />}
            {all && ["completed", "failed", "cancelled", "recorded"].includes(r.status) && (
              <details className="record-menu">
                <summary aria-label={r.name + " 더보기"}>•••</summary>
                <button onClick={() => act(r, "delete")}>삭제</button>
              </details>
            )}
          </div>
        ))}
        {!list.length && (
          <p className="empty">
            {all && (query || historyFilter !== "all")
              ? "조건에 맞는 기록이 없어요."
              : "아직 전사 기록이 없어요."}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className={`app ${dark ? "dark" : ""}`} style={appearanceStyle(prefs.palette, dark)}>
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setPage("new");
          }}
        >
          <Wordmark />
        </a>
        <nav>
          {nav.map((n) => (
            <button
              key={n.id}
              className={`nav-item ${page === n.id || (page === "result" && n.id === "history") ? "active" : ""}`}
              title={n.label}
              aria-label={n.label}
              aria-current={page === n.id ? "page" : undefined}
              onClick={() => setPage(n.id)}
            >
              <Icon name={n.icon} />
              <span>{n.label}</span>
              {n.id === "new" && <span className="shortcut">⌘ N</span>}
              {n.id === "history" && <span className="count">{records.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="security-status" title="파일은 외부 서버에 업로드되지 않아요.">
            <Icon name="shield" size={16} />
            <span>내 기기에서 안전하게</span>
            <span className="status-dot" />
          </div>
          <div className="sidebar-foot">
            <span>
              mewno <small>v0.3.0</small>
            </span>
            <div className="theme-switch">
              <button
                className={!dark ? "selected" : ""}
                onClick={() => update({ theme: "light" })}
                aria-label="라이트 모드"
              >
                <Icon name="sun" size={16} />
              </button>
              <button
                className={dark ? "selected" : ""}
                onClick={() => update({ theme: "dark" })}
                aria-label="다크 모드"
              >
                <Icon name="moon" size={15} />
              </button>
            </div>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div>
            <span>
              {page === "result"
                ? "전사 결과"
                : page === "setup"
                  ? "초기 설정"
                  : nav.find((n) => n.id === page)?.label}
            </span>
          </div>
          <div className="top-status">
            {sessions.some((s) => capturing(s.phase)) && page !== "recording" && (
              <button
                className="rec-global"
                onClick={() => {
                  void setPage("recording");
                }}
              >
                진행 중인 녹음
              </button>
            )}
            <span className="status-dot" />
            로컬 모드
          </div>
        </header>
        <main
          className={
            page === "new" || page === "recording"
              ? "transcription-main"
              : page === "result"
                ? "result-main"
                : undefined
          }
        >
          {ready && page === "new" && (
            <>
              <section className="transcription-heading">
                <h1>새 전사</h1>
              </section>
              <section
                className={`upload-card ${working ? "is-working" : ""}`}
                data-state={uploadState}
                aria-label="전사할 파일 업로드"
              >
                <div className="dropzone-embrace">
                  <button
                    className={`dropzone ${drag ? "dragging" : ""} ${file ? "has-file" : ""}`}
                    onClick={browse}
                  >
                    <span className="upload-illustration" aria-hidden="true">
                      <Icon name="file" size={24} />
                    </span>
                    <span className="dropzone-copy">
                      <strong>
                        {files.length ? "파일 더 추가" : "전사할 파일을 여기에 놓으세요"}
                      </strong>
                      <span>클릭해서 선택하거나 Finder에서 복사 후 ⌘V</span>
                    </span>
                    <Mascot className="upload-mascot" />
                  </button>
                </div>
                {files.length > 0 && (
                  <ul className="file-list">
                    {files.map((p) => (
                      <li key={p}>
                        <span title={p}>{filename(p)}</span>
                        <button
                          className="text-button"
                          aria-label={filename(p) + " 제외"}
                          onClick={() => setFiles((old) => old.filter((f) => f !== p))}
                        >
                          제외
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="upload-controls">
                  <TranscriptionFields
                    models={snap.models}
                    automatic={automatic}
                    model={prefs.model}
                    lang={prefs.lang}
                    update={update}
                  />
                  <div className="upload-bottom">
                    <button
                      className="primary"
                      disabled={submitting || (installed && !files.length)}
                      onClick={start}
                    >
                      <Icon name={installed ? "play" : "download"} size={16} />
                      {installed ? "전사 시작" : "모델 설치하기"}
                      <Icon name="arrow" size={17} />
                    </button>
                  </div>
                </div>
                <p className="upload-feedback">
                  {" "}
                  {installed
                    ? "선택한 파일은 이 Mac에서 순서대로 전사합니다."
                    : "처음 한 번 전사 모델을 받아 주세요."}
                </p>
              </section>
              <section className="recent-section">
                <div className="section-heading">
                  <h2>
                    최근 기록 <span className="number">{records.length}</span>
                  </h2>
                  <button className="text-button" onClick={() => setPage("history")}>
                    전체 보기
                    <Icon name="arrow" size={15} />
                  </button>
                </div>
                {recordList()}
              </section>
            </>
          )}
          {ready && page === "recording" && (
            <>
              <div className="recording-workspace">
                <header className="recording-heading">
                  <div>
                    <h1>녹음</h1>
                    {activeCount > 0 ? (
                      <p>진행 중 {activeCount}개</p>
                    ) : (
                      <p>마이크 또는 Mac에서 재생되는 소리를 녹음하세요.</p>
                    )}
                  </div>
                  <div className="recording-toolbar">
                    <ChromeConnection connection={connection} notify={setToast} />
                    {visibleSessions.length > 0 && (
                      <button
                        className="secondary"
                        aria-expanded={addingRecording}
                        onClick={() => setAddingRecording((value) => !value)}
                      >
                        {addingRecording ? "추가 닫기" : "＋ 녹음 추가"}
                      </button>
                    )}
                  </div>
                </header>
                {(() => {
                  const shared = {
                    setMode: setInput,
                    showTimer: false,
                    connection,
                    sessions,
                    models: installedModels,
                    automatic: recordingAutoModel,
                    modelChoice: recordingChoice,
                    prefs,
                    update,
                    metadataModel: recordingModel ?? rec ?? snap.models[0]?.id,
                    options: {
                      model: recordingModel,
                      lang: prefs.lang,
                      mode: "wav",
                      hint,
                      cpu: prefs.cpu,
                    },
                    install: () => void setPage("models"),
                    refresh,
                    notify: setToast,
                    onStart: () => setAddingRecording(false),
                  };
                  return (
                    <>
                      {(!visibleSessions.length || addingRecording) && (
                        <Recording {...shared} mode={input} />
                      )}
                      {visibleSessions.length > 0 && (
                        <div className="recording-grid" data-count={visibleSessions.length}>
                          {visibleSessions.map((session) => (
                            <Recording
                              {...shared}
                              key={session.id}
                              capture={session}
                              showTimer={timerTarget === session.id}
                              mode={session.mode === "mic" ? "mic" : "system"}
                              job={records.find((job) => job.id === session.id)}
                              openJob={(job) => {
                                if (job.status === "completed") {
                                  select(job.id);
                                  void setPage("result");
                                } else {
                                  setListening(job.id);
                                  setQuery("");
                                  setHistoryFilter("all");
                                  void setPage("history");
                                }
                              }}
                              dismiss={() =>
                                setHiddenSessions((current) => [...current, session.id])
                              }
                            />
                          ))}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
              <section className="recent-section">
                <div className="section-heading">
                  <h2>최근 녹음</h2>
                </div>
                {recordList(false, true)}
              </section>
            </>
          )}
          {page === "history" && (
            <>
              <section className="simple-heading">
                <h1>내 기록</h1>
              </section>
              <div className="search-box">
                <Icon name="search" />
                <input
                  aria-label="파일명으로 기록 검색"
                  placeholder="파일명으로 기록 검색"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <select
                  aria-label="기록 필터"
                  value={historyFilter}
                  onChange={(e) => setHistoryFilter(e.target.value)}
                >
                  <option value="all">전체</option>
                  <option value="recording">녹음</option>
                  <option value="completed">전사 완료</option>
                  <option value="failed">실패</option>
                </select>
              </div>
              {recordList(true)}
            </>
          )}
          {page === "result" && current && (
            <Result
              key={current.id}
              job={current}
              notify={setToast}
              guard={guard}
              back={() => setPage("history")}
            />
          )}
          {(page === "models" || page === "settings" || page === "setup") && (
            <Setup
              key={page}
              page={page}
              prefs={prefs}
              update={update}
              snap={snap}
              device={device}
              notify={setToast}
              refresh={refresh}
              finish={() => {
                update({ ready: true });
                void setPage("new");
              }}
            />
          )}
          {!ready && <p role="status">작업 공간을 여는 중…</p>}
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
          <button aria-label="알림 닫기" onClick={() => setToast("")}>
            <Icon name="close" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
