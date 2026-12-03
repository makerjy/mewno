import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
import type { ChromeTabSource } from "./types";

type Host = { folder: string; registered: boolean; present: boolean };
export function useChromeConnection(enabled: boolean) {
  const [tabs, setTabs] = useState<ChromeTabSource[]>([]);
  const [host, setHost] = useState<Host>();
  const [error, setError] = useState("");
  const revision = useRef(0);
  const check = useCallback(async () => {
    const request = ++revision.current;
    try {
      const [{ apps }, status] = await Promise.all([
        invoke<{ apps: ChromeTabSource[] }>("capture_devices", { mode: "tab" }),
        invoke<Host>("chrome_connection"),
      ]);
      if (request !== revision.current) return;
      setHost(status);
      setTabs(apps.filter((tab) => Number.isInteger(tab.windowId) && Number.isInteger(tab.tabId)));
      setError("");
    } catch (e) {
      if (request !== revision.current) return;
      setTabs([]);
      setError(String(e));
    }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void check();
    const interval = setInterval(check, 1500);
    window.addEventListener("focus", check);
    return () => {
      revision.current++;
      clearInterval(interval);
      window.removeEventListener("focus", check);
    };
  }, [check, enabled]);
  return { tabs, host, error, check };
}
export type ChromeConnectionState = ReturnType<typeof useChromeConnection>;

export function ChromeConnection({
  connection,
  notify,
}: {
  connection: ChromeConnectionState;
  notify: (message: string) => void;
}) {
  const { host, tabs, error, check } = connection;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const connected = tabs.length > 0;
  const state = error
    ? "Chrome 연결 오류"
    : connected
      ? `Chrome 탭 ${tabs.length}개 연결`
      : !host
        ? "Chrome 확인 중"
        : !host.present
          ? "Chrome 설치 필요"
          : !host.registered
            ? "Chrome 연결 설정 필요"
            : "Chrome 탭 승인 필요";
  useEffect(() => {
    if (connected) setOpen(false);
  }, [connected]);
  async function setup(openPage: boolean) {
    setPending(true);
    try {
      await invoke("setup_chrome", { openPage });
      await check();
    } catch (e) {
      notify(String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="chrome-connection">
      <button
        type="button"
        className="connection-toggle"
        ref={trigger}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span data-connected={connected} />
        {state}
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <section
          className="connection-panel"
          aria-label="Chrome 연결 안내"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              trigger.current?.focus();
            }
          }}
        >
          <header>
            <strong>Chrome 연결</strong>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
              aria-label="연결 안내 닫기"
            >
              ×
            </button>
          </header>
          {error && <p role="alert">{error}</p>}
          <ol>
            <li>
              <strong>확장 설치 확인</strong>
              <p>
                Chrome에서 개발자 모드를 켜고 ‘압축해제된 확장 프로그램을 로드합니다’에서 Mewno
                폴더를 선택하세요.
              </p>
              <button
                type="button"
                className="secondary"
                disabled={pending || host?.present === false}
                onClick={() => void setup(true)}
              >
                Chrome 확장 설정 열기
              </button>
              {host && (
                <div className="connection-actions">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      invoke("open_chrome_extension_folder").catch((e) => notify(String(e)))
                    }
                  >
                    확장 폴더 열기
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      navigator.clipboard
                        .writeText(host.folder)
                        .then(() => notify("확장 폴더 경로를 복사했어요."))
                        .catch((e) => notify(String(e)))
                    }
                  >
                    경로 복사
                  </button>
                </div>
              )}
            </li>
            <li aria-current={!connected && host?.present && !host.registered ? "step" : undefined}>
              <strong>
                {connected
                  ? "Mewno 연결 확인됨"
                  : host?.registered
                    ? "연결 도우미 등록됨"
                    : "Mewno 연결 설정"}
              </strong>
              <p>
                {connected
                  ? "Chrome에서 이 Mac의 Mewno로 연결됐어요."
                  : host?.registered
                    ? "실제 연결은 탭을 승인하면 확인할 수 있어요."
                    : "Chrome이 이 Mac의 Mewno를 찾을 수 있도록 연결 도우미를 등록해 주세요."}
              </p>
              {host?.present && !host.registered && (
                <button
                  type="button"
                  className="secondary"
                  disabled={pending}
                  onClick={() => void setup(false)}
                >
                  연결 도우미 등록
                </button>
              )}
            </li>
            <li aria-current={!connected && host?.registered ? "step" : undefined}>
              <strong>녹음할 탭 승인</strong>
              <p>
                녹음할 탭에서 확장 메뉴의 Mewno를 한 번 누르세요. Chrome을 다시 열면 그 탭에서 다시
                승인해 주세요. 아이콘에 !가 뜨면 커서를 올려 이유를 확인할 수 있어요.
              </p>
            </li>
            <li aria-current={connected ? "step" : undefined}>
              <strong>탭 선택 후 입력 확인</strong>
              <p>
                시스템 소리의 ‘Chrome · 창과 탭 선택’에서 탭을 선택하고, 녹음을 시작해 카드에 소리가
                감지되는지 확인하세요.
              </p>
            </li>
          </ol>
          <button type="button" className="secondary" onClick={() => void check()}>
            연결 다시 확인
          </button>
        </section>
      )}
    </div>
  );
}
