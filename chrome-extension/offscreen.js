const sessions = new Map();
async function start({ tab, windowId, title, streamId }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  });
  const context = new AudioContext({ sampleRate: 48000 });
  let disconnectError;
  let confirmHost;
  const hostReady = new Promise((resolve) => { confirmHost = resolve; });
  let port,
    pending = 0,
    closed = false;
  let encoder, drainTimer, tailSupported = false, flushed = false;
  function finish() {
    if (closed || drainTimer) return;
    if (!encoder || !tailSupported) { stop(); return; }
    drainTimer = setTimeout(() => stop("탭 연결이 끝나 마지막 오디오 전송을 확인하지 못했어요."), 1500);
    encoder.port.postMessage("finish");
  }
  function stop(error) {
    if (closed) return;
    clearTimeout(drainTimer);
    disconnectError = error;
    closed = true;
    confirmHost(false);
    sessions.delete(tab);
    stream.getTracks().forEach((t) => t.stop());
    port?.disconnect();
    context.close().catch(() => {});
    chrome.runtime
      .sendMessage({
        op: "badge",
        tab,
        text: error ? "!" : "",
        title: error || "이 탭을 Mewno에 연결",
      })
      .catch(() => {});
  }
  sessions.set(tab, finish);
  try {
    port = chrome.runtime.connect({ name: "tab-pcm" });
    port.onDisconnect.addListener(() => stop(chrome.runtime.lastError?.message));
    port.onMessage.addListener((m) => {
      if (m.protocol === 2) {
        tailSupported = true;
        confirmHost(true);
      }
      else if (m.finish) finish();
      else if (m.stop) stop(m.error);
      else if (m.ack) {
        pending = Math.max(0, pending - 1);
        confirmHost(true);
        if (flushed && pending === 0) stop();
      }
    });
    port.postMessage({ tabId: tab, windowId, title: (title || "Chrome 탭").slice(0, 160) });
    const source = context.createMediaStreamSource(stream);
    source.connect(context.destination);
    await context.audioWorklet.addModule("pcm.js");
    encoder = new AudioWorkletNode(context, "mono-pcm", { numberOfOutputs: 0 });
    source.connect(encoder);
    await context.resume();
    encoder.port.onmessage = ({ data }) => {
      if (closed) return;
      if (data === "finished") {
        flushed = true;
        if (pending === 0) stop();
        return;
      }
      if (pending >= 32) {
        stop("Mewno 연결이 지연됐습니다. 탭을 다시 연결해 주세요.");
        return;
      }
      pending++;
      port.postMessage({ pcm: btoa(String.fromCharCode(...new Uint8Array(data))) });
    };
    stream.getAudioTracks()[0].onended = finish;
    if (!(await hostReady) || closed) throw Error(disconnectError || "탭 연결이 종료됐어요.");
    await chrome.runtime.sendMessage({
      op: "badge",
      tab,
      text: "ON",
      title: "Mewno에 연결됨 · 클릭하여 해제",
    });
  } catch (e) {
    stop(String(e));
    throw disconnectError ? Error(disconnectError) : e;
  }
}
chrome.runtime.onMessage.addListener((m, _, reply) => {
  if (m.op === "toggleOff") {
    const stop = sessions.get(m.tab);
    if (stop) stop();
    reply(!!stop);
    return;
  }
  if (m.op === "start") {
    start(m).then(
      () => reply({}),
      (e) => reply({ error: String(e) }),
    );
    return true;
  }
});
