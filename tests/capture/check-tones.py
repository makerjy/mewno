"""Measure each non-overlapping 256 ms window of the two Chrome capture fixtures."""
import argparse
import json
import math
import wave
from array import array
from pathlib import Path

def analyze(path, own, other):
    with wave.open(str(path)) as wav:
        rate = wav.getframerate()
        assert (rate, wav.getnchannels(), wav.getsampwidth()) == (16000, 1, 2)
        size = 4096
        weights = [0.5 - 0.5 * math.cos(2 * math.pi * i / size) for i in range(size)]
        scale = 2 / sum(weights)
        kernels = [
            [(math.cos(i * 2 * math.pi * hz / rate) * w, math.sin(i * 2 * math.pi * hz / rate) * w)
             for i, w in enumerate(weights)] for hz in (own, other)
        ]
        wanted, crossed = [], []
        while data := wav.readframes(size):
            samples = array("h", data)
            if len(samples) < size:
                break
            for values, kernel in zip((wanted, crossed), kernels):
                real = sum(sample * k[0] for sample, k in zip(samples, kernel))
                imag = sum(sample * k[1] for sample, k in zip(samples, kernel))
                values.append(scale * math.hypot(real, imag))
        assert len(wanted) >= 12 and sum(x > 30 for x in wanted) / len(wanted) > .6, wanted
        assert max(wanted[-4:]) > 30 and max(wanted[:4]) > 30, wanted
        assert max(crossed) < max(wanted) * .01, (max(wanted), max(crossed))
        return dict(seconds=wav.getnframes()/rate, windows=len(wanted), audible_windows=sum(x > 30 for x in wanted),
                    own_peak=round(max(wanted),3), opposite_peak=round(max(crossed),3),
                    opposite_dB=round(20*math.log10(max(max(crossed),1e-12)/max(wanted)),2))

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--four", action="store_true")
    args = parser.parse_args()
    folder = args.folder
    if args.four:
        tones = dict(zip("ABCD", (375, 750, 1125, 1500)))
        result = {name: {other: analyze(folder / (name + ".wav"), hz, opposite)
                         for other, opposite in tones.items() if name != other}
                  for name, hz in tones.items()}
        print(json.dumps(result, indent=2))
        raise SystemExit(0)
    result = {name: analyze(folder / (name + ".wav"), own, other)
              for name, own, other in [("A",375,750), ("B",750,375)]}
    assert result["B"]["seconds"] > result["A"]["seconds"] + 1
    print(json.dumps(result, indent=2))
