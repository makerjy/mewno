// Browser regression for the compiled React app with controlled snapshots at the Tauri boundary.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { mkdir } from "node:fs/promises";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const output = process.env.MEWNO_QA_OUTPUT || ".build/step4-qa/screens";
await mkdir(output, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  const before = process.env.MEWNO_QA_BEFORE;
  let dist = before || "dist";
  await page.route("http://mewno.test/**", async (route) => {
    const filename = new URL(route.request().url()).pathname;
    await route.fulfill({ path: path.join(dist, filename === "/" ? "index.html" : filename) });
  });
  await page.addInitScript(() => {
    const lecture = { title: "강의 녹음", channel: "all", warn: false, saved: false, transcribed: false, errors: false };
    let prefs = JSON.parse(localStorage.getItem("test-prefs") || '{"ready":true,"recordingAuto":false,"theme":"light"}');
    window.approved = [];
    window.captures = [];
    window.jobs = [];
    window.inputs = [1,2,3,4].map(i => ({ id: String(i), windowId: i, tabId: i + 10, name: "같은 제목" }));
    window.calls = [];
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWebview: {label:"main"}, currentWindow: {label:"main"} },
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd === "preferences") return JSON.stringify(prefs);
        if (cmd === "set_preferences") {
          prefs = JSON.parse(args.value); localStorage.setItem("test-prefs", args.value); return;
        }
        if (cmd === "snapshot") return { jobs: window.jobs, captures: window.captures, models: [{ id:"base", installed:true, bytes:148000000 }], transfer:{} };
        if (cmd === "chrome_connection") return { folder: "/Applications/Mewno.app/Contents/Resources/chrome-extension", registered: true, present: true };
        if (cmd === "capture_devices") return { devices:[], backend:"tap", apps: args.mode === "tab" ? window.approved : [{ id:"com.google.Chrome",name:"Google Chrome" }] };
        if (cmd === "notification_clicks" || cmd === "take_imports") return [];
        if (cmd === "capture_wave") return Array.from({ length: 64 }, (_, i) => [0, .02 + Math.abs(Math.sin(i / (Number(args.id) + 1))) * .5]);
        if (cmd === "capture_start") {
          const tab = window.approved.find(t => t.id === args.source);
          if (!tab) throw Error("승인되지 않은 탭");
          window.captures.push({ id: tab.id, source: tab.id, phase:"recording", mode:"tab", model:"base", lang:"auto", elapsed:26,
            seconds: 24, lecture:{...lecture, title: `강의 ${tab.id}`}, input_state:"audible", connected:true,
            chromeSource: {...tab, captureId:tab.id, sessionId:tab.id}, tracks:[{fileBytes:2350000}] });
          return tab.id;
        }
        if (cmd === "capture_control" || cmd === "configure_capture") {
          window.calls.push([cmd,args]);
          const item = window.captures.find(c => c.id === args.id);
          if (cmd === "configure_capture") item.lecture = args.lecture;
          else if (args.action === "pause") item.phase = "paused";
          else if (args.action === "resume") item.phase = "recording";
          else if (args.action === "stop") {
            item.phase = "saved";
            window.jobs.push({ id:item.id, name:item.lecture.title, status:"recorded", recording:true, duration:24000 });
          }
          return;
        }
        return null;
      },
    };
  });
  const open = async () => {
    await page.goto("http://mewno.test/");
    await page.getByRole("button", { name:"녹음", exact:true }).click();
    await page.getByRole("heading", {name:"녹음", exact:true}).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => null));
  };
  if (before) {
    await open();
    await page.screenshot({ path:`${output}/before.png` });
    dist = "dist";
  }
  await open();
  assert.equal(await page.locator(".source-modes button").count(), 2);
  await page.screenshot({ path:`${output}/after-empty.png` });
  await page.getByRole("button", {name:"Chrome 탭 승인 필요"}).click();
  await page.getByRole("region", { name:"Chrome 연결 안내" }).waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  await page.screenshot({ path:`${output}/connection.png` });
  await page.evaluate(() => { window.approved = [...window.inputs]; });
  await page.getByRole("button", {name:"Chrome 탭 4개 연결"}).waitFor();
  await page.getByRole("button", {name:"시스템 소리", exact:true}).click();
  for (let count = 1; count <= 4; count++) {
    if (count > 1) await page.getByRole("button", {name:/녹음 추가/}).click();
    await page.getByRole("button",{name:"Chrome 창과 탭 선택",exact:true}).click();
    const picker = page.getByLabel("승인된 Chrome 탭");
    const search = page.getByRole("searchbox", {name:"승인된 탭 검색"});
    if (count === 1) {
      await search.fill("없는 탭");
      await page.getByText("검색과 일치하는 탭이 없어요.").waitFor();
      await search.fill("11");
      assert.equal(await picker.getByRole("button").count(), 1);
      await page.screenshot({ path:`${output}/source-picker.png` });
      await search.clear();
    }
    if (count > 1) assert(await picker.getByRole("button",{name:/탭 11 · 녹음 중/}).isDisabled());
    await picker.getByRole("button", {name:`같은 제목 탭 ${count + 10}`, exact:true}).click();
    await page.getByRole("button", {name:"녹음 시작", exact:true}).click();
    const grid = page.locator(`.recording-grid[data-count="${count}"]`);
    await grid.waitFor();
    assert.equal((await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns)).split(" ").length, count === 4 ? 2 : count);
    if (count >= 2) await page.screenshot({ path:`${output}/after-${count}.png` });
  }
  const card = (i) => page.locator(".session-card").nth(i - 1);
  await card(1).getByRole("button",{name:"녹음 종료"}).click();
  await card(1).getByRole("button",{name:"기록 열기"}).waitFor();
  await card(2).getByRole("button",{name:"일시정지"}).click();
  await card(2).getByRole("button",{name:"재개"}).waitFor();
  await card(2).getByRole("button",{name:"재개"}).click();
  await card(3).getByRole("textbox",{name:"녹음 이름"}).fill("수정한 강의 제목");
  await page.waitForFunction(() => window.calls.some(([cmd,args]) => cmd === "configure_capture" && args.id === "3"));
  await card(4).locator(".session-source").focus();
  assert.equal(await card(4).locator(".source-tooltip").evaluate(el => getComputedStyle(el).visibility), "visible");
  await page.evaluate(() => {
    window.captures[2].phase = "saved"; window.captures[2].message = "받은 구간을 저장했어요.";
    window.jobs.push({id:"3",status:"recorded",reason:"부분 저장",name:"수정한 강의 제목"});
    window.captures[0].phase = "error"; window.captures[0].message = "시험 입력 오류";
  });
  await card(3).locator(".monitor-state").getByText("부분 저장",{exact:true}).waitFor();
  await card(1).getByText("시험 입력 오류",{exact:true}).waitFor();
  await page.setViewportSize({ width: 680, height: 840 });
  assert.equal((await page.locator(".recording-grid").evaluate(el => getComputedStyle(el).gridTemplateColumns)).split(" ").length, 1);
  assert(await card(4).getByRole("button",{name:"녹음 종료"}).isVisible());
  assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  await page.screenshot({ path:`${output}/after-narrow.png`, fullPage:true });
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.getByRole("button", {name:"설정", exact:true}).click();
  assert.equal(await page.locator(".palette-cat").count(), 6);
  assert.equal(new Set(await page.locator(".palette-art").evaluateAll(els =>
    els.map(el => getComputedStyle(el).getPropertyValue("--cat-fur")))).size, 6);
  assert.equal(await page.locator(".palette-art").evaluateAll(els =>
    els.some(el => getComputedStyle(el).filter !== "none")), false);
  await page.getByRole("radio",{name:/Lavender Gray/}).check();
  await page.locator(".appearance-choice").filter({hasText:"어둡게"}).click();
  await page.screenshot({ path:`${output}/appearance.png` });
  await page.getByRole("button",{name:"녹음",exact:true}).click();
  assert(await card(4).getByRole("button",{name:"녹음 종료"}).isVisible());
  await page.screenshot({ path:`${output}/after-dark.png` });
  await open();
  assert.equal(await page.locator(".app").evaluate(el => el.classList.contains("dark") && el.style.getPropertyValue("--green")), "#CFC3F2");
  await page.getByRole("button", {name:"새 전사", exact:true}).click();
  await page.screenshot({ path:`${output}/new-transcription.png` });
  await page.getByRole("button", {name:"모델 관리", exact:true}).click();
  await page.screenshot({ path:`${output}/models.png` });
  await page.getByRole("button", {name:"내 기록", exact:true}).click();
  await page.getByLabel("기록 필터").selectOption("recording");
  await page.screenshot({ path:`${output}/history.png` });
  assert.deepEqual(failures, []);
  console.log("Compiled React UI with simulated Tauri state: Chrome picker, 1–4 cards, session controls, partial and error, compact layout, keyboard, theme persistence.");
} finally {
  await browser.close();
}
