/* Google Flow Studio Bridge — Background-Tab DOM Driver for flow.google.com */

(() => {
  if (window.__GFLOW_STUDIO_BRIDGE_LOADED__) return;
  window.__GFLOW_STUDIO_BRIDGE_LOADED__ = true;

  const CANCELLED_JOBS = new Set();

  const SELECTORS = {
    settingsTrigger: ".settings-trigger-button",
    settingsPane: ".cdk-overlay-pane flow-prompt-box-settings",
    overlay: ".cdk-overlay-pane",
    composer: "[contenteditable='true']",
    agentModePressed:
      "button.agent-mode-chip[aria-pressed='true'], flow-agent-mode-switch button.switch[aria-pressed='true']",
    agentPanel: "flow-agent-panel",
    promoClose: "flow-g1-promo-dialog button.close-button",
    cookieReject: "button.glue-cookie-notification-bar__reject",
    cookieAccept: "button.glue-cookie-notification-bar__accept",
    creditQuote: "flow-credit-cost-label.settings-credit-cost",
    creditsWarning: "button.prompt-warning-button",
    durationSlider: "flow-duration-slider input[type='range']",
    emptyChip: "flow-prompt-box button.empty-chip",
    boundChip: "flow-prompt-box button.chip-container",
    picker: "flow-add-menu-popover-content",
    pickerOption: "button.asset-item[role='option']",
    pickerConfirm: "button.detail-add-to-prompt-btn",
  };

  const ASPECT_LIGATURE = {
    "16:9": "crop_16_9",
    "9:16": "crop_9_16",
    "1:1": "crop_square",
    "4:3": "crop_landscape",
    "3:4": "crop_portrait",
  };

  const IMAGE_MODEL_MATCHERS = {
    "nano2.1": { contains: "Nano Banana 2", excludes: ["Lite"] },
    "nano2": { contains: "Nano Banana 2", excludes: ["Lite"] },
    "NARWHAL": { contains: "Nano Banana 2", excludes: ["Lite"] },
    "nano-pro": { contains: "Nano Banana Pro", excludes: [] },
    "GEM_PIX_2": { contains: "Nano Banana Pro", excludes: [] },
    "nano2-lite": { contains: "Nano Banana 2 Lite", excludes: [] },
    "HARBOR_SEAL": { contains: "Nano Banana 2 Lite", excludes: [] },
  };

  const VIDEO_MODEL_MATCHERS = {
    "omni-1.2-flash": { contains: "Omni 1.2 Flash", excludes: ["[Lower Priority]"] },
    "omni-1.2": { contains: "Omni 1.2 Flash", excludes: ["[Lower Priority]"] },
    "omni_1_2_flash": { contains: "Omni 1.2 Flash", excludes: ["[Lower Priority]"] },
    "omni-flash": { contains: "Omni 1.1 Flash", excludes: ["[Lower Priority]"] },
    "omni_flash": { contains: "Omni 1.1 Flash", excludes: ["[Lower Priority]"] },
    "veo-lite": { contains: "Veo 3.1 - Lite", excludes: ["[Lower Priority]"] },
    "veo_3_1_lite": { contains: "Veo 3.1 - Lite", excludes: ["[Lower Priority]"] },
    "veo-fast": { contains: "Veo 3.1 - Fast", excludes: ["[Lower Priority]"] },
    "veo_3_1_fast": { contains: "Veo 3.1 - Fast", excludes: ["[Lower Priority]"] },
    "veo-quality": { contains: "Veo 3.1 - Quality", excludes: ["[Lower Priority]"] },
    "veo_3_1_quality": { contains: "Veo 3.1 - Quality", excludes: ["[Lower Priority]"] },
    "veo-lite-lp": { contains: "[Lower Priority]", excludes: [] },
    "veo_3_1_lite_lower_priority": { contains: "[Lower Priority]", excludes: [] },
  };

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function jitter(baseMs) {
    const factor = 0.8 + Math.random() * 0.4;
    return Math.round(baseMs * factor);
  }

  function checkCancelled(jobId) {
    if (CANCELLED_JOBS.has(jobId)) {
      throw new Error("任务已被用户中止");
    }
  }

  function logJob(jobId, stage, message, extra = {}) {
    try {
      chrome.runtime.sendMessage({
        type: "content_job_log",
        job_id: jobId,
        stage,
        message,
        ...extra,
      });
    } catch {}
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.hasAttribute("hidden")) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function hasLigature(el, ligature) {
    const icons = el.querySelectorAll("mat-icon, .google-symbols, .material-symbols-outlined");
    for (const ic of icons) {
      if ((ic.textContent || "").trim() === ligature) return true;
    }
    return false;
  }

  function findVisibleByLigature(root, selector, ligature) {
    const nodes = (root || document).querySelectorAll(selector);
    for (const n of nodes) {
      if (isVisible(n) && hasLigature(n, ligature)) return n;
    }
    return null;
  }

  function safeClick(el) {
    if (!el) return false;
    el.scrollIntoView({ block: "center", inline: "center" });
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.click();
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    return true;
  }

  async function waitFor(fn, timeoutMs = 15000, pollMs = 200, jobId = null) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (jobId) checkCancelled(jobId);
      const val = fn();
      if (val) return val;
      await sleep(pollMs);
    }
    return null;
  }

  function dismissBlockingBanners() {
    for (const sel of [SELECTORS.promoClose, SELECTORS.cookieReject, SELECTORS.cookieAccept]) {
      const btn = document.querySelector(sel);
      if (btn && isVisible(btn)) {
        safeClick(btn);
      }
    }
  }

  async function exitAgentModeIfActive(jobId) {
    const panel = document.querySelector(SELECTORS.agentPanel);
    if (panel && isVisible(panel)) {
      const closeBtn =
        findVisibleByLigature(panel, "button", "right_panel_close") ||
        findVisibleByLigature(panel, "button", "close");
      if (closeBtn && !closeBtn.closest("flow-creative-agent-prompt-box")) {
        logJob(jobId, "editor", "关闭 Agent 侧栏以切回经典创作面板");
        safeClick(closeBtn);
        await sleep(600);
      }
    }
    const pressed = document.querySelector(SELECTORS.agentModePressed);
    if (pressed && isVisible(pressed)) {
      logJob(jobId, "editor", "关闭 Agent Mode 开关以显示模型与画幅设置");
      safeClick(pressed);
      await waitFor(() => isVisible(document.querySelector(SELECTORS.settingsTrigger)), 12000, 250, jobId);
    }
  }

  function findSubmitButton() {
    const box = document.querySelector("flow-prompt-box") || document;
    return findVisibleByLigature(box, "button", "arrow_forward");
  }

  let _cachedWizTokens = null;
  let _rpcReqId = 1000 + Math.floor(Math.random() * 9000);

  function extractWizFromText(text) {
    if (!text) return null;
    const pick = (key) => {
      const m = text.match(new RegExp(`"${key}":"([^"]*)"`));
      return m ? m[1] : null;
    };
    const at = pick("SNlM0e");
    if (!at) return null;
    return { at, fsid: pick("FdrFJe"), bl: pick("cfb2h") };
  }

  async function getWizTokens(forceRefresh = false) {
    if (_cachedWizTokens && !forceRefresh) return _cachedWizTokens;
    if (!forceRefresh) {
      const scripts = document.querySelectorAll("script");
      for (const sc of scripts) {
        const txt = sc.textContent || "";
        if (txt.includes("SNlM0e")) {
          const parsed = extractWizFromText(txt);
          if (parsed) {
            _cachedWizTokens = parsed;
            return parsed;
          }
        }
      }
    }
    try {
      const resp = await fetch("https://flow.google.com/", {
        method: "GET",
        credentials: "include",
      });
      if (!resp.ok) return null;
      const html = await resp.text();
      const parsed = extractWizFromText(html);
      if (parsed) _cachedWizTokens = parsed;
      return parsed;
    } catch {
      return null;
    }
  }

  function parseNzlxgBalance(rawText) {
    if (!rawText) return null;
    const cleaned = rawText.replace(/^\)\]\}'\s*/, "");
    const lines = cleaned.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("[")) continue;
      try {
        const outer = JSON.parse(trimmed);
        if (!Array.isArray(outer)) continue;
        for (const frame of outer) {
          if (Array.isArray(frame) && frame[0] === "wrb.fr" && frame[1] === "nzlxg" && typeof frame[2] === "string") {
            const payload = JSON.parse(frame[2]);
            if (Array.isArray(payload) && typeof payload[0] === "number" && Number.isFinite(payload[0]) && payload[0] >= 0) {
              return Math.trunc(payload[0]);
            }
          }
        }
      } catch {
        // continue scanning frames
      }
    }
    return null;
  }

  async function fetchAccountCreditsViaRpc() {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tokens = await getWizTokens(attempt > 0);
      if (!tokens || !tokens.at) return null;
      _rpcReqId += 100000;
      const qs = new URLSearchParams({
        rpcids: "nzlxg",
        "source-path": "/",
        hl: "en",
        _reqid: String(_rpcReqId),
        rt: "c",
      });
      if (tokens.bl) qs.set("bl", tokens.bl);
      if (tokens.fsid) qs.set("f.sid", tokens.fsid);

      const body = new URLSearchParams({
        "f.req": JSON.stringify([[["nzlxg", "[]", null, "generic"]]]),
        at: tokens.at,
      });

      try {
        const resp = await fetch(`https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?${qs.toString()}`, {
          method: "POST",
          credentials: "include",
          headers: {
            "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
            "x-same-domain": "1",
          },
          body: body.toString(),
        });
        if (resp.status === 400 || resp.status === 401) {
          _cachedWizTokens = null;
          continue;
        }
        if (!resp.ok) return null;
        const text = await resp.text();
        const bal = parseNzlxgBalance(text);
        if (bal !== null) {
          return { text: `${bal} credits`, value: bal, source: "nzlxg_rpc" };
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  function readVisibleCredits() {
    // Only match account/header balance pills; never confuse per-generation cost quote (`settings-credit-cost`) with balance
    const candidates = document.querySelectorAll("button, span, div");
    for (const el of candidates) {
      if (!isVisible(el) || el.children.length > 2) continue;
      if (el.closest("flow-credit-cost-label, flow-prompt-box-settings")) continue;
      const t = (el.textContent || "").trim();
      if (/^\d[\d,]*\s*(credits?|积分)$/i.test(t)) {
        const m = t.match(/(\d[\d,]*)/);
        return { text: t, value: m ? Number(m[1].replace(/,/g, "")) : null, source: "dom" };
      }
    }
    return { text: null, value: null, source: null };
  }

  async function probeFlow() {
    dismissBlockingBanners();
    const url = location.href;
    const signedIn = !url.includes("accounts.google.com");
    const trigger = document.querySelector(SELECTORS.settingsTrigger);
    const composer = document.querySelector(SELECTORS.composer);
    const submit = findSubmitButton();
    const agentPressed = document.querySelector(SELECTORS.agentModePressed);
    const creditWarning = document.querySelector(SELECTORS.creditsWarning);

    let credits = signedIn ? await fetchAccountCreditsViaRpc() : null;
    if (!credits || credits.value === null) {
      credits = readVisibleCredits();
    }

    return {
      ok: true,
      url,
      title: document.title,
      signed_in: signedIn,
      in_project: url.includes("/project/"),
      composer_ready: isVisible(trigger) && isVisible(composer),
      agent_mode_active: Boolean(agentPressed && isVisible(agentPressed)),
      credits_warning: Boolean(creditWarning && isVisible(creditWarning)),
      credits_text: credits.text,
      credits_value: credits.value,
      credits_source: credits.source || null,
      selectors: {
        settingsTrigger: isVisible(trigger),
        composer: isVisible(composer),
        submitButton: Boolean(submit),
        gridImages: document.querySelectorAll("img[data-media-id]").length,
        gridVideos: document.querySelectorAll("video").length,
      },
    };
  }

  async function ensureInsideProjectEditor(jobId) {
    dismissBlockingBanners();
    if (isVisible(document.querySelector(SELECTORS.settingsTrigger)) && isVisible(document.querySelector(SELECTORS.composer))) {
      return;
    }

    await exitAgentModeIfActive(jobId);
    if (isVisible(document.querySelector(SELECTORS.settingsTrigger)) && isVisible(document.querySelector(SELECTORS.composer))) {
      return;
    }

    // On projects landing page -> click "New project" button
    if (!location.href.includes("/project/")) {
      logJob(jobId, "project", "当前在项目列表页，正在自动创建新项目…");
      const newProjBtn =
        findVisibleByLigature(document, "button", "add") ||
        Array.from(document.querySelectorAll("button")).find((b) =>
          isVisible(b) && /new project|新建项目/i.test(b.textContent || ""),
        );
      if (newProjBtn) {
        safeClick(newProjBtn);
      }
    }

    const ready = await waitFor(
      () => {
        dismissBlockingBanners();
        const trig = document.querySelector(SELECTORS.settingsTrigger);
        const comp = document.querySelector(SELECTORS.composer);
        return isVisible(trig) && isVisible(comp);
      },
      25000,
      400,
      jobId,
    );

    if (!ready) {
      await exitAgentModeIfActive(jobId);
      const retry = isVisible(document.querySelector(SELECTORS.settingsTrigger)) && isVisible(document.querySelector(SELECTORS.composer));
      if (!retry) {
        throw new Error(
          "未检测到 Flow 创作输入框。请先点「前台查看 / 登录」确认已登录 flow.google.com 且进入项目页面。",
        );
      }
    }
  }

  async function selectRadioByLigature(pane, ligature, label) {
    const radio = findVisibleByLigature(pane, "[role='radio']", ligature);
    if (!radio) throw new Error(`设置面板未找到 ${label} 选项 (icon=${ligature})`);
    if (radio.getAttribute("aria-checked") !== "true") {
      safeClick(radio);
      await sleep(jitter(260));
    }
  }

  async function selectRadioByExactText(pane, exactText) {
    const radios = pane.querySelectorAll("[role='radio']");
    for (const r of radios) {
      if (!isVisible(r)) continue;
      if ((r.textContent || "").trim().toLowerCase() === exactText.toLowerCase()) {
        if (r.getAttribute("aria-checked") !== "true") {
          safeClick(r);
          await sleep(jitter(240));
        }
        return true;
      }
    }
    return false;
  }

  async function selectModelInPane(pane, kind, modelAlias, jobId) {
    if (!modelAlias) return;
    const matcherMap = kind === "image" ? IMAGE_MODEL_MATCHERS : VIDEO_MODEL_MATCHERS;
    const matcher = matcherMap[modelAlias] || { contains: modelAlias, excludes: ["[Lower Priority]"] };
    const pickerBtn = findVisibleByLigature(pane, "button", "arrow_drop_down");
    if (!pickerBtn) throw new Error("设置面板未找到模型选择下拉按钮");

    const matchesText = (txt) => {
      const low = (txt || "").toLowerCase();
      if (!low.includes(matcher.contains.toLowerCase())) return false;
      return (matcher.excludes || []).every((ex) => !low.includes(ex.toLowerCase()));
    };

    if (matchesText(pickerBtn.textContent || "")) {
      logJob(jobId, "settings", `模型已选中: ${(pickerBtn.textContent || "").trim()}`);
      return;
    }

    safeClick(pickerBtn);
    const items = await waitFor(
      () => {
        const els = Array.from(document.querySelectorAll(".cdk-overlay-pane [role='menuitem']")).filter(isVisible);
        return els.length ? els : null;
      },
      5000,
      150,
      jobId,
    );
    if (!items) throw new Error("打开模型下拉菜单失败");

    const target = items.find((el) => matchesText(el.textContent || ""));
    if (!target) {
      const available = items.map((el) => (el.textContent || "").trim()).join(" | ");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      throw new Error(`当前账号菜单中未找到模型 "${modelAlias}"，可选: ${available}`);
    }
    safeClick(target);
    logJob(jobId, "settings", `已切换模型: ${(target.textContent || "").trim()}`);
    await sleep(jitter(350));
  }

  async function setDurationInPane(pane, duration, jobId) {
    if (!duration) return;
    const slider = pane.querySelector(SELECTORS.durationSlider);
    if (slider && isVisible(slider)) {
      const targetStr = String(duration);
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (nativeSetter) nativeSetter.call(slider, targetStr);
      else slider.value = targetStr;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
      logJob(jobId, "settings", `已通过滑块设置时长: ${duration}s`);
      await sleep(jitter(260));
      return;
    }
    const ok = await selectRadioByExactText(pane, `${duration}s`);
    if (ok) {
      logJob(jobId, "settings", `已设置时长: ${duration}s`);
    }
  }

  async function applySettings(task, jobId) {
    const trigger = document.querySelector(SELECTORS.settingsTrigger);
    if (!trigger || !isVisible(trigger)) throw new Error("找不到设置面板触发按钮 (.settings-trigger-button)");
    safeClick(trigger);

    const pane = await waitFor(
      () => {
        const el = document.querySelector(SELECTORS.settingsPane);
        return el && isVisible(el) ? el : null;
      },
      6000,
      150,
      jobId,
    );
    if (!pane) throw new Error("打开 Flow 参数设置面板失败");

    let quotedCredits = null;
    try {
      if (task.kind === "image") {
        await selectRadioByLigature(pane, "image", "图片模式");
        await selectModelInPane(pane, "image", task.model, jobId);
        const aspectLig = ASPECT_LIGATURE[task.aspect || "9:16"];
        if (aspectLig) await selectRadioByLigature(pane, aspectLig, `画幅 ${task.aspect}`);
        await selectRadioByExactText(pane, `x${task.count || 1}`);
      } else {
        await selectRadioByLigature(pane, "videocam", "视频模式");
        const hasInit = (task.hydrated_inputs || []).some((i) => i.role === "initial_frame");
        const hasRefs = (task.hydrated_inputs || []).some((i) => i.role === "ref");
        if (hasInit) {
          await selectRadioByLigature(pane, "crop_free", "首尾帧 (Frames)");
        } else if (hasRefs) {
          await selectRadioByLigature(pane, "chrome_extension", "参考图 (Ingredients)");
        }
        await selectModelInPane(pane, "video", task.model, jobId);
        const aspectLig = ASPECT_LIGATURE[task.aspect === "16:9" ? "16:9" : "9:16"];
        if (aspectLig) await selectRadioByLigature(pane, aspectLig, `画幅 ${task.aspect}`);
        await setDurationInPane(pane, task.duration, jobId);
        if (task.resolution) {
          await selectRadioByExactText(pane, task.resolution);
        }
        await selectRadioByExactText(pane, `x${task.count || 1}`);

        // Read pre-submit credit quote & enforce max_credits BEFORE submitting
        await sleep(300);
        const qEl = pane.querySelector(SELECTORS.creditQuote);
        if (qEl && isVisible(qEl)) {
          const m = (qEl.textContent || "").match(/(\d[\d,]*)/);
          if (m) quotedCredits = Number(m[1].replace(/,/g, ""));
        }
        if (task.max_credits && task.max_credits > 0) {
          if (quotedCredits !== null && quotedCredits > task.max_credits) {
            throw new Error(
              `积分护栏拦截：Flow 预估消耗 ${quotedCredits} 积分，超过上限 ${task.max_credits}（已中止，0 扣费）。`,
            );
          }
          if (quotedCredits !== null) {
            logJob(jobId, "quote", `Flow 预估报价: ${quotedCredits} 积分 (上限 ${task.max_credits})`, {
              quoted_credits: quotedCredits,
            });
          }
        }
      }
    } finally {
      // Close settings pane cleanly
      for (let i = 0; i < 2; i++) {
        if (!isVisible(document.querySelector(SELECTORS.settingsPane))) break;
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(220);
      }
      if (isVisible(document.querySelector(SELECTORS.settingsPane))) {
        safeClick(trigger);
        await sleep(220);
      }
    }
    return quotedCredits;
  }

  function decodeBase64File(inputObj) {
    const bin = atob(inputObj.data_base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const uniqueName = `gflow_${Date.now().toString(36)}_${inputObj.filename}`;
    return new File([bytes], uniqueName, { type: inputObj.mime || "image/png" });
  }

  async function uploadFileViaToolbar(fileObj, jobId) {
    logJob(jobId, "upload", `后台上传图片到当前项目: ${fileObj.name}`);

    // Intercept native OS file dialog by suppressing synthetic click on <input type=file>
    let capturedInput = null;
    const clickGuard = (ev) => {
      const target = ev.target;
      if (target && target.tagName === "INPUT" && target.type === "file") {
        capturedInput = target;
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    document.addEventListener("click", clickGuard, true);

    try {
      const addBtns = Array.from(document.querySelectorAll("button")).filter(
        (b) => isVisible(b) && hasLigature(b, "add") && !b.closest("flow-prompt-box"),
      );
      if (!addBtns.length) throw new Error("未找到工具栏添加素材按钮 (+)");
      safeClick(addBtns[0]);

      const uploadItem = await waitFor(
        () => findVisibleByLigature(document, ".cdk-overlay-pane [role='menuitem']", "upload"),
        5000,
        150,
        jobId,
      );
      if (!uploadItem) throw new Error("未找到上传菜单项 (upload)");
      safeClick(uploadItem);

      const fileInput = await waitFor(
        () => capturedInput || document.querySelector("input[type='file']"),
        4000,
        100,
        jobId,
      );
      if (!fileInput) throw new Error("未能捕获页面文件上传控件");

      const dt = new DataTransfer();
      dt.items.add(fileObj);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    } finally {
      document.removeEventListener("click", clickGuard, true);
    }

    // Wait briefly for Flow's upload pipeline to register the asset
    await sleep(3000);
  }

  async function bindChipToLatestUpload(fileObj, jobId) {
    const emptyChip = document.querySelector(SELECTORS.emptyChip);
    if (!emptyChip || !isVisible(emptyChip)) {
      throw new Error("未找到首/尾帧空插槽 (empty-chip)");
    }
    safeClick(emptyChip);

    const picker = await waitFor(
      () => {
        const p = document.querySelector(SELECTORS.picker);
        return p && isVisible(p) ? p : null;
      },
      8000,
      200,
      jobId,
    );
    if (!picker) throw new Error("未能打开素材选择弹窗");

    const baseName = fileObj.name.replace(/\.[^.]+$/, "");
    const searchInput = picker.querySelector("input[type='text']");
    if (searchInput && isVisible(searchInput)) {
      searchInput.value = baseName;
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(1200);
    }

    const option = await waitFor(
      () => {
        const opts = Array.from(picker.querySelectorAll(SELECTORS.pickerOption)).filter(isVisible);
        return opts.find((o) => (o.textContent || "").includes(baseName)) || opts[0] || null;
      },
      10000,
      400,
      jobId,
    );
    if (!option) throw new Error(`素材选择器中未找到刚上传的图片: ${baseName}`);
    safeClick(option);
    await sleep(600);

    const confirmBtn = document.querySelector(SELECTORS.pickerConfirm);
    if (confirmBtn && isVisible(confirmBtn)) {
      safeClick(confirmBtn);
    }
    await sleep(800);
  }

  async function attachInputs(task, jobId) {
    const inputs = task.hydrated_inputs || [];
    if (!inputs.length) return;

    for (const inp of inputs) {
      const fileObj = decodeBase64File(inp);
      await uploadFileViaToolbar(fileObj, jobId);
      if (inp.role === "initial_frame" || inp.role === "end_frame") {
        logJob(jobId, "attach", `绑定 ${inp.role}: ${inp.filename}`);
        await bindChipToLatestUpload(fileObj, jobId);
      } else {
        // Ref image: attach via empty chip if available or @mention flow
        const emptyChip = document.querySelector(SELECTORS.emptyChip);
        if (emptyChip && isVisible(emptyChip)) {
          await bindChipToLatestUpload(fileObj, jobId);
        }
      }
    }
  }

  function snapshotGridMedia() {
    const imgs = new Set();
    for (const el of document.querySelectorAll("img[data-media-id]")) {
      const id = el.getAttribute("data-media-id");
      if (id) imgs.add(id);
    }
    const vids = new Set();
    for (const v of document.querySelectorAll("video")) {
      const src = v.currentSrc || v.getAttribute("src") || v.querySelector("source")?.getAttribute("src") || "";
      if (src) vids.add(src);
    }
    return { imgs, vids };
  }

  async function fillPromptAndSubmit(promptText, jobId) {
    if (isVisible(document.querySelector(SELECTORS.creditsWarning))) {
      throw new Error("当前账号积分不足，Flow 禁止提交（prompt-warning-button）。");
    }

    const ce = document.querySelector(SELECTORS.composer);
    if (!ce || !isVisible(ce)) throw new Error("未找到提示词输入框");

    ce.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(ce);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);

    document.execCommand("insertText", false, promptText);
    ce.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptText }));

    const submitBtn = await waitFor(
      () => {
        const b = findSubmitButton();
        if (!b) return null;
        if (b.disabled || b.getAttribute("aria-disabled") === "true") return null;
        return b;
      },
      6000,
      150,
      jobId,
    );
    if (!submitBtn) throw new Error("提交按钮未启用，请检查提示词或必填参数");

    safeClick(submitBtn);
    logJob(jobId, "submitted", "已点击提交，正在后台等待 Google Flow 生成完成…");
  }

  function detectFlowErrorToast() {
    const regions = document.querySelectorAll("[role='alert'], .mat-mdc-snack-bar-label, .cdk-overlay-pane");
    for (const el of regions) {
      if (!isVisible(el)) continue;
      const t = (el.textContent || "").trim();
      if (!t || t.length > 400) continue;
      if (/unusual activity|violat|policy|something went wrong|out of credits|not enough credits|生成失败|异常活动/i.test(t)) {
        return t;
      }
    }
    return null;
  }

  async function blobUrlToBase64(url) {
    const resp = await fetch(url);
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunk = 0x8000;
    let bin = "";
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return {
      mime: resp.headers.get("content-type") || "application/octet-stream",
      data_base64: btoa(bin),
    };
  }

  async function waitForArtifacts(task, before, jobId) {
    const wantCount = Math.max(1, Number(task.count || 1));
    const maxWaitMs = task.kind === "image" ? 180000 : 360000;
    const deadline = Date.now() + maxWaitMs;
    let lastBeat = Date.now();

    while (Date.now() < deadline) {
      checkCancelled(jobId);

      const toastErr = detectFlowErrorToast();
      if (toastErr) {
        throw new Error(`Flow 页面返回错误: ${toastErr}`);
      }

      if (task.kind === "image") {
        const found = [];
        for (const el of document.querySelectorAll("img[data-media-id]")) {
          const mid = el.getAttribute("data-media-id");
          const src = el.getAttribute("src") || "";
          if (!mid || before.imgs.has(mid)) continue;
          if (!src || !el.complete || el.naturalWidth < 64) continue;
          found.push({ media_id: mid, url: src });
        }
        if (found.length >= wantCount) {
          await sleep(1500); // settle
          const out = [];
          for (let i = 0; i < found.length; i++) {
            const item = found[i];
            const entry = {
              media_id: item.media_id,
              url: item.url,
              filename: `flow_img_${item.media_id.slice(0, 8)}_${i + 1}.png`,
              mime: "image/png",
            };
            if (item.url.startsWith("blob:")) {
              const decoded = await blobUrlToBase64(item.url);
              entry.data_base64 = decoded.data_base64;
              entry.mime = decoded.mime;
            }
            out.push(entry);
          }
          return out;
        }
      } else {
        const found = [];
        for (const v of document.querySelectorAll("video")) {
          const src = v.currentSrc || v.getAttribute("src") || v.querySelector("source")?.getAttribute("src") || "";
          if (!src || before.vids.has(src)) continue;
          if (v.readyState < 1 && !src.startsWith("https://")) continue;
          const container = v.closest("[data-media-id]");
          const mid = container?.getAttribute("data-media-id") || "";
          found.push({ media_id: mid, url: src });
        }
        if (found.length >= wantCount) {
          await sleep(1500);
          const out = [];
          for (let i = 0; i < found.length; i++) {
            const item = found[i];
            const entry = {
              media_id: item.media_id,
              url: item.url,
              filename: `flow_vid_${(item.media_id || jobId).slice(0, 8)}_${i + 1}.mp4`,
              mime: "video/mp4",
            };
            if (item.url.startsWith("blob:")) {
              const decoded = await blobUrlToBase64(item.url);
              entry.data_base64 = decoded.data_base64;
              entry.mime = decoded.mime;
            }
            out.push(entry);
          }
          return out;
        }
      }

      if (Date.now() - lastBeat > 10000) {
        const secs = Math.round((maxWaitMs - (deadline - Date.now())) / 1000);
        logJob(jobId, "generating", `后台生成中… (${secs}s)`);
        lastBeat = Date.now();
      }
      await sleep(1500);
    }

    throw new Error(`等待 Flow 生成超时 (${Math.round(maxWaitMs / 1000)}s)，可点击「前台查看」检查页面状态。`);
  }

  async function runFlowTask(task) {
    const jobId = task.job_id;
    CANCELLED_JOBS.delete(jobId);
    try {
      await ensureInsideProjectEditor(jobId);
      const quoted = await applySettings(task, jobId);
      await attachInputs(task, jobId);
      const before = snapshotGridMedia();
      await fillPromptAndSubmit(task.prompt, jobId);
      const artifacts = await waitForArtifacts(task, before, jobId);
      return { ok: true, quoted_credits: quoted, artifacts };
    } finally {
      CANCELLED_JOBS.delete(jobId);
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "gflow_ping") {
      sendResponse({ ok: true, url: location.href });
      return false;
    }
    if (msg?.type === "gflow_probe") {
      void probeFlow()
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
      return true;
    }
    if (msg?.type === "gflow_cancel_task") {
      if (msg.job_id) CANCELLED_JOBS.add(msg.job_id);
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === "gflow_run_task") {
      void runFlowTask(msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
      return true;
    }
    return false;
  });
})();
