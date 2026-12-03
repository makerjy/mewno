"""Verify a real 375 Hz Core Audio fixture, including quiet holes inside the WAV."""
import argparse
import json
import math
import wave
from array import array
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("folder", type=Path)
parser.add_argument("--minimum-seconds", type=float, default=5400)
args = parser.parse_args()
session = json.loads((args.folder / "session.json").read_text())
assert session["reason"] == "타이머 종료", session["reason"]
durations = []

for name, rate in [("시스템 소리.wav", 48000), ("mix.wav", 16000)]:
    path = args.folder / name
    with wave.open(str(path), "rb") as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (rate, 1, 2)
        frames = wav.getnframes()
        assert frames >= rate * args.minimum_seconds and path.stat().st_size == 44 + 2 * frames
        durations.append(frames / rate)
        assert abs(durations[-1] - session["duration"]) < 1, (durations[-1], session["duration"])
        # Measure the actual tone in each 100 ms block; analyze only whole cycles.
        sample_count = rate * 12 // 125  # 96 ms, 36 cycles
        cosine = [math.cos(2 * math.pi * 375 * i / rate) for i in range(sample_count)]
        sine = [math.sin(2 * math.pi * 375 * i / rate) for i in range(sample_count)]
        weak = []
        windows = 0
        quiet_run = bytes(2 * rate // 100)  # 10 ms of all-zero 16-bit PCM
        previous_tail = b""
        zero_run_at = None
        read_bytes = 0
        while data := wav.readframes(rate // 10):
            probe = previous_tail + data
            if zero_run_at is None:
                pos = probe.find(quiet_run)
                if pos >= 0:
                    zero_run_at = (read_bytes - len(previous_tail) + pos) / (2 * rate)
            previous_tail = probe[-(len(quiet_run) - 1):]
            read_bytes += len(data)
            samples = array("h", data)
            if len(samples) < sample_count:
                break
            amp = 2 * math.hypot(sum(a * b for a, b in zip(samples, cosine)),
                                 sum(a * b for a, b in zip(samples, sine))) / sample_count
            if amp < 5:  # 375 Hz fixture has nominal PCM amplitude 19.7
                weak.append(windows)
            windows += 1
        interior = [i for i in weak if 0 < i < windows - 1]
        print(json.dumps(dict(file=name, seconds=frames/rate, windows=windows,
                              weak_windows=len(weak), first_interior=interior[:10],
                              first_zero_run_seconds=zero_run_at)), flush=True)
        assert zero_run_at is None, "10 ms of zero PCM in continuous-tone fixture"
        assert not interior, "fixture tone missing inside recording"

assert abs(durations[0] - durations[1]) <= 1 / 16000, durations
