/* Google Flow Studio Bridge — MV3 Service Worker (macOS / Windows / Linux) */

const DEFAULT_WS_URL = "ws://127.0.0.1:19420/ws";
const FLOW_HOME_URL = "https://flow.google.com/";
const FLOW_TAB_PATTERNS = [
  "https://flow.google.com/*",
  "https://labs.google/fx/tools/flow*",
];
const ALLOWED_WS_RE = /^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/.*)?$/i;

let bridgeUrl = DEFAULT_WS_URL;
let bridgeToken = "";
let ws = null;
let connected = false;
let lastError = "";
let reconnectTimer = null;
let heartbeatTimer = null;
let reconnectDelayMs = 2000;
let runningJobId = null;
let activeFlowTabId = null;
let recentLogs = [];

function pushLog(msg) {
  const ts = new Date().toTimeString().slice(0, 8);
  recentLogs.push(`[${ts}] ${msg}`);
  if (recentLogs.length > 60) recentLogs = recentLogs.slice(-60);
}

function updateBadge() {
  if (runningJobId) {
    chrome.action.setBadgeText({ text: "RUN" });
    chrome.action.setBadgeBackgroundColor({ color: "#0284c7" });
  } else if (connected) {
    chrome.action.setBadgeText({ text: "ON" });
    chrome.action.setBadgeBackgroundColor({ color: "#16a34a" });
  } else if (!bridgeToken) {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
  } else {
    chrome.action.setBadgeText({ text: "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: "#64748b" });
  }
}

async function loadConfig() {
  const data = await chrome.storage.local.get(["bridgeUrl", "bridgeToken"]);
  bridgeUrl = (data.bridgeUrl || DEFAULT_WS_URL).trim();
  bridgeToken = (data.bridgeToken || "").trim();
  updateBadge();
}

function sendWs(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

async function getFlowTabSnapshot() {
  try {
    const tabs = await chrome.tabs.query({ url: FLOW_TAB_PATTERNS });
    const chosen =
      tabs.find((t) => t.id === activeFlowTabId) ||
      tabs.find((t) => (t.url || "").includes("/project/")) ||
      tabs[0];
    if (!chosen) return null;
    activeFlowTabId = chosen.id;
    return {
      tabId: chosen.id,
      url: chosen.url || "",
      title: chosen.title || "",
      active: Boolean(chosen.active),
      status: chosen.status || "",
    };
  } catch {
    return null;
  }
}

function clearTimers() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function scheduleReconnect() {
  if (reconnectTimer || !bridgeToken) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectBridge();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 1.5, 15000);
}

async function connectBridge() {
  await loadConfig();
  clearTimers();

  if (!bridgeToken) {
    connected = false;
    lastError = "未配置配对密钥";
    updateBadge();
    return;
  }
  if (!ALLOWED_WS_RE.test(bridgeUrl)) {
    connected = false;
    lastError = "仅允许连接 127.0.0.1 / localhost";
    updateBadge();
    return;
  }

  if (ws) {
    try {
      ws.close();
    } catch {}
    ws = null;
  }

  const sep = bridgeUrl.includes("?") ? "&" : "?";
  const fullUrl = `${bridgeUrl}${sep}token=${encodeURIComponent(bridgeToken)}`;
  pushLog(`尝试连接 ${bridgeUrl}`);

  try {
    const socket = new WebSocket(fullUrl);
    ws = socket;

    socket.onopen = async () => {
      if (ws !== socket) return;
      connected = true;
      lastError = "";
      reconnectDelayMs = 2000;
      updateBadge();
      pushLog("已连接 Antigravity 插件桥接");

      const flowTab = await getFlowTabSnapshot();
      sendWs({
        type: "hello",
        extension_version: chrome.runtime.getManifest().version,
        user_agent: navigator.userAgent,
        platform: navigator.platform || "",
        flow_tab: flowTab,
      });

      heartbeatTimer = setInterval(async () => {
        if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
        const tabSnap = await getFlowTabSnapshot();
        sendWs({ type: "ping", flow_tab: tabSnap });
      }, 20000);
    };

    socket.onmessage = (evt) => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      void handleBridgeMessage(msg);
    };

    socket.onerror = () => {
      lastError = "连接失败（请确认 Antigravity 已启动）";
    };

    socket.onclose = (ev) => {
      if (ws !== socket) return;
      ws = null;
      connected = false;
      clearTimers();
      if (ev.code === 1008) {
        lastError = "密钥校验失败 (1008)，请重新复制 Token";
        pushLog(lastError);
      } else {
        pushLog(`桥接断开 (code=${ev.code})，将自动重连`);
      }
      updateBadge();
      if (ev.code !== 1008) scheduleReconnect();
    };
  } catch (err) {
    connected = false;
    lastError = String(err);
    updateBadge();
    scheduleReconnect();
  }
}

async function waitForTabComplete(tabId, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return tab;
    await new Promise((r) => setTimeout(r, 300));
  }
  return chrome.tabs.get(tabId);
}

async function ensureContentScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: "gflow_ping" });
    if (pong && pong.ok) return true;
  } catch {}

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    await new Promise((r) => setTimeout(r, 250));
    const pong2 = await chrome.tabs.sendMessage(tabId, { type: "gflow_ping" });
    return Boolean(pong2 && pong2.ok);
  } catch (err) {
    pushLog(`注入 content.js 失败: ${err}`);
    return false;
  }
}

async function ensureFlowTab({ url = "", focus = false } = {}) {
  const targetUrl = (url || "").trim();
  const existing = await chrome.tabs.query({ url: FLOW_TAB_PATTERNS });
  let tab =
    existing.find((t) => t.id === activeFlowTabId) ||
    existing.find((t) => targetUrl && (t.url || "").startsWith(targetUrl)) ||
    existing.find((t) => (t.url || "").includes("/project/")) ||
    existing[0];

  if (!tab) {
    // Strictly active:false unless user explicitly asked to focus Chrome
    tab = await chrome.tabs.create({
      url: targetUrl || FLOW_HOME_URL,
      active: Boolean(focus),
    });
    pushLog(`已在${focus ? "前台" : "后台"}新建 Flow 标签页 #${tab.id}`);
  } else if (targetUrl && tab.url !== targetUrl) {
    await chrome.tabs.update(tab.id, { url: targetUrl });
    pushLog(`后台导航 Flow 标签页 #${tab.id} -> ${targetUrl}`);
  }

  activeFlowTabId = tab.id;
  try {
    await chrome.tabs.update(tab.id, { autoDiscardable: false });
  } catch {}

  if (focus) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  }

  tab = await waitForTabComplete(tab.id, 25000);
  const ready = await ensureContentScript(tab.id);
  const snap = {
    ok: true,
    tabId: tab.id,
    url: tab.url || "",
    active: Boolean(tab.active),
    contentReady: ready,
  };
  sendWs({ type: "tab_state", flow_tab: snap });
  return snap;
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function fetchBridgeInputFile(bridgeHttpUrl, jobId, desc) {
  const resp = await fetch(`${bridgeHttpUrl}/api/jobs/${encodeURIComponent(jobId)}/input/${desc.index}`, {
    headers: { "X-Bridge-Token": bridgeToken },
  });
  if (!resp.ok) {
    throw new Error(`拉取本地参考文件失败 (${desc.filename}): HTTP ${resp.status}`);
  }
  const buf = await resp.arrayBuffer();
  return {
    role: desc.role,
    filename: desc.filename,
    mime: desc.mime || resp.headers.get("content-type") || "image/png",
    data_base64: arrayBufferToBase64(buf),
  };
}

async function uploadArtifactToBridge(bridgeHttpUrl, jobId, artifact) {
  let bytes;
  let mime = artifact.mime || "application/octet-stream";

  if (artifact.data_base64) {
    bytes = base64ToUint8Array(artifact.data_base64);
  } else if (artifact.url) {
    const resp = await fetch(artifact.url, { credentials: "include" });
    if (!resp.ok) {
      throw new Error(`下载生成媒体失败: HTTP ${resp.status}`);
    }
    mime = resp.headers.get("content-type") || mime;
    bytes = new Uint8Array(await resp.arrayBuffer());
  } else {
    throw new Error("产物缺少 URL 或数据");
  }

  const params = new URLSearchParams();
  if (artifact.filename) params.set("filename", artifact.filename);
  if (artifact.media_id) params.set("media_id", artifact.media_id);

  const up = await fetch(
    `${bridgeHttpUrl}/api/jobs/${encodeURIComponent(jobId)}/artifact?${params.toString()}`,
    {
      method: "POST",
      headers: {
        "X-Bridge-Token": bridgeToken,
        "Content-Type": mime,
      },
      body: bytes,
    },
  );
  if (!up.ok) {
    const errText = await up.text();
    throw new Error(`保存产物到本地失败: HTTP ${up.status} ${errText.slice(0, 160)}`);
  }
  return up.json();
}

async function runExtensionTask(payload) {
  const { job_id, bridge_http_url } = payload;
  runningJobId = job_id;
  updateBadge();
  pushLog(`开始后台任务 ${job_id} (${payload.kind})`);

  const reportLog = (stage, message, extra = {}) => {
    pushLog(`[${job_id}] ${message}`);
    sendWs({ type: "job_log", job_id, stage, message, ...extra });
  };

  try {
    const targetUrl = payload.project
      ? `https://flow.google.com/project/${encodeURIComponent(payload.project)}`
      : "";
    reportLog("tab", "正在准备后台 Flow 标签页（不会打扰当前窗口）…");
    const tabRes = await ensureFlowTab({ url: targetUrl, focus: false });
    if (!tabRes.contentReady) {
      throw new Error("无法连接 Flow 页面脚本，请确认已在 Chrome 中登录 flow.google.com。");
    }

    // Pull any local input files (start/end frames or refs) over 127.0.0.1
    const hydratedInputs = [];
    for (const desc of payload.inputs || []) {
      reportLog("upload_prep", `正在读取本地图片: ${desc.filename}`);
      hydratedInputs.push(await fetchBridgeInputFile(bridge_http_url, job_id, desc));
    }

    const taskForPage = { ...payload, hydrated_inputs: hydratedInputs };
    const result = await chrome.tabs.sendMessage(tabRes.tabId, {
      type: "gflow_run_task",
      payload: taskForPage,
    });

    if (!result || !result.ok) {
      throw new Error((result && result.error) || "Flow 后台执行失败");
    }

    const mediaIds = [];
    for (const art of result.artifacts || []) {
      reportLog("saving", `正在下载并保存产物 ${art.filename || ""}…`);
      if (art.media_id) mediaIds.push(art.media_id);
      await uploadArtifactToBridge(bridge_http_url, job_id, art);
    }

    sendWs({
      type: "job_complete",
      job_id,
      ok: true,
      media_ids: mediaIds,
      quoted_credits: result.quoted_credits ?? null,
      message: `完成！共保存 ${(result.artifacts || []).length} 个文件`,
    });
    pushLog(`任务 ${job_id} 完成`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendWs({
      type: "job_complete",
      job_id,
      ok: false,
      error: msg,
      message: `失败: ${msg}`,
    });
    pushLog(`任务 ${job_id} 失败: ${msg}`);
  } finally {
    if (runningJobId === job_id) {
      runningJobId = null;
      updateBadge();
    }
  }
}

async function handleRpc(action, payload) {
  if (action === "ensure_tab") {
    return ensureFlowTab({ url: payload?.url || "", focus: false });
  }
  if (action === "focus_tab") {
    return ensureFlowTab({ url: payload?.url || "", focus: true });
  }
  if (action === "probe_flow") {
    const tabRes = await ensureFlowTab({ url: payload?.url || "", focus: false });
    if (!tabRes.contentReady) {
      return {
        ok: true,
        tabId: tabRes.tabId,
        url: tabRes.url,
        signed_in: !(tabRes.url || "").includes("accounts.google.com"),
        composer_ready: false,
        detail: "标签页尚未进入 Flow 应用页面（可能停在登录页）",
      };
    }
    const probe = await chrome.tabs.sendMessage(tabRes.tabId, { type: "gflow_probe" });
    return { ...probe, tabId: tabRes.tabId };
  }
  return { ok: false, error: `Unknown RPC action: ${action}` };
}

async function handleBridgeMessage(msg) {
  const mtype = msg?.type || "";
  if (mtype === "welcome" || mtype === "pong") return;

  if (mtype === "rpc") {
    try {
      const res = await handleRpc(msg.action, msg.payload || {});
      sendWs({ type: "rpc_result", req_id: msg.req_id, result: res });
    } catch (err) {
      sendWs({
        type: "rpc_result",
        req_id: msg.req_id,
        result: { ok: false, error: err instanceof Error ? err.message : String(err) },
      });
    }
    return;
  }

  if (mtype === "run_task") {
    void runExtensionTask(msg.payload);
    return;
  }

  if (mtype === "cancel_task") {
    const jid = msg.job_id;
    pushLog(`收到中止请求: ${jid}`);
    if (activeFlowTabId) {
      try {
        await chrome.tabs.sendMessage(activeFlowTabId, { type: "gflow_cancel_task", job_id: jid });
      } catch {}
    }
    if (runningJobId === jid) {
      runningJobId = null;
      updateBadge();
    }
  }
}

// Relay intermediate progress logs from content script back to Antigravity
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "content_job_log") {
    pushLog(`[${msg.job_id}] ${msg.message}`);
    sendWs({
      type: "job_log",
      job_id: msg.job_id,
      stage: msg.stage || "running",
      message: msg.message || "",
      quoted_credits: msg.quoted_credits ?? null,
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "popup_get_status") {
    void (async () => {
      const flowTab = await getFlowTabSnapshot();
      sendResponse({
        connected,
        bridgeUrl,
        bridgeToken,
        lastError,
        runningJobId,
        flowTab,
        logs: recentLogs,
      });
    })();
    return true;
  }

  if (msg?.type === "popup_save_config") {
    void (async () => {
      const nextUrl = (msg.bridgeUrl || DEFAULT_WS_URL).trim();
      const nextToken = (msg.bridgeToken || "").trim();
      await chrome.storage.local.set({ bridgeUrl: nextUrl, bridgeToken: nextToken });
      reconnectDelayMs = 2000;
      await connectBridge();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "popup_action") {
    void (async () => {
      try {
        const res = await handleRpc(msg.action, msg.payload || {});
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  return false;
});

chrome.alarms.create("gflow-bridge-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "gflow-bridge-keepalive") {
    if (!connected && bridgeToken) {
      void connectBridge();
    } else if (connected) {
      void getFlowTabSnapshot().then((flowTab) => sendWs({ type: "ping", flow_tab: flowTab }));
    }
  }
});

chrome.runtime.onStartup.addListener(() => void connectBridge());
chrome.runtime.onInstalled.addListener(() => void connectBridge());
void connectBridge();
