const wsUrlInput = document.getElementById("ws-url");
const tokenInput = document.getElementById("token");
const statusDot = document.getElementById("status-dot");
const statusText = document.getElementById("status-text");
const tabBadge = document.getElementById("tab-badge");
const probeBox = document.getElementById("probe-box");
const logBox = document.getElementById("log-box");
const saveBtn = document.getElementById("btn-save");

async function sendBg(msg) {
  return chrome.runtime.sendMessage(msg);
}

function renderStatus(s) {
  if (!s) return;
  if (document.activeElement !== wsUrlInput) {
    wsUrlInput.value = s.bridgeUrl || "ws://127.0.0.1:19420/ws";
  }
  if (document.activeElement !== tokenInput) {
    tokenInput.value = s.bridgeToken || "";
  }
  statusDot.className = "dot " + (s.runningJobId ? "run" : s.connected ? "ok" : s.bridgeToken ? "" : "warn");
  if (s.runningJobId) {
    statusText.textContent = `后台任务运行中 (${s.runningJobId})`;
    tabBadge.textContent = "生成中";
  } else if (s.connected) {
    statusText.textContent = "已连接 Antigravity 插件";
    tabBadge.textContent = s.flowTab && s.flowTab.tabId ? `已连 · Tab #${s.flowTab.tabId}` : "已连接";
  } else if (!s.bridgeToken) {
    statusText.textContent = "请粘贴 Antigravity 面板中的配对密钥";
    tabBadge.textContent = "待配对";
  } else {
    statusText.textContent = s.lastError ? `未连接：${s.lastError}` : "正在等待 Antigravity 启动…";
    tabBadge.textContent = "重连中";
  }

  const logs = Array.isArray(s.logs) ? s.logs : [];
  logBox.textContent = logs.length ? logs.slice(-25).join("\n") : "等待事件…";
  logBox.scrollTop = logBox.scrollHeight;
}

async function refresh() {
  const res = await sendBg({ type: "popup_get_status" });
  renderStatus(res);
}

saveBtn.addEventListener("click", async () => {
  const prev = saveBtn.textContent;
  saveBtn.textContent = "正在连接…";
  await sendBg({
    type: "popup_save_config",
    bridgeUrl: wsUrlInput.value.trim() || "ws://127.0.0.1:19420/ws",
    bridgeToken: tokenInput.value.trim(),
  });
  setTimeout(async () => {
    await refresh();
    saveBtn.textContent = prev;
  }, 450);
});

document.getElementById("btn-toggle-token").addEventListener("click", (e) => {
  const hidden = tokenInput.type === "password";
  tokenInput.type = hidden ? "text" : "password";
  e.target.textContent = hidden ? "隐藏" : "显示";
});

document.getElementById("btn-bg-tab").addEventListener("click", async () => {
  probeBox.classList.remove("hidden");
  probeBox.textContent = "正在后台打开 Google Flow（不切换当前窗口）…";
  const res = await sendBg({ type: "popup_action", action: "ensure_tab", payload: {} });
  probeBox.textContent = JSON.stringify(res, null, 2);
  refresh();
});

document.getElementById("btn-focus-tab").addEventListener("click", async () => {
  await sendBg({ type: "popup_action", action: "focus_tab", payload: {} });
  refresh();
});

document.getElementById("btn-probe").addEventListener("click", async () => {
  probeBox.classList.remove("hidden");
  probeBox.textContent = "正在检测后台 Flow 页面状态…";
  const res = await sendBg({ type: "popup_action", action: "probe_flow", payload: {} });
  probeBox.textContent = JSON.stringify(res, null, 2);
  refresh();
});

refresh();
setInterval(refresh, 2500);
