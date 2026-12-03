import { useEffect, useImperativeHandle, useState, type Ref } from "react";
import { invoke } from "@tauri-apps/api/core";
import { clock } from "./types";

type Transport = { current: number; duration: number; playing: boolean };
export type RecordingTransport = { playFrom: (ms: number) => Promise<void> };
export function RecordingPlayer({
  id,
  ref,
  notify,
  onTime,
  autoPlay = false,
}: {
  id: string;
  ref?: Ref<RecordingTransport>;
  notify: (message: string) => void;
  onTime?: (ms: number) => void;
  autoPlay?: boolean;
}) {
  const [state, setState] = useState<Transport>({ current: 0, duration: 0, playing: false });
  const [muted, setMuted] = useState(false);
  const request = (action: string, seek?: number) =>
    invoke<Transport>("recording_playback", { id, action, seek });
  function sync(value: Transport) {
    setState(value);
    onTime?.(value.current * 1000);
  }
  async function command(action: string, seek?: number) {
    try {
      sync(await request(action, seek));
    } catch (e) {
      notify(String(e));
    }
  }
  useImperativeHandle(ref, () => ({ playFrom: (ms) => command("play", ms / 1000) }));
  useEffect(() => {
    let alive = true;
    request(autoPlay ? "play" : "open")
      .then((v) => {
        if (alive) sync(v);
      })
      .catch((e) => {
        if (alive) notify(String(e));
      });
    return () => {
      alive = false;
      void request("close").catch(() => {});
    };
  }, [id]);
  useEffect(() => {
    if (!state.playing) return;
    let alive = true;
    const timer = setInterval(() => {
      request("status")
        .then((v) => {
          if (alive) sync(v);
        })
        .catch(() => {});
    }, 250);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id, state.playing]);
  return (
    <div className="record-player" role="group" aria-label="원본 오디오 재생">
      <button
        aria-label={state.playing ? "일시정지" : "재생"}
        onClick={() => command(state.playing ? "pause" : "play")}
      >
        {state.playing ? "Ⅱ" : "▶"}
      </button>
      <time>{clock(state.current * 1000)}</time>
      <input
        aria-label="재생 위치"
        type="range"
        min={0}
        max={state.duration}
        step={0.1}
        value={state.current}
        onChange={(e) => command("seek", Number(e.target.value))}
      />
      <time>{clock(state.duration * 1000)}</time>
      <button
        aria-pressed={muted}
        onClick={() => {
          command(muted ? "unmute" : "mute");
          setMuted(!muted);
        }}
      >
        음소거
      </button>
    </div>
  );
}
