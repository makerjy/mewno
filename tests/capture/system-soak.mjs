// Local QA only. Set CHROME_BIN (Chrome for Testing), MEWNO_RECORDER, and
// optionally PLAYWRIGHT_CORE. Run from the Mewno root on an authorized Mac.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const sleepTrial = process.argv[2] === "--sleep";
const duration = sleepTrial ? 900 : Number(process.argv[2] || 5415);
assert(Number.isFinite(duration) && duration >= 5);
assert(process.env.MEWNO_RECORDER && process.env.CHROME_BIN);
const folder = await fs.mkdtemp(path.resolve(".build/step1-soak-"));
console.log(folder);
await fs.writeFile(path.join(folder, "session.json"), JSON.stringify({
  title: "Mewno QA", duration, channel: "all", warn: false, saved: false, errors: false, transcribed: false,
}));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, headless: false, ignoreDefaultArgs: ["--mute-audio"],
});
const log = await fs.open(path.join(folder, "capture-health.jsonl"), "wx");
let helper, timeout, firstSignal, resumeTimer;
try {
  const page = await browser.newPage();
  await page.setContent('<button>375 Hz 시험음 재생</button>');
  await page.evaluate(() => document.querySelector("button").onclick = async () => {
    const context = new AudioContext(), tone = context.createOscillator(), gain = context.createGain();
    tone.frequency.value = 375;
    gain.gain.value = 0.0006;
    tone.connect(gain).connect(context.destination);
    tone.start();
    await context.resume();
  });
  await page.getByRole("button").click();
  helper = spawn(process.env.MEWNO_RECORDER, ["system", "", folder, "final", "com.google.chrome.for.testing"]);
  helper.stderr.pipe(process.stderr);
  const ended = once(helper, "close");
  firstSignal = setTimeout(() => helper.stdin.end("stop\n"), 15000);
  timeout = setTimeout(() => helper.kill(), (duration + 180) * 1000);
  let fileEvents = 0, received = false, woke, priorFrames = 0, resumed = false;
  for await (const line of readline.createInterface({input: helper.stdout})) {
    const event = JSON.parse(line);
    if (event.health || event.notice || event.error || event.file || event.access || event.sleepSeconds) {
      await log.appendFile(line + "\n");
    }
    if (event.access === "receiving") {
      if (!received) console.log("Receiving 375 Hz test audio");
      received = true;
      clearTimeout(firstSignal);
    }
    if (sleepTrial && event.sleepSeconds > 2 && !resumeTimer) {
      console.log("Detected sleep interval (seconds)", event.sleepSeconds);
      woke = true;
      resumeTimer = setTimeout(() => helper.stdin.end("stop\n"), 18000);
    }
    if (event.health?.length) {
      const track = event.health[0];
      if (woke && track.framesWritten > priorFrames && track.rms > 0.0001 &&
          event.uptime - track.lastCallbackUptime < 0.5) resumed = true;
      priorFrames = track.framesWritten;
    }
    if (event.file === "mix.wav") fileEvents++;
  }
  const [code] = await ended;
  assert.equal(code, 0);
  assert(received);
  assert.equal(fileEvents, 1);
  if (sleepTrial) {
    const {reason} = JSON.parse(await fs.readFile(path.join(folder, "session.json"), "utf8"));
    assert.match(reason, /부분 저장.*잠자기/);
    assert(resumed, "no fresh audible frames after wake");
    console.log("Fresh audible input after wake; verified partial stop reason", reason);
  } else execFileSync("python3", ["tests/capture/check-long-tone.py", folder,
    "--minimum-seconds", String(duration - 1)], {stdio:"inherit"});
} finally {
  clearTimeout(firstSignal);
  clearTimeout(timeout);
  clearTimeout(resumeTimer);
  if (helper && helper.exitCode === null && helper.signalCode === null) helper.kill();
  await log.close();
  await browser.close();
}
