import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CaptureStatus, Lecture } from "./types";

export const blankLecture: Lecture = {
  title: "",
  channel: "all",
  warn: false,
  saved: false,
  transcribed: false,
  errors: false,
};

export function LectureControls({
  value,
  change,
  capture,
  notify,
  open,
  setOpen,
  showName = true,
}: {
  value: Lecture;
  change: (v: Lecture) => void;
  capture?: CaptureStatus;
  notify: (msg: string) => void;
  open: boolean;
  setOpen: (v: boolean) => void;
  showName?: boolean;
}) {
  const [permission, setPermission] = useState("");
  useEffect(() => {
    if (!open) return;
    let mounted = true;
    const refresh = () => {
      invoke<number>("notification_permission", { request: false })
        .then((s) => {
          if (mounted)
            setPermission(
              s === 1 ? "시스템 설정에서 Mewno 알림을 켜 주세요." : s === 2 ? "알림 허용됨" : "",
            );
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      mounted = false;
      window.removeEventListener("focus", refresh);
    };
  }, [open]);
  const patch = (v: Partial<Lecture>) => change({ ...value, ...v });
  const kind = value.duration != null ? "duration" : value.deadline != null ? "deadline" : "manual";
  const when = value.deadline ? new Date(value.deadline * 1000) : null;
  const time = when
    ? new Date(when.getTime() - when.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : "";
  const summary =
    kind === "manual"
      ? "직접 종료"
      : when
        ? when.toLocaleTimeString("ko", { hour: "2-digit", minute: "2-digit" }) + " 종료"
        : value.duration! / 60 + "분 뒤 종료";
  async function authorize() {
    const status = await invoke<number>("notification_permission", { request: true });
    setPermission(
      ["허용 대기", "알림이 꺼져 있어요. 시스템 설정에서 Mewno 알림을 켜 주세요.", "알림 허용됨"][
        status
      ] ?? "알림 설정을 확인해 주세요.",
    );
  }
  return (
    <div className="lecture-controls">
      {showName && open && (
        <label className="rec-device">
          녹음 이름
          <input
            value={value.title}
            maxLength={160}
            placeholder="날짜와 시간으로 자동 지정"
            onChange={(e) => patch({ title: e.target.value })}
          />
        </label>
      )}
      <button
        type="button"
        className="record-disclosure"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {showName ? "이름 · " : ""}
        {summary} · 종료 설정
      </button>
      {open && (
        <div className="lecture-panel">
          <label>
            종료 조건
            <select
              value={kind}
              onChange={(e) =>
                patch({
                  duration: e.target.value === "duration" ? 3000 : undefined,
                  deadline:
                    e.target.value === "deadline"
                      ? Math.floor(Date.now() / 1000) + 3000
                      : undefined,
                })
              }
            >
              <option value="manual">직접 종료</option>
              <option value="duration">시작부터 경과한 시간</option>
              <option value="deadline">지정 시각</option>
            </select>
          </label>
          {kind === "duration" && (
            <label>
              시작 후 몇 분 (일시정지 포함)
              <input
                type="number"
                min="1"
                value={value.duration! / 60}
                onChange={(e) => patch({ duration: Number(e.target.value) * 60 })}
              />
            </label>
          )}
          {kind === "deadline" && (
            <label>
              종료 날짜와 시각
              <input
                type="datetime-local"
                value={time}
                onChange={(e) => {
                  if (e.target.value)
                    patch({ deadline: new Date(e.target.value).getTime() / 1000 });
                }}
              />
            </label>
          )}
          <label>
            <input
              type="checkbox"
              checked={!!value.silence}
              onChange={(e) => patch({ silence: e.target.checked ? 600 : undefined })}
            />
            장시간 무음 시 종료
          </label>
          {value.silence != null && (
            <>
              <label>
                무음 지속 시간 (분)
                <input
                  type="number"
                  min="1"
                  value={value.silence / 60}
                  onChange={(e) => patch({ silence: Number(e.target.value) * 60 })}
                />
              </label>
            </>
          )}
          <div className="record-toggles">
            {(
              [
                ["warn", "종료 5분 전"],
                ["saved", "녹음 저장 완료"],
                ["transcribed", "전사 완료"],
                ["errors", "오류"],
              ] as const
            ).map(([k, label]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={value[k]}
                  onChange={(e) => {
                    patch({ [k]: e.target.checked });
                    if (e.target.checked) authorize().catch((e) => notify(String(e)));
                  }}
                />
                {label} 알림
              </label>
            ))}
          </div>
          {permission && <small>{permission}</small>}
        </div>
      )}
      {capture?.remaining != null && (
        <small>종료까지 {Math.max(0, Math.ceil(capture.remaining / 60))}분</small>
      )}
    </div>
  );
}
