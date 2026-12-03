import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LectureControls, blankLecture } from "./LectureControls";
import { RecordingPlayer } from "./RecordingPlayer";
import { Icon } from "./Icon";
import { Waveform } from "./Waveform";
import { TranscriptionFields, languages } from "./TranscriptionFields";
import {
  clock,
  labels,
  type CaptureStatus,
  type ChromeTabSource,
  type Job,
  type Model,
  type Prefs,
} from "./types";

import type { ChromeConnectionState } from "./ChromeConnection";

export const inputs = {
  mic: "마이크",
  system: "시스템 소리",
} as const;
export type InputMode = keyof typeof inputs;
const chrome = "com.google.Chrome";
const chromeTabs = "chrome:tabs";
export const capturing = (phase?: string) =>
  ["starting", "recording", "paused", "finishing"].includes(phase ?? "");
type Props = {
  mode: InputMode;
  setMode: (mode: InputMode) => void;
  onStart: (id: string) => void;
  showTimer: boolean;
  models: Model[];
  automatic?: string;
  modelChoice: string;
  prefs: Prefs;
  update: (values: Partial<Prefs>) => void;
  metadataModel?: string;
  capture?: CaptureStatus;
  connection: ChromeConnectionState;
  job?: Job;
  openJob?: (job: Job) => void;
  dismiss?: () => void;
  sessions: CaptureStatus[];
  options: { model?: string; lang: string; hint: string; mode: string; cpu: boolean };
  install: () => void;
  refresh: () => Promise<void>;
  notify: (message: string) => void;
};
export function Recording({
  mode,
  setMode,
  onStart,
  showTimer,
  models,
  automatic,
  modelChoice,
  prefs,
  update,
  metadataModel,
  capture,
  connection,
  job,
  openJob,
  dismiss,
  sessions,
  options,
  install,
  refresh,
  notify,
}: Props) {
  const [backend, setBackend] = useState(""),
    [micAccess, setMicAccess] = useState("");
  type Source = { id: string; name: string };
  const [devices, setDevices] = useState<Source[]>([]);
  const [apps, setApps] = useState<Source[]>([]);
  const [pending, setPending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const active = capturing(capture?.phase);
  const phase = capture?.phase;
  const [lecture, setLecture] = useState(
    capture?.lecture ?? { ...blankLecture, ...prefs.recordingAlerts },
  );
  const [timerOpen, setTimerOpen] = useState(showTimer);
  const [chooseChromeTab, setChooseChromeTab] = useState(false);
  const [tab, setTab] = useState("");
  const [tabQuery, setTabQuery] = useState("");
  const { tabs, error: tabListError, host, check } = connection;
  const optionsId = useId();
  useEffect(() => {
    if (showTimer) setTimerOpen(true);
  }, [showTimer]);
  const [draftChanged, setDraftChanged] = useState(false);
  useEffect(() => {
    if (!active || !capture?.id || !draftChanged) return;
    if (
      (lecture.duration != null && lecture.duration <= 0) ||
      (lecture.silence != null && lecture.silence <= 0)
    )
      return;
    const timer = setTimeout(() => {
      invoke("configure_capture", { id: capture.id, lecture })
        .then(() => setDraftChanged(false))
        .catch((e) => notify(String(e)));
    }, 250);
    return () => clearTimeout(timer);
  }, [lecture, active, capture?.id, draftChanged, notify]);
  const locked = active || pending;
  const mic = mode === "mic";
  const system = mode !== "mic";
  const auto = capture ? capture.auto_transcribe : prefs.recordingAuto;
  const live = capture ? capture.live : prefs.recordingLive;
  const useModel = auto || live;
  const model = capture ? capture.model : options.model;
  const lang = capture ? capture.lang : options.lang;
  const needsModel = useModel && !model;
  const device = active && capture ? capture.device : prefs.recordingMic;
  const appId = active && capture ? capture.source : prefs.recordingApp;
  const useTab = active ? capture?.mode === "tab" : mode === "system" && chooseChromeTab;
  const source = useTab ? (active ? capture!.source : tab) : appId;
  const selectedTab = tabs.find((item) => item.id === source);
  const busyTabs = new Set(
    sessions
      .filter((session) => session.mode === "tab" && capturing(session.phase))
      .map((session) => session.source),
  );
  const tabInUse = busyTabs.has(source);
  const windows = new Map<number, ChromeTabSource[]>();
  const search = tabQuery.trim().toLocaleLowerCase();
  for (const item of tabs) {
    if (
      search &&
      !`${item.name} ${item.windowId} ${item.tabId}`.toLocaleLowerCase().includes(search)
    )
      continue;
    const group = windows.get(item.windowId) ?? [];
    group.push(item);
    windows.set(item.windowId, group);
  }
  useEffect(() => {
    if (capture) return;
    let mounted = true;
    let revision = 0;
    async function load() {
      const request = ++revision;
      try {
        const v = await invoke<{
          devices: Source[];
          apps: Source[];
          backend: string;
          microphoneAccess: string;
        }>("capture_devices", { mode });
        if (mounted && request === revision) {
          setDevices(v.devices);
          setApps(v.apps);
          setBackend(v.backend);
          setMicAccess(v.microphoneAccess);
        }
      } catch (e) {
        if (mounted && request === revision) notify(String(e));
      }
    }
    void load();
    window.addEventListener("focus", load);
    return () => {
      mounted = false;
      window.removeEventListener("focus", load);
    };
  }, [mode, capture?.id, notify]);
  async function command(action: string) {
    setPending(true);
    try {
      if (action === "start") {
        const id = await invoke<string>("capture_start", {
          lecture: { ...lecture, channel: "all" },
          mode: useTab ? "tab" : mode,
          device: mic ? device : "",
          source: system ? source : "",
          live,
          options: { ...options, model: model ?? metadataModel, save_only: !auto },
        });
        await refresh();
        onStart(id);
        return;
      } else {
        if (action === "stop" && draftChanged && capture) {
          await invoke("configure_capture", { id: capture.id, lecture }).catch((e) =>
            notify("마지막 설정 변경을 적용하지 못했어요. 기존 설정으로 저장합니다. " + String(e)),
          );
        }
        await invoke("capture_control", { action, id: capture?.id });
      }
      await refresh();
    } catch (e) {
      notify(String(e));
    } finally {
      setPending(false);
    }
  }
  const inputLabel: Record<string, string> = {
    connecting: "입력 연결 중",
    audible: "소리 감지",
    silent: "입력 연결 · 소리 대기",
    stalled: "입력 신호 끊김",
    disconnected: "입력 신호 끊김",
  };
  const status =
    (
      {
        error: "녹음 오류",
        saved: "저장 완료",
        queued: "저장 완료",
        starting: "입력 연결 중",
        recording: inputLabel[capture?.input_state ?? ""] ?? "녹음 중",
        paused: "일시정지",
        finishing: "저장 중",
      } as Record<string, string>
    )[phase ?? ""] ?? "녹음 대기";
  const currentAccess = capture?.access ?? "";
  const micDenied = mic && (micAccess === "denied" || currentAccess === "microphoneDenied");
  const systemDenied = system && currentAccess === "denied";
  const openPrivacy = () => invoke("open_capture_privacy").catch((e) => notify(String(e)));
  const permissionHint = (pane: string) => (
    <div className="source-error" role="alert">
      ‘{pane}’에서 Mewno를 허용한 뒤 앱을 다시 열어 주세요.{" "}
      <button onClick={openPrivacy}>권한 설정 열기</button>
    </div>
  );
  const accessHint = active
    ? (
        {
          checking: "macOS의 시스템 오디오 접근 응답을 기다리고 있어요.",
          microphonePending: "macOS에서 마이크 사용을 허용해 주세요.",
          waitingBuffer: useTab
            ? "선택한 Chrome 탭의 오디오에 연결 중이에요."
            : "시스템 오디오 연결 중이에요. 권한 창이 보이면 응답해 주세요.",
          waitingSignal: useTab
            ? "연결됐어요. 선택한 Chrome 탭에서 오디오를 재생해 주세요."
            : "오디오 입력은 연결됐지만 아직 소리가 없어요. 소리가 재생 중이라면 선택한 앱과 시스템 오디오 권한을 확인해 주세요.",
        } as Record<string, string>
      )[currentAccess ?? ""]
    : "";
  const unavailableMic = mic && !!device && !devices.some((d) => d.id === device);
  const unavailableApp = system && !useTab && !!appId && !apps.some((app) => app.id === appId);
  const unavailableTab = useTab && (!selectedTab || tabInUse);
  const displayedChoice = active && model !== options.model ? (model ?? "auto") : modelChoice;
  const sourceName = capture?.chromeSource
    ? `Chrome 창 ${capture.chromeSource.windowId} · ${capture.chromeSource.name}`
    : capture &&
      (capture.mode === "both"
        ? "기존 혼합 녹음"
        : capture.mode === "tab"
          ? "Chrome 탭"
          : mode === "system" && capture.source === chrome
            ? "Chrome · 모든 창"
            : inputs[mode]);
  const partial = !!job?.reason && /부분|중단|탭 연결 종료/.test(job.reason);
  const bytes =
    capture?.tracks?.reduce((total, track) => total + Math.max(0, track.fileBytes), 0) ?? 0;
  const modelSummary = model
    ? (displayedChoice === "auto" ? "자동 추천 · " : "Whisper ") + model
    : useModel
      ? "설치된 모델 없음"
      : "모델 사용 안 함";
  return (
    <section
      className={`record-studio ${capture ? "session-card" : "record-composer"}`}
      aria-label={capture?.lecture.title || "새 녹음"}
      data-phase={phase}
    >
      {!capture && (
        <div className="source-modes" role="group" aria-label="녹음 소스">
          {Object.entries(inputs).map(([id, label]) => (
            <button
              key={id}
              disabled={pending}
              aria-pressed={id === mode}
              onClick={() => {
                if (id === mode) return;
                setTab("");
                setTabQuery("");
                setChooseChromeTab(false);
                setMode(id as InputMode);
              }}
            >
              <Icon name={id === "mic" ? "mic" : "volume"} size={16} /> {label}
            </button>
          ))}
        </div>
      )}
      {capture && (
        <>
          {active && (
            <input
              className="session-name"
              aria-label="녹음 이름"
              maxLength={160}
              value={lecture.title}
              onChange={(e) => {
                setLecture({ ...lecture, title: e.target.value });
                setDraftChanged(true);
              }}
            />
          )}
          {!active && <h2 className="session-name">{capture.lecture.title}</h2>}
          <div
            className="session-source"
            tabIndex={0}
            aria-label={[sourceName, status].filter(Boolean).join(" · ")}
            title={sourceName}
          >
            <Icon name={mode === "mic" ? "mic" : "volume"} size={14} />
            <span>{sourceName}</span>
            <div className="source-tooltip" aria-hidden="true">
              {sourceName}
              {capture.chromeSource && (
                <small>
                  탭 {capture.chromeSource.tabId} · {status}
                </small>
              )}
            </div>
          </div>
          <div className="record-monitor">
            <div className="monitor-heading">
              <span className={`monitor-state ${phase ?? ""}`}>
                <i />
                {partial ? "부분 저장" : status}
              </span>
              <time aria-label="경과 시간">{clock(Math.floor(capture.elapsed) * 1000)}</time>
            </div>
            {active && <Waveform id={capture.id} mode={capture.mode} phase={phase} />}
            <div className="session-measure">
              <span>
                {Math.abs(capture.elapsed - capture.seconds) >= 1
                  ? `오디오 ${clock(Math.floor(capture.seconds) * 1000)}`
                  : ""}
              </span>
              {active && bytes > 0 && <span>기록된 트랙 {(bytes / 1048576).toFixed(1)} MB</span>}
              {job && <span>{labels[job.status] ?? job.status}</span>}
            </div>
          </div>
          {active ? (
            <div className="rec-actions">
              {(phase === "paused" || phase === "recording") && (
                <button
                  className="secondary"
                  disabled={pending}
                  onClick={() => command(phase === "paused" ? "resume" : "pause")}
                >
                  {phase === "paused" ? "재개" : "일시정지"}
                </button>
              )}
              <button
                className="stop-capture"
                disabled={pending || phase === "finishing"}
                onClick={() => command("stop")}
              >
                {phase === "finishing"
                  ? "저장 중"
                  : phase === "starting"
                    ? "시작 취소"
                    : "녹음 종료"}
              </button>
            </div>
          ) : (
            <div className="rec-actions">
              {job?.reason && <span className="rec-note">{job.reason}</span>}
              {job && (
                <button className="secondary" onClick={() => openJob?.(job)}>
                  기록 열기
                </button>
              )}
              {dismiss && (
                <button className="text-button" onClick={dismiss}>
                  카드 닫기
                </button>
              )}
            </div>
          )}
        </>
      )}
      {(!capture || active) && (
        <LectureControls
          value={lecture}
          change={(value) => {
            if (
              ["warn", "saved", "transcribed", "errors"].some(
                (key) => value[key as keyof typeof value] !== lecture[key as keyof typeof lecture],
              )
            ) {
              const { warn, saved, transcribed, errors } = value;
              update({ recordingAlerts: { warn, saved, transcribed, errors } });
            }
            setLecture(value);
            setDraftChanged(true);
          }}
          capture={active ? capture : undefined}
          notify={notify}
          open={timerOpen}
          setOpen={setTimerOpen}
          showName={!capture}
        />
      )}
      {active &&
        !!capture?.lecture.silence &&
        capture.quiet > 0 &&
        capture.lecture.silence - capture.quiet <= 30 && (
          <div role="alert">
            무음 종료까지 {Math.max(0, Math.ceil(capture.lecture.silence - capture.quiet))}초{" "}
            <button onClick={() => command("continue")}>계속 녹음</button>{" "}
            <button onClick={() => command("stop")}>지금 종료</button>
          </div>
        )}
      {!capture && (
        <div className="studio-transport">
          <div className="record-fields">
            {mic && (
              <div>
                <label className="rec-device">
                  <span>입력 마이크</span>
                  <select
                    disabled={locked}
                    value={device}
                    onChange={(e) => update({ recordingMic: e.target.value })}
                  >
                    <option value="">시스템 기본 마이크</option>
                    {unavailableMic && <option value={device}>선택한 마이크 · 연결 확인</option>}
                    {devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
                {micDenied && permissionHint("마이크")}
              </div>
            )}
            {system && (
              <div>
                <label className="rec-device">
                  <span>녹음할 앱</span>
                  <select
                    disabled={locked}
                    value={useTab ? chromeTabs : appId}
                    onChange={(e) => {
                      const selected = e.target.value;
                      setTab("");
                      setTabQuery("");
                      setChooseChromeTab(selected === chromeTabs);
                      if (selected !== chromeTabs) update({ recordingApp: selected });
                    }}
                  >
                    <option value="">재생 중인 모든 앱</option>
                    {mode === "system" && <option value={chromeTabs}>Chrome · 창과 탭 선택</option>}
                    {unavailableApp && <option value={appId}>선택한 앱 · 실행 확인</option>}
                    {apps.map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name}
                        {app.id === chrome ? " · 모든 창" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {mode === "system" && !useTab && (
                  <button
                    type="button"
                    className="record-disclosure chrome-picker-shortcut"
                    onClick={() => {
                      setTab("");
                      setChooseChromeTab(true);
                    }}
                  >
                    Chrome 창과 탭 선택
                  </button>
                )}
                {useTab && (
                  <div className="chrome-tab-field">
                    {tabs.length > 0 && (
                      <label className="tab-search">
                        <Icon name="search" size={15} />
                        <input
                          type="search"
                          aria-label="승인된 탭 검색"
                          placeholder="탭 제목이나 번호 검색"
                          value={tabQuery}
                          onChange={(e) => setTabQuery(e.target.value)}
                        />
                      </label>
                    )}
                    {search && !windows.size && (
                      <p className="rec-note">검색과 일치하는 탭이 없어요.</p>
                    )}

                    {windows.size > 0 && (
                      <div className="chrome-source-list" aria-label="승인된 Chrome 탭">
                        {Array.from(windows)
                          .sort(([a], [b]) => a - b)
                          .map(([windowId, items]) => (
                            <fieldset key={windowId}>
                              <legend>Chrome 창 {windowId}</legend>
                              {items.map((item) => {
                                const busy = busyTabs.has(item.id);
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    className="chrome-source-option"
                                    disabled={pending || busy}
                                    aria-pressed={tab === item.id}
                                    onClick={() => setTab(item.id)}
                                    title={item.name}
                                  >
                                    <Icon name="volume" size={14} />
                                    <span>{item.name}</span>
                                    <small>
                                      탭 {item.tabId}
                                      {busy ? " · 녹음 중" : ""}
                                    </small>
                                  </button>
                                );
                              })}
                            </fieldset>
                          ))}
                      </div>
                    )}
                    <p className="rec-note" role="status">
                      {tabListError ||
                        (tab
                          ? !selectedTab
                            ? "연결이 끊겼어요. 해당 탭에서 확장을 누른 뒤 다시 선택하세요."
                            : tabInUse
                              ? "이 탭은 이미 녹음 중이에요."
                              : `Chrome 창 ${selectedTab.windowId} · ${selectedTab.name} · 연결됨`
                          : tabs.length
                            ? "녹음할 창과 탭을 선택하세요."
                            : host?.registered
                              ? "승인된 탭이 없어요. Chrome에서 녹음할 탭의 Mewno 확장 아이콘을 누르세요."
                              : "위의 Chrome 연결 안내에서 확장과 연결 도우미를 확인하세요.")}
                    </p>
                    <button type="button" className="text-button" onClick={() => void check()}>
                      탭 목록 새로고침
                    </button>
                  </div>
                )}
                {systemDenied &&
                  permissionHint(
                    backend === "screen" ? "화면 및 시스템 오디오 녹음" : "시스템 오디오 녹음만",
                  )}
              </div>
            )}
          </div>
          <div className="rec-actions">
            <button
              className="primary"
              disabled={
                pending ||
                unavailableTab ||
                micDenied ||
                (!needsModel && (unavailableMic || unavailableApp || !metadataModel))
              }
              onClick={() => (needsModel ? install() : command("start"))}
            >
              <i className="record-mark" /> {needsModel ? "모델 설치하기" : "녹음 시작"}
            </button>
          </div>
        </div>
      )}
      {capture && micDenied && permissionHint("마이크")}
      {capture &&
        systemDenied &&
        permissionHint(
          backend === "screen" ? "화면 및 시스템 오디오 녹음" : "시스템 오디오 녹음만",
        )}
      {accessHint && (
        <p className="rec-note" role="status">
          {accessHint}{" "}
          {currentAccess === "waitingSignal" && system && !useTab && (
            <button onClick={openPrivacy}>권한 설정 열기</button>
          )}
        </p>
      )}
      <div className="record-summary">
        <div className="record-facts" aria-label="현재 전사 설정">
          <span>
            <Icon name="model" size={14} />
            {modelSummary}
          </span>
          <span>{lang === "auto" ? "언어 자동" : languages[lang]}</span>
          <span className={auto ? "auto-on" : undefined}>종료 후 전사 {auto ? "ON" : "OFF"}</span>
          {live && <span>부분 전사 ON</span>}
        </div>
        <button
          type="button"
          className="record-disclosure"
          aria-expanded={expanded}
          aria-controls={optionsId}
          onClick={() => setExpanded(!expanded)}
        >
          전사 설정 <Icon name="chevron" size={14} />
        </button>
      </div>
      <div id={optionsId} hidden={!expanded} className="record-options">
        <fieldset disabled={!!capture || locked} aria-label="전사 설정">
          <TranscriptionFields
            models={models}
            automatic={automatic}
            model={displayedChoice}
            lang={lang}
            update={update}
          />
          <button type="button" className="record-manager" onClick={install}>
            모델 관리 <Icon name="arrow" size={13} />
          </button>
          <div className="record-toggles">
            <label>
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => update({ recordingAuto: e.target.checked })}
              />
              녹음 종료 후 자동 전사
            </label>
            <label>
              <input
                type="checkbox"
                checked={live}
                onChange={(e) => update({ recordingLive: e.target.checked })}
              />
              녹음 중 부분 전사 보기
            </label>
          </div>
        </fieldset>
      </div>
      {active && capture?.live && (
        <div className="rec-preview">
          <b>부분 전사 {capture.preview_end ? clock(capture.preview_end * 1000) : ""}</b>
          <p>
            {capture.preview || "약 12초씩 듣고 옮기는 중이에요. 최종 전사는 원본 전체를 사용해요."}
          </p>
        </div>
      )}
      {capture?.message && !active && !micDenied && !systemDenied && (
        <p
          role={phase === "error" ? "alert" : "status"}
          className={"rec-message " + (phase === "error" ? "error" : "")}
        >
          {capture.message}
        </p>
      )}
    </section>
  );
}

export function SavedAudio({ id, notify }: { id: string; notify: (msg: string) => void }) {
  return <RecordingPlayer id={id} notify={notify} autoPlay />;
}
