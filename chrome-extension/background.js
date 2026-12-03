let creating;
async function ensureDocument() {
  if ((await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
      justification: "선택한 탭 오디오를 로컬 Mewno에 전달하고 재생합니다.",
    })
    .finally(() => (creating = undefined));
  await creating;
}
chrome.action.onClicked.addListener(async (tab) => {
  try {
    await ensureDocument();
    if (await chrome.runtime.sendMessage({ op: "toggleOff", tab: tab.id })) return;
    if (!/^(https?|file):/.test(tab.url ?? "")) {
      throw Error("녹음할 페이지를 연 뒤 그 탭에서 Mewno를 눌러 주세요.");
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const result = await chrome.runtime.sendMessage({
      op: "start",
      tab: tab.id,
      windowId: tab.windowId,
      title: tab.title,
      streamId,
    });
    if (result?.error) throw Error(result.error);
  } catch (e) {
    await badge(tab.id, "!", String(e));
  }
});
async function badge(tabId, text, title) {
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setTitle({ tabId, title });
}
chrome.runtime.onMessage.addListener((m) => {
  if (m.op === "badge") badge(m.tab, m.text, m.title).catch(() => {});
});

// Offscreen documents expose runtime messaging. The worker owns the native port.
const inputs = new Map();
function tabDetails(tab) {
  const details = { windowId: tab.windowId };
  // Chrome may withhold the title after navigation. Retain the title from the approval gesture.
  if (tab.title) details.title = tab.title.slice(0, 160);
  return details;
}
chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => {
  inputs.get(tabId)?.update({ windowId: newWindowId });
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.title !== undefined || change.status === "loading") {
    inputs.get(tabId)?.update(tabDetails(tab));
  }
});
chrome.tabs.onRemoved.addListener((tabId) => inputs.get(tabId)?.stop());

chrome.runtime.onConnect.addListener((stream) => {
  if (stream.name !== "tab-pcm" || stream.sender?.url !== chrome.runtime.getURL("offscreen.html")) {
    stream.disconnect();
    return;
  }
  const host = chrome.runtime.connectNative("app.mewno.tab");
  let tabId, current, synchronized = false;
  const input = {
    update(changes) {
      Object.assign(current, changes);
      if (synchronized) host.postMessage({ source: current });
    },
    stop() { stream.postMessage({ finish: true }); },
  };
  stream.onMessage.addListener((message) => {
    if (Number.isInteger(message.tabId) && current === undefined) {
      tabId = message.tabId;
      current = { tabId, windowId: message.windowId, title: message.title };
      inputs.set(tabId, input);
      host.postMessage(current);
      // Look up the current window again in case the tab moved during the permission gesture.
      chrome.tabs.get(tabId).then((tab) => {
        if (inputs.get(tabId) === input) input.update(tabDetails(tab));
      }).catch(() => {});
    } else {
      host.postMessage(message);
    }
  });
  host.onMessage.addListener((message) => {
    if (message.protocol === 2 && current) {
      synchronized = true;
      stream.postMessage({ protocol: 2 });
      input.update({});
    } else stream.postMessage(message);
  });
  stream.onDisconnect.addListener(() => {
    if (inputs.get(tabId) === input) inputs.delete(tabId);
    host.disconnect();
  });
  host.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    if (error) {
      try {
        stream.postMessage({ stop: true, error });
      } catch {}
    }
    stream.disconnect();
  });
});
