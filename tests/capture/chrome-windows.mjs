// Run on a Mac with Chrome for Testing, the unpacked extension, and its registered native host.
// CHROME_BIN, MEWNO_RECORDER and PLAYWRIGHT_CORE point to local test dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const helper = path.resolve(process.env.MEWNO_RECORDER);
const extension = path.resolve("chrome-extension");
const out = await fs.mkdtemp(path.resolve(".build/step2-ab-"));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mewno-window-test-"));
const key = randomUUID().slice(0, 8);
const title = (hz) => `Mewno QA ${key} ${hz}`;
const four = process.env.MEWNO_TEST_FOUR === "1";
const frequencies = four ? [375, 750, 1125, 1500] : [375, 750];
const server = http.createServer((req, res) => {
  const hz = frequencies["abcd".indexOf(req.url.slice(1))] || frequencies[0];
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<title>${title(hz)}</title><h1>Mewno 녹음 시험 · ${hz} Hz</h1><p>이 시험 창의 강의 탭에서 Mewno 확장 아이콘을 누르세요.</p><button>Play</button><script>
  document.querySelector("button").onclick = async () => {
    const ctx = new AudioContext(), source = ctx.createOscillator(), gain = ctx.createGain();
    source.frequency.value = ${hz}; gain.gain.value = .015;
    source.connect(gain).connect(ctx.destination); source.start(); await ctx.resume();
  };</script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let context;
const processes = [];
const list = () => JSON.parse(execFileSync(helper, ["list", "tab"])).apps;
async function until(check, message, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(150);
  }
  throw Error(message);
}
async function record(src, label, mode = "tab") {
  const dir = path.join(out, randomUUID());
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "session.json"), JSON.stringify({
    title: label, channel: "all", warn: false, saved: false, errors: false, transcribed: false,
  }));
  const child = spawn(helper, [mode, "", dir, "final", src.id], { stdio: ["pipe", "pipe", "inherit"] });
  processes.push(child);
  let events = "";
  child.stdout.on("data", (b) => { events += b; });
  const exit = new Promise((r) => child.once("exit", (code) => r(code)));
  await until(() => events.includes('"receiving"'), "Missing audio from " + label);
  return { dir, child, exit, latest() {
    return events.slice(0, events.lastIndexOf("\n")).split("\n").filter(Boolean).map(line => JSON.parse(line)).findLast(event => event.state);
  }, async finish() {
    assert.equal(await Promise.race([exit, sleep(15000, -100, {ref:false})]), 0);
    await fs.writeFile(path.join(dir, "events.jsonl"), events);
    assert.equal(events.split("\n").filter((line) => line && JSON.parse(line).file).length, 1);
    await fs.copyFile(path.join(dir, "mix.wav"), path.join(out, label + ".wav"));
  }};
}
try {
  const hosts = path.join(profile, "NativeMessagingHosts");
  await fs.mkdir(hosts, {recursive:true});
  const config = JSON.parse(await fs.readFile(path.join(extension, "host.json"), "utf8"));
  config.path = helper;
  await fs.writeFile(path.join(hosts, "app.mewno.tab.json"), JSON.stringify(config), {mode:0o600});
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_BIN, headless: false,
    ignoreDefaultArgs: ["--disable-extensions", "--mute-audio"],
    args: ["--load-extension=" + extension, "--disable-extensions-except=" + extension,
      ...(process.env.MEWNO_TEST_ACTION === "cdp" ? ["--enable-unsafe-extension-debugging"] : [])],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const httpRoot = "http://127.0.0.1:" + server.address().port;
  const windows = [], pages = [], inputs = [], tabs = [];
  for (const [i, hz] of frequencies.entries()) {
    const route = "abcd"[i];
    const url = httpRoot + "/" + route;
    const window = await worker.evaluate((url) => chrome.windows.create({url, focused:true}), url);
    const page = await until(() => context.pages().find(p => p.url() === url), "missing QA page");
    const tabId = window.tabs[0].id;
    windows.push(window.id); pages.push(page);
    tabs.push(tabId);
    await page.getByRole("button").click();
    if (process.env.MEWNO_TEST_ACTION === "cdp") {
      const cdp = await context.browser().newBrowserCDPSession();
      const {targetInfos} = await cdp.send("Target.getTargets", {filter:[{type:"tab"}]});
      const targetInfo = targetInfos.find(t => t.type === "tab" && t.url === url);
      assert.ok(targetInfo, "QA tab target");
      await cdp.send("Extensions.triggerAction", { id: new URL(worker.url()).host, targetId: targetInfo.targetId });
      await cdp.detach();
    }
  }
  let lastState = "";
  const diagnose = async () => {
    const labels = await worker.evaluate(async ids => Promise.all(ids.map(async tabId => ({
      tabId, title: await chrome.action.getTitle({ tabId }), badge: await chrome.action.getBadgeText({tabId})
    }))), tabs);
    if (JSON.stringify(labels) !== lastState) {
      lastState = JSON.stringify(labels);
      console.log("Chrome extension status", lastState);
      for (const [i, label] of labels.entries()) {
        await pages[i].evaluate(text => document.querySelector("p").textContent = text,
          label.badge === "ON" ? "Mewno에 연결됨" : label.title + " · Mewno 확장 아이콘을 누르세요");
      }
    }
  };
  console.log("Waiting for the extension action in both QA windows", key, windows);
  for (const [i, hz] of frequencies.entries()) {
    const input = await until(async () => { await diagnose(); return list().find(s => s.name === title(hz) && s.tabId === tabs[i]); },
      "The selected QA tab was not connected", process.env.MEWNO_TEST_ACTION === "cdp" ? 12000 : 600000);
    assert.equal(input.windowId, windows[i]); inputs.push(input);
  }
  assert.notEqual(windows[0], windows[1]); assert.notEqual(inputs[0].id, inputs[1].id);
  console.log("separate sources", JSON.stringify(inputs), out);
  if (four) {
    assert.equal(new Set(inputs.map(s => s.windowId)).size, 4);
    assert.equal(new Set(inputs.map(s => s.tabId)).size, 4);
    const run = promisify(execFile)(process.env.MEWNO_RUST_TEST, ["--ignored", "--exact", "tests::four_chrome_sessions", "--nocapture"], {
      timeout: 60000, env: {...process.env, MEWNO_QA_OUTPUT: out, MEWNO_QA_SOURCES: JSON.stringify(inputs.map(s => s.id))}
    });
    const supervise = async () => {
      const exists = file => fs.access(path.join(out, file)).then(() => true, () => false);
      await until(() => exists("ready"), "four sessions did not start");
      await sleep(2000);
      const ps = execFileSync("ps", ["-axo", "pid=,%cpu=,rss=,command="], {encoding:"utf8"});
      const helpers = ps.split("\n").filter(row => row.includes(helper + " tab ") && row.includes(out));
      assert.equal(helpers.length, 4);
      await fs.writeFile(path.join(out,"helper-load.txt"), helpers.join("\n"));
      await until(() => exists("close-C"), "session state checks failed", 30000);
      await pages[2].close();
    };
    const [result] = await Promise.all([run, supervise()]);
    console.log(result.stdout);
    const measure = execFileSync("python3", ["tests/capture/check-tones.py",out,"--four"], {encoding:"utf8"});
    await fs.writeFile(path.join(out,"spectra.json"), measure);
    console.log(out, measure);
  } else {
    const a = await record(inputs[0], "A"), b = await record(inputs[1], "B");
    const monitor = process.env.MEWNO_TEST_MONITOR ? await record({id:"com.google.chrome.for.testing"}, "Monitor", "system") : null;
    await sleep(2300);
    a.child.stdin.write("pause\n");
    await until(() => a.latest()?.state === "paused", "A did not pause");
    const paused = a.latest().seconds, continuing = b.latest().seconds;
    await until(() => b.latest().seconds > continuing + 1, "B did not advance with A paused");
    assert.equal(a.latest().seconds, paused);
    a.child.stdin.write("resume\n");
    await until(() => a.latest()?.state === "recording" && a.latest().seconds > paused, "A did not resume");
    console.log("A pause/resume preserved B's recording");
    const monitors = await worker.evaluate(() => chrome.tabCapture.getCapturedTabs());
    for (const input of inputs) assert.ok(monitors.some(t => t.tabId === input.tabId && t.status === "active"));
    const other = await worker.evaluate((windowId) => chrome.tabs.create({windowId,active:true,url:"about:blank"}), windows[0]);
    await pages[1].bringToFront();
    await worker.evaluate(ids => Promise.all(ids.map(id => chrome.windows.update(id,{state:"minimized"}))), windows);
    await sleep(1300);
    await worker.evaluate(ids => Promise.all(ids.map(id => chrome.windows.update(id,{state:"normal"}))), windows);
    await pages[0].reload(); await pages[0].getByRole("button").click();
    await sleep(1800);
    await worker.evaluate(({id,windowId}) => chrome.tabs.move(id,{windowId,index:-1}), {id:inputs[0].tabId,windowId:windows[1]});
    await until(async () => JSON.parse(await fs.readFile(path.join(a.dir,"source.json"),"utf8")).windowId === windows[1], "move not delivered to session");
    const afterMove = list().find(s => s.id === inputs[0].id);
    assert.equal(afterMove.tabId,inputs[0].tabId);
    await sleep(1500);
    if (process.env.MEWNO_TEST_DROP_HOST) {
      const info = JSON.parse(await fs.readFile(path.join(os.homedir(), "Library/Application Support/app.mewno.desktop/tab-inputs", inputs[0].id, "info.json"), "utf8"));
      assert.equal(info.title, title(375)); assert.equal(info.tabId, inputs[0].tabId);
      const cmd = execFileSync("ps", ["-p", String(info.pid), "-o", "command="], {encoding:"utf8"});
      assert.ok(cmd.includes(helper) && cmd.includes("chrome-extension://"));
      // Terminate only this fixture's verified host. The other stream must continue.
      process.kill(info.pid, "SIGTERM");
    } else {
      await pages[0].close();
    }
    await a.finish();
    assert.equal(b.child.exitCode, null);
    await sleep(2300);
    b.child.stdin.end("stop\n"); await b.finish();
    if (monitor) { monitor.child.stdin.end("stop\n"); await monitor.finish(); }
    await worker.evaluate((id) => chrome.tabs.remove(id), other.id);
    const meta = { initial:inputs, afterMove, sessions:[path.basename(a.dir),path.basename(b.dir)], chrome: process.env.CHROME_BIN };
    await fs.writeFile(path.join(out,"sources.json"),JSON.stringify(meta,null,2));
    const measure = execFileSync("python3", ["tests/capture/check-tones.py",out], {encoding:"utf8"});
    await fs.writeFile(path.join(out,"spectra.json"), measure);
    console.log(out, process.env.MEWNO_TEST_DROP_HOST ? "native host disconnected" : "tab closed", "other capture continued", measure);
  }
} finally {
  for(const p of processes) if(p.exitCode === null) p.stdin.end();
  await context?.close(); server.close();
  await fs.rm(profile,{recursive:true,force:true});
}
