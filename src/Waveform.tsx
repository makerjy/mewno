import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
type Pair = [number, number];
export function Waveform({ mode, phase, id }: { mode: string; phase?: string; id?: string }) {
  const [samples, setSamples] = useState<Pair[]>([]);
  useEffect(() => {
    if (phase !== "recording" && phase !== "paused") {
      setSamples([]);
      return;
    }
    let mounted = true,
      timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const values = await invoke<Pair[]>("capture_wave", { id });
        if (mounted) setSamples(values);
      } catch {
        /* A closing window has no capture service. */
      }
      if (mounted && phase === "recording") timer = setTimeout(read, 65);
    };
    void read();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [phase, id]);
  return (
    <div className="wave-window">
      {(["mic", "system"] as const)
        .filter((v) => mode === "both" || v === mode || (mode === "tab" && v === "system"))
        .map((channel) => {
          const index = channel === "mic" ? 0 : 1,
            label = channel === "mic" ? "마이크" : "시스템 소리";
          const level = samples.at(-1)?.[index] ?? 0;
          const db = level > 0 ? Math.max(-60, 20 * Math.log10(level)) : -60;
          return (
            <div className={"wave-lane " + channel} key={channel}>
              <div className="wave-caption">
                <span>
                  <Icon name={channel === "mic" ? "mic" : "volume"} size={14} />
                  {label}
                </span>
                <span>
                  {phase === "recording" || phase === "paused"
                    ? (db <= -60 ? "−∞" : Math.round(db)) + " dBFS"
                    : "입력 대기"}
                </span>
              </div>
              <div
                className="wave-bars"
                role="meter"
                aria-label={label + " 입력 레벨"}
                aria-valuemin={-60}
                aria-valuemax={0}
                aria-valuenow={Math.round(db)}
              >
                {Array.from({ length: 64 }, (_, i) => {
                  const amplitude = samples[i - 64 + samples.length]?.[index] ?? 0;
                  return (
                    <i key={i} style={{ height: Math.max(3, Math.sqrt(amplitude) * 100) + "%" }} />
                  );
                })}
              </div>
            </div>
          );
        })}
    </div>
  );
}
