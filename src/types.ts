export type Job = {
  recording?: boolean;
  reason?: string;
  id: string;
  name: string;
  status: string;
  model: string;
  lang: string;
  detected: string;
  duration: number;
  message: string;
};
export type Segment = {
  seq: number;
  start: number;
  end: number;
  raw: string;
  edited: string;
  encoding_warning: boolean;
};
export type Model = { id: string; bytes: number; installed: boolean; license: string };
export type Lecture = {
  title: string;
  duration?: number;
  deadline?: number;
  silence?: number;
  channel: string;
  warn: boolean;
  saved: boolean;
  transcribed: boolean;
  errors: boolean;
};
export type ChromeTabSource = {
  id: string;
  name: string;
  tabId: number;
  windowId: number;
};
export type ChromeCaptureSource = Omit<ChromeTabSource, "id"> & {
  captureId: string;
  sessionId: string;
};
export type CaptureStatus = {
  started_at_ms: number;
  tracks: { source: string; framesWritten: number; timelineFrames: number; fileBytes: number; lastCallbackUptime: number }[];
  id: string;
  device: string;
  source: string;
  lecture: Lecture;
  elapsed: number;
  remaining?: number;
  quiet: number;
  connected: boolean;
  input_state?: string;
  chromeSource?: ChromeCaptureSource | null;
  access?: string;
  model: string;
  lang: string;
  auto_transcribe: boolean;
  phase: string;
  mode: string;
  seconds: number;
  level: number;
  live: boolean;
  preview: string;
  preview_end: number;
  message: string;
};
export type Snapshot = {
  captures?: CaptureStatus[];
  jobs: Job[];
  models: Model[];
  transfer: { id: string; stage: string; bytes: number; error: string };
};
export type Device = {
  os: string | null;
  arch: string;
  cpu: string | null;
  cores: number | null;
  gpu: string | null;
  total: number | null;
  available: number | null;
  disk: number | null;
  vram: null;
};
export const defaults = {
  ready: false,
  theme: "system",
  palette: "classic",
  model: "auto",
  lang: "auto",
  mode: "auto",
  cpu: false,
  purpose: "학습 · 강의",
  field: "일반",
  customField: "",
  hint: "",
  preference: "균형",
  recordingAuto: true,
  recordingAlerts: { warn: false, saved: false, transcribed: false, errors: false },
  recordingLive: false,
  recordingMic: "",
  recordingApp: "",
};
export type Prefs = typeof defaults;
export const labels: Record<string, string> = {
  recorded: "녹음 저장됨",
  queued: "대기 중",
  analyzing: "모델 확인 중",
  preprocessing: "음원 변환 중",
  loading: "구간 준비 중",
  transcribing: "전사 중",
  completed: "완료",
  cancelling: "취소 중",
  cancelled: "취소됨",
  failed: "실패",
};
export const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
export const mb = (n: number) => Math.round(n / 1e6) + " MB";
export const gb = (n: number | null | undefined) =>
  n == null ? "확인되지 않음" : (n / 2 ** 30).toFixed(1) + " GiB";
export function recommend(p: Device | null, preference: string, models: Model[]) {
  const freeGiB = (p?.available ?? 0) / 2 ** 30;
  const cores = p?.cores ?? 1;
  // Conservative working-set budgets leave room for macOS and the capture buffers.
  const ram: Record<string, number> = {
    tiny: 0,
    base: 1,
    small: 2,
    medium: 5,
    "large-v3-turbo-q5_0": 3,
    "large-v3-turbo": 5,
    "large-v3": 9,
  };
  const order =
    preference === "정확도"
      ? ["large-v3", "large-v3-turbo", "medium", "large-v3-turbo-q5_0", "small", "base", "tiny"]
      : preference === "속도"
        ? ["tiny", "base", "large-v3-turbo-q5_0", "small", "large-v3-turbo", "medium", "large-v3"]
        : ["large-v3-turbo-q5_0", "small", "base", "tiny", "large-v3-turbo", "medium", "large-v3"];
  return (
    order.find(
      (id) =>
        freeGiB >= ram[id] &&
        (ram[id] < 3 || cores >= 6) &&
        models.some(
          (m) => m.id === id && (m.installed || p?.disk == null || p.disk >= m.bytes + 64e6),
        ),
    ) ?? null
  );
}
