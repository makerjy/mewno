"""Exercise the packaged whisper.cpp CLI on a real public Korean speech fixture."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

root = Path(__file__).resolve().parents[1]
cache = root / ".build" / "model-tests"
cache.mkdir(parents=True, exist_ok=True)
catalog = json.loads((root / "src-tauri/models.json").read_text())
bundle = root / "src-tauri/target/release/bundle/macos/Mewno.app/Contents/MacOS"
cli = Path(os.environ.get("MEWNO_TEST_BIN", bundle)) / "whisper-cli"
requested = set(sys.argv[1:]) or {model["id"] for model in catalog}
if difference := requested.difference(model["id"] for model in catalog):
    raise SystemExit(f"Unknown models: {difference}")
for model in catalog:
    if model["id"] not in requested:
        continue
    target = cache / (model["id"] + ".bin")
    if not target.exists():
        part = target.with_suffix(".part")
        subprocess.run(["curl", "-fLsS", "--retry", "3", "--max-filesize", str(model["bytes"]),
                        "-o", str(part), model["url"]], check=True)

    candidate = target if target.is_file() else part
    digest = hashlib.sha256()
    with candidate.open("rb") as source:
        for block in iter(lambda: source.read(1024*1024), b""):
            digest.update(block)
    if candidate.stat().st_size != model["bytes"] or digest.hexdigest() != model["sha256"]:
        raise ValueError(f"Invalid weight file: {candidate}")
    if candidate != target:
        candidate.rename(target)
    prefix = cache / model["id"]
    start = time.monotonic()
    subprocess.run([cli, "-m", target, "-f", root / ".build/greetings.wav", "-l", "ko",
                    "-oj", "-of", prefix], check=True, stdout=subprocess.DEVNULL)
    result = json.loads(prefix.with_suffix(".json").read_bytes())
    assert any("안녕" in line["text"] for line in result["transcription"])
    print(model["id"], len(result["transcription"]), round(time.monotonic()-start, 2), flush=True)
