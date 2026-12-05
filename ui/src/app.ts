import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import type { JobRecord, MediaItem, ProjectItem, StudioState } from "./types";

type TabId = "generate" | "catalog" | "jobs" | "settings";
type GenKind = "image" | "video" | "video_edit" | "video_extend" | "video_upscale" | "image_upscale";
type CatalogKind = "videos" | "images" | "projects" | "errors";
type VideoAttachMode = "refs" | "frames";

interface AttachedMedia {
  path: string;
  name: string;
  preview?: string;
}

const app = new App({ name: "Google Flow Studio", version: "0.3.0" }, {});

let state: StudioState | null = null;
let activeTab: TabId = "generate";
let genKind: GenKind = "video";
let showMoreTools = false;
let showAdvanced = false;
let videoAttachMode: VideoAttachMode = "refs";
let catalogKind: CatalogKind = "videos";
let catalogSearch = "";
let catalogItems: (MediaItem | ProjectItem)[] = [];
let catalogLoadedKind: CatalogKind | null = null;
let doctorData: Record<string, unknown> | null = null;
let probeResult: Record<string, unknown> | null = null;
let previewModal: { path: string; dataUri: string; sizeBytes: number } | null = null;
let pollTimer: number | null = null;
let connectPollTimer: number | null = null;
let toastTimer: number | null = null;
let copiedKey = "";
let copiedTimer: number | null = null;
let canSendMessage = false;
let canUpdateContext = false;

let toast: { kind: "ok" | "busy" | "error"; text: string } | null = null;
let errorBanner = "";

// Lazy thumbnail cache (local_path -> data_uri or "ERR")
const previewCache = new Map<string, string>();
const previewInFlight = new Set<string>();

const form = {
  prompt: "",
  model: "",
  aspect: "9:16",
  duration: "8",
  resolution: "720p",
  count: "1",
  initial_frame: null as AttachedMedia | null,
  end_frame: null as AttachedMedia | null,
  refs: [] as AttachedMedia[],
  source: "",
  source_name: "",
  media_id: "",
  scale: "1080p",
  project: "",
  project_name: "",
  out_file: "",
  max_credits: "100",
};

// ==================== Crisp Inline Icons ====================
const BRAND_SVG = `<svg class="brand-icon" viewBox="0 0 96 96" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="gf-bg" x1="8" y1="8" x2="88" y2="88" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0F172A"/><stop offset="100%" stop-color="#1E293B"/>
    </linearGradient>
    <linearGradient id="gf-w" x1="18" y1="22" x2="78" y2="74" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38BDF8"/><stop offset="50%" stop-color="#6366F1"/><stop offset="100%" stop-color="#F59E0B"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="88" height="88" rx="22" fill="url(#gf-bg)"/>
  <path d="M18 62C27 42 40 34 52 44C62 52 70 46 78 30" stroke="url(#gf-w)" stroke-width="6.5" stroke-linecap="round"/>
  <path d="M40 33.5C40 31.6 42.1 30.5 43.7 31.5L63.5 44C65 44.9 65 47.1 63.5 48L43.7 60.5C42.1 61.5 40 60.4 40 58.5V33.5Z" fill="#fff"/>
</svg>`;

const ICO = {
  video: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3Z"/></svg>`,
  image: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>`,
  sliders: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="var(--surface)"/><circle cx="15" cy="12" r="2" fill="var(--surface)"/><circle cx="11" cy="18" r="2" fill="var(--surface)"/></svg>`,
  upload: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  spark: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
  folder: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  copy: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  check: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  swap: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 6h18"/><path d="m7 22-4-4 4-4"/><path d="M21 18H3"/></svg>`,
  chevron: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  external: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  chrome: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="4"/><line x1="21.17" y1="8" x2="12" y2="8"/><line x1="3.95" y1="6.06" x2="8.54" y2="14"/><line x1="10.88" y1="21.94" x2="15.46" y2="14"/></svg>`,
};

const STARTER_PROMPTS: Record<"video" | "image", Array<{ label: string; prompt: string }>> = {
  video: [
    {
      label: "雨夜霓虹街景",
      prompt: "雨夜东京小巷，镜头缓慢前推，湿润石板路倒映着暖橙与青蓝霓虹灯光，行人撑着透明雨伞走过，电影感 35mm 胶片质感，柔和景深。",
    },
    {
      label: "极简产品特写",
      prompt: "极简工业风摄影棚，一只磨砂钛金属咖啡手冲壶置于温润岩石台面，细腻热气缓缓升起，柔光灯从侧上方扫过金属边缘，慢动作环绕运镜。",
    },
    {
      label: "晨雾山谷航拍",
      prompt: "清晨薄雾笼罩的北欧峡湾，无人机低空平稳掠过镜面般的深蓝湖水，金色朝阳穿透云层洒在松林与雪峰之上，写实自然纪录片光影。",
    },
  ],
  image: [
    {
      label: "建筑光影静物",
      prompt: "清水混凝土美术馆展厅一角，午后斜射的几何阳光落在木质长凳上，极简构图，高质感自然光影，建筑摄影风格。",
    },
    {
      label: "赛博工坊插画",
      prompt: "温暖复古科幻风格的机械维修工作室，桌面摆满精密黄铜零件与发光玻璃管，窗外是黄昏云海，细腻厚涂概念艺术。",
    },
    {
      label: "商业产品海报",
      prompt: "悬浮在清澈水波纹之上的透明玻璃香水瓶，柔和清晨逆光穿透瓶身折射出细腻焦散光斑，干净高级商业广告摄影。",
    },
  ],
};

function esc(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function basename(path: string): string {
  const parts = (path || "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(path || "");
}

function shortTime(iso?: string | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso.slice(0, 16);
  }
}

function showToast(kind: "ok" | "busy" | "error", text: string, autoClearMs = 3200): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast = { kind, text };
  renderToastOnly();
  if (kind !== "busy" && autoClearMs > 0) {
    toastTimer = window.setTimeout(() => {
      toast = null;
      toastTimer = null;
      renderToastOnly();
    }, autoClearMs);
  }
}

function clearToast(): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast = null;
  renderToastOnly();
}

function renderToastOnly(): void {
  const host = document.getElementById("toast-stack");
  if (!host) return;
  host.innerHTML = toast
    ? `<div class="toast ${toast.kind}">${toast.kind === "ok" ? ICO.check : ""}<span>${esc(toast.text)}</span></div>`
    : "";
}

function friendlyModelLabel(name: string, label?: string, refCap?: number, maxDur?: number): string {
  const niceNames: Record<string, string> = {
    "omni-1.2-flash": "Omni 1.2 Flash · 快速",
    "omni-1.2": "Omni 1.2 · 高质",
    "veo-lite": "Veo 3.1 Lite",
    "veo-lite-lp": "Veo 3.1 Lite (低优先级)",
    "veo-quality": "Veo 3.1 Quality · 电影",
    "nano2.1": "Nano Banana 2.1 · 推荐",
    "nano-pro": "Nano Pro · 精绘",
    "nano2-lite": "Nano 2 Lite · 极速",
  };
  const base = niceNames[name] || label || name;
  const tags: string[] = [];
  if (typeof refCap === "number") tags.push(refCap > 0 ? `≤${refCap}图` : "纯文生");
  if (typeof maxDur === "number") tags.push(`${maxDur}s`);
  return tags.length ? `${base} (${tags.join("/")})` : base;
}

function getSelectedVideoDurations(): number[] {
  const vidModels = state?.models?.video?.models || [];
  const cur = vidModels.find((m) => m.name === form.model || (m.aliases || []).includes(form.model));
  if (cur?.durations && cur.durations.length) {
    return cur.durations.filter((d) => [4, 5, 6, 8, 10, 15].includes(d)).slice(0, 5);
  }
  if (form.model.startsWith("veo")) return [4, 6, 8];
  return [5, 8, 10, 15];
}

function applyState(next: StudioState, resetFormDefaults = false): void {
  state = next;
  if (next.notice) {
    showToast("ok", next.notice);
  }
  if (resetFormDefaults && next.settings) {
    form.aspect = next.settings.default_aspect || "9:16";
    form.max_credits = String(next.settings.max_credits ?? 100);
    if (!form.model) {
      form.model =
        genKind === "image"
          ? next.settings.default_image_model || "nano2.1"
          : next.settings.default_video_model || "omni-1.2-flash";
    }
  }
  if (catalogLoadedKind === null) {
    catalogItems = catalogKind === "videos" ? next.recent_videos : next.recent_images;
  }
  syncPolling();
  render();
}

function syncPolling(): void {
  const hasRunning = (state?.jobs || []).some((j) => j.status === "running");
  if (hasRunning && pollTimer === null) {
    pollTimer = window.setInterval(() => {
      void pollJobsSilently();
    }, 2500);
  } else if (!hasRunning && pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }

  const waitingForExt = state?.settings.engine === "chrome_ext" && !state?.bridge?.connected;
  if (waitingForExt && connectPollTimer === null) {
    connectPollTimer = window.setInterval(() => {
      void pollConnectionSilently();
    }, 3500);
  } else if (!waitingForExt && connectPollTimer !== null) {
    window.clearInterval(connectPollTimer);
    connectPollTimer = null;
  }
}

async function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {},
  silent = false,
): Promise<T | null> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    const sc = (res as { structuredContent?: T; isError?: boolean }).structuredContent;
    if ((res as { isError?: boolean }).isError) {
      const msg =
        (sc as { error?: string } | undefined)?.error ||
        (res as { content?: Array<{ text?: string }> }).content?.[0]?.text ||
        `操作失败 (${name})`;
      if (!silent) {
        errorBanner = msg;
        clearToast();
        render();
      }
      return null;
    }
    return sc ?? null;
  } catch (err) {
    if (!silent) {
      errorBanner = err instanceof Error ? err.message : String(err);
      clearToast();
      render();
    }
    return null;
  }
}

async function pollConnectionSilently(): Promise<void> {
  if (!state) return;
  const res = await callTool<{ ok: boolean; bridge?: StudioState["bridge"] }>(
    "gflow_extension_status",
    {},
    true,
  );
  if (res?.bridge && state.bridge && Boolean(res.bridge.connected) !== Boolean(state.bridge.connected)) {
    const fresh = await callTool<StudioState>("app_get_state", {}, true);
    if (fresh) {
      applyState(fresh);
      if (fresh.bridge?.connected) {
        showToast("ok", "Chrome 后台扩展已自动连接成功");
      }
    }
  }
}

async function pollJobsSilently(): Promise<void> {
  const data = await callTool<{ ok: boolean; jobs: JobRecord[] }>("gflow_job_status", {}, true);
  if (data && state && Array.isArray(data.jobs)) {
    const prevRunning = state.jobs.some((j) => j.status === "running");
    state.jobs = data.jobs;
    const stillRunning = data.jobs.some((j) => j.status === "running");
    if (prevRunning && !stillRunning) {
      const fresh = await callTool<StudioState>("app_get_state", {}, true);
      if (fresh) {
        applyState(fresh);
        showToast("ok", "生成任务已结束，结果已更新");
        return;
      }
    }
    syncPolling();
    render();
  }
}

async function refreshState(opts: { refreshCredits?: boolean; probeAuth?: boolean } = {}): Promise<void> {
  errorBanner = "";
  showToast(
    "busy",
    opts.refreshCredits
      ? "正在查询 Google Flow 积分余额…"
      : opts.probeAuth
        ? "正在检测登录会话…"
        : "正在刷新工作台…",
  );
  const data = await callTool<StudioState>("app_get_state", {
    refresh_credits: Boolean(opts.refreshCredits),
    probe_auth: Boolean(opts.probeAuth),
  });
  if (data) {
    applyState(data);
    if (opts.refreshCredits) {
      if (data.credits?.ok) showToast("ok", `当前积分余额：${data.credits.balance ?? "未知"}`);
      else showToast("error", data.credits?.error || "积分查询失败，请确认 Chrome 已登录 Flow", 4500);
    } else if (opts.probeAuth && data.auth) {
      showToast(data.auth.signed_in ? "ok" : "error", data.auth.signed_in ? "Google Flow 会话有效" : data.auth.detail || "会话已过期");
    } else {
      showToast("ok", "工作台已刷新", 1800);
    }
  } else {
    clearToast();
  }
}

async function runExtensionAction(action: "probe_flow" | "ensure_tab" | "focus_tab"): Promise<void> {
  errorBanner = "";
  showToast(
    "busy",
    action === "probe_flow"
      ? "正在检测 Chrome 后台 Flow 页面…"
      : action === "ensure_tab"
        ? "正在后台打开 Flow 标签页（不抢焦点）…"
        : "正在切换到 Chrome Flow 页面…",
  );
  const res = await callTool<{ ok: boolean; result?: Record<string, unknown>; state?: StudioState }>(
    "app_extension_action",
    { action },
  );
  if (res?.state) applyState(res.state);
  if (res?.ok && res.result) {
    if (action === "probe_flow") {
      probeResult = res.result;
      showToast(
        res.result.composer_ready ? "ok" : "error",
        res.result.composer_ready
          ? "Chrome 后台 Flow 页面已就绪，可直接静默生成"
          : "后台 Flow 页面尚未进入创作状态，请点「去 Chrome」登录一次",
        4200,
      );
      render();
    } else if (action === "ensure_tab") {
      showToast("ok", `后台 Flow 标签页已就绪 (#${res.result.tabId ?? "?"})`);
    } else {
      showToast("ok", "已切换到 Chrome Flow 标签页");
    }
  } else {
    clearToast();
  }
}

async function loadCatalog(kind: CatalogKind, search = catalogSearch): Promise<void> {
  catalogKind = kind;
  catalogLoadedKind = kind;
  errorBanner = "";
  showToast("busy", "正在加载素材库…");
  const res = await callTool<{ ok: boolean; items: (MediaItem | ProjectItem)[] }>("gflow_list_catalog", {
    kind,
    limit: 40,
    search,
  });
  clearToast();
  if (res && Array.isArray(res.items)) {
    catalogItems = res.items;
  }
  render();
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取本地文件失败"));
    reader.readAsDataURL(file);
  });
}

async function handleUploadFiles(
  files: FileList | File[],
  target: "refs" | "initial_frame" | "end_frame" | "source",
): Promise<void> {
  const list = Array.from(files);
  if (!list.length) return;
  errorBanner = "";

  for (const file of list) {
    showToast("busy", `正在导入 ${file.name}…`);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await callTool<{ ok: boolean; local_path: string; filename: string }>(
        "app_upload_input_file",
        { filename: file.name, data_base64: dataUrl },
      );
      if (!res?.ok || !res.local_path) continue;
      const isImg = file.type.startsWith("image/") || isImagePath(file.name);
      const entry: AttachedMedia = {
        path: res.local_path,
        name: res.filename || file.name,
        preview: isImg ? dataUrl : undefined,
      };
      if (isImg) previewCache.set(res.local_path, dataUrl);

      if (target === "initial_frame") {
        form.initial_frame = entry;
        videoAttachMode = "frames";
        break;
      } else if (target === "end_frame") {
        form.end_frame = entry;
        videoAttachMode = "frames";
        break;
      } else if (target === "source") {
        form.source = res.local_path;
        form.source_name = entry.name;
        break;
      } else {
        if (!form.refs.some((r) => r.path === entry.path)) {
          form.refs.push(entry);
        }
        if (genKind === "video") videoAttachMode = "refs";
      }
    } catch (err) {
      errorBanner = err instanceof Error ? err.message : String(err);
    }
  }
  showToast("ok", `已添加 ${list.length} 个素材文件`);
  render();
}

async function startGeneration(): Promise<void> {
  errorBanner = "";
  const isExt = (state?.settings.engine || "chrome_ext") === "chrome_ext";
  const refs = form.refs.map((r) => r.path).filter(Boolean);

  const args: Record<string, unknown> = {
    kind: genKind,
    wait: false,
    engine: state?.settings.engine || "chrome_ext",
    profile: state?.settings.default_profile || "",
  };

  if (genKind === "image") {
    if (!form.prompt.trim()) {
      errorBanner = "请先输入画面描述提示词。";
      render();
      return;
    }
    args.prompt = form.prompt;
    args.model = form.model || state?.settings.default_image_model || "nano2.1";
    args.aspect = form.aspect;
    args.count = Number(form.count) || 1;
    if (refs.length) args.refs = refs;
    if (form.project) args.project = form.project;
    if (form.out_file.trim()) args.out_file = form.out_file.trim();
  } else if (genKind === "video") {
    if (!form.prompt.trim()) {
      errorBanner = "请先输入视频画面与运镜描述。";
      render();
      return;
    }
    args.prompt = form.prompt;
    args.model = form.model || state?.settings.default_video_model || "omni-1.2-flash";
    args.aspect = form.aspect === "16:9" ? "16:9" : "9:16";
    if (form.duration) args.duration = Number(form.duration);
    if (form.resolution) args.resolution = form.resolution;
    args.count = Number(form.count) || 1;
    if (videoAttachMode === "frames") {
      if (form.initial_frame?.path) args.initial_frame = form.initial_frame.path;
      if (form.end_frame?.path) args.end_frame = form.end_frame.path;
    } else if (refs.length) {
      args.refs = refs;
    }
    if (form.project) args.project = form.project;
    if (form.out_file.trim()) args.out_file = form.out_file.trim();
    const cap = Number(form.max_credits);
    if (!Number.isNaN(cap) && cap > 0) args.max_credits = cap;
  } else if (genKind === "video_edit" || genKind === "video_extend") {
    if (!form.source.trim()) {
      errorBanner = "请先上传源视频或填入 Flow Media ID。";
      render();
      return;
    }
    args.source = form.source.trim();
    args.prompt = form.prompt;
    if (genKind === "video_edit") {
      args.model = form.model || "omni-1.2";
      if (form.aspect === "9:16" || form.aspect === "16:9") args.aspect = form.aspect;
      if (form.resolution) args.resolution = form.resolution;
    } else if (form.duration) {
      args.duration = Number(form.duration);
    }
    if (refs.length) args.refs = refs;
    if (form.project) args.project = form.project;
    if (form.out_file.trim()) args.out_file = form.out_file.trim();
    const cap = Number(form.max_credits);
    if (!Number.isNaN(cap) && cap > 0) args.max_credits = cap;
  } else if (genKind === "video_upscale" || genKind === "image_upscale") {
    if (!form.media_id.trim()) {
      errorBanner = "请输入 Flow Media ID（或从素材库一键填入）。";
      render();
      return;
    }
    args.media_id = form.media_id.trim();
    args.scale = form.scale;
    if (form.project) args.project = form.project;
    if (form.out_file.trim()) args.out_file = form.out_file.trim();
  }

  showToast("busy", isExt && (genKind === "image" || genKind === "video") ? "正在派发到 Chrome 后台执行…" : "正在启动生成任务…");
  const res = await callTool<{ ok: boolean; job?: JobRecord }>("gflow_run_generation", args);
  if (res?.ok && res.job && state) {
    state.jobs = [res.job, ...state.jobs.filter((j) => j.id !== res.job!.id)];
    showToast("ok", `任务已开始 [${res.job.id}]，右侧查看实时进度`);
    syncPolling();
    render();
  }
}

async function openFileInSidePane(localPath: string): Promise<void> {
  const uri = localPath.startsWith("file://") ? localPath : `file://${encodeURI(localPath)}`;
  try {
    const schema = z.object({ isError: z.boolean().optional() }).passthrough();
    const res = await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      schema,
    );
    if (res?.isError) {
      showToast("ok", `已定位文件：${basename(localPath)}`);
    }
  } catch {
    showToast("ok", `本地路径：${localPath}`);
  }
}

async function openFolderInOS(target: "extension" | "output" | "file_parent", filePath = ""): Promise<void> {
  const res = await callTool<{ ok: boolean; path?: string }>("app_open_folder", {
    target,
    file_path: filePath,
  });
  if (res?.ok) {
    showToast("ok", "已在系统文件夹中打开");
  }
}

async function openPreviewModal(localPath: string): Promise<void> {
  const cached = previewCache.get(localPath);
  if (cached && cached !== "ERR") {
    previewModal = { path: localPath, dataUri: cached, sizeBytes: 0 };
    render();
    return;
  }
  showToast("busy", "正在加载大图预览…");
  const res = await callTool<{ ok: boolean; path: string; data_uri: string; size_bytes: number }>(
    "app_get_media_preview",
    { local_path: localPath },
  );
  clearToast();
  if (res?.ok) {
    previewCache.set(localPath, res.data_uri);
    previewModal = { path: res.path, dataUri: res.data_uri, sizeBytes: res.size_bytes };
    render();
  }
}

async function copyText(text: string, label: string, key = ""): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast("ok", `已复制${label}`);
  } catch {
    showToast("ok", `${label}：${text}`);
  }
  if (key) {
    copiedKey = key;
    if (copiedTimer !== null) window.clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => {
      copiedKey = "";
      copiedTimer = null;
      render();
    }, 1800);
    render();
  }
}

function scheduleLazyThumbnails(root: HTMLElement): void {
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>("img[data-preview-path]"));
  let budget = 8;
  for (const img of imgs) {
    const p = img.dataset.previewPath || "";
    if (!p) continue;
    const cached = previewCache.get(p);
    if (cached && cached !== "ERR") {
      if (img.src !== cached) img.src = cached;
      img.classList.remove("pending");
      img.style.opacity = "1";
      continue;
    }
    if (cached === "ERR" || previewInFlight.has(p) || budget <= 0) continue;
    budget--;
    previewInFlight.add(p);
    void callTool<{ ok: boolean; data_uri: string }>("app_get_media_preview", { local_path: p }, true).then((res) => {
      previewInFlight.delete(p);
      if (res?.ok && res.data_uri) {
        previewCache.set(p, res.data_uri);
        document.querySelectorAll<HTMLImageElement>(`img[data-preview-path="${CSS.escape(p)}"]`).forEach((el) => {
          el.src = res.data_uri;
          el.classList.remove("pending");
          el.style.opacity = "1";
        });
      } else {
        previewCache.set(p, "ERR");
      }
    });
  }
}

// ==================== Render Components ====================

function renderHeader(s: StudioState): string {
  const isExt = s.settings.engine === "chrome_ext";
  const extConnected = Boolean(s.bridge?.connected);
  const hasRunning = (s.jobs || []).some((j) => j.status === "running");
  const creditVal = s.credits?.balance;

  const tabs: Array<{ id: TabId; label: string; dot?: boolean }> = [
    { id: "generate", label: "创作台" },
    { id: "catalog", label: "素材库" },
    { id: "jobs", label: "任务队列", dot: hasRunning },
    { id: "settings", label: "设置" },
  ];

  return `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="topbar-left">
          <div class="brand">
            ${BRAND_SVG}
            <span class="brand-name">Google Flow Studio</span>
          </div>
          <nav class="nav-tabs" aria-label="主导航">
            ${tabs
              .map(
                (t) => `
                <button class="nav-tab ${activeTab === t.id ? "active" : ""}" data-action="switch-tab" data-value="${t.id}">
                  <span>${esc(t.label)}</span>
                  ${t.dot ? `<span class="live-dot" title="有任务运行中"></span>` : ""}
                </button>`,
              )
              .join("")}
          </nav>
        </div>

        <div class="topbar-right">
          ${
            isExt
              ? `<button class="status-chip ${extConnected ? "ok" : "warn"}" data-action="switch-tab" data-value="settings" title="点击查看 Chrome 扩展配对与控制">
                  <span class="status-dot"></span>
                  <span>${extConnected ? "Chrome 已连接" : "连接 Chrome"}</span>
                </button>`
              : `<button class="status-chip" data-action="switch-tab" data-value="settings">
                  <span class="status-dot"></span>
                  <span>本机 CLI ${s.cli.version ? `v${esc(s.cli.version)}` : ""}</span>
                </button>`
          }
          <button class="status-chip" data-action="refresh-credits" title="点击查询实时积分">
            <span>${creditVal !== null && creditVal !== undefined ? `${creditVal} 积分` : "查积分"}</span>
          </button>
          <button class="icon-btn" data-action="refresh-all" title="刷新工作台">${ICO.refresh}</button>
        </div>
      </div>
    </header>
  `;
}

function renderChromeOnboarding(s: StudioState, full = false): string {
  const b = s.bridge;
  if (!b) return "";
  if (b.connected && !full) {
    return `
      <div class="connect-strip">
        <div class="connect-strip-left">
          ${ICO.chrome}
          <span>Chrome 后台已就绪 · 生成时不抢占鼠标与窗口</span>
        </div>
        <div class="connect-strip-actions">
          <button class="btn sm" data-action="ext-probe">检测页面</button>
          <button class="btn sm" data-action="ext-focus">去 Chrome</button>
        </div>
      </div>
    `;
  }

  return `
    <section class="setup-card">
      <div class="panel-head" style="margin-bottom:0">
        <h2 class="panel-title">${b.connected ? "Chrome 后台扩展已配对" : "3 步连接 Chrome 后台扩展"}</h2>
        <span class="state-tag ${b.connected ? "succeeded" : "cancelled"}">${b.connected ? "在线" : "等待连接"}</span>
      </div>
      ${b.listen_error ? `<div class="alert-bar error" style="margin:0">桥接端口监听异常：${esc(b.listen_error)}</div>` : ""}

      <div class="setup-steps">
        <div class="setup-step">
          <span class="step-num">1</span>
          <div class="step-content">
            <div class="step-title">获取扩展目录</div>
            <div class="step-desc mono">${esc(b.extension_dir || "extension/")}</div>
            <div class="row-gap">
              <button class="btn sm" data-action="open-ext-folder">${ICO.folder} 打开文件夹</button>
              <button class="btn sm" data-action="copy-text" data-key="extdir" data-text="${esc(b.extension_dir || "")}" data-label="扩展目录路径">
                ${copiedKey === "extdir" ? `${ICO.check} 已复制` : `${ICO.copy} 复制路径`}
              </button>
            </div>
          </div>
        </div>

        <div class="setup-step">
          <span class="step-num">2</span>
          <div class="step-content">
            <div class="step-title">在 Chrome 加载已解压扩展</div>
            <div class="step-desc">地址栏打开 chrome://extensions → 开启「开发者模式」→ 加载已解压的扩展程序</div>
            <div class="row-gap">
              <button class="btn sm" data-action="copy-text" data-key="chromeurl" data-text="chrome://extensions" data-label="扩展页地址">
                ${copiedKey === "chromeurl" ? `${ICO.check} 已复制` : `${ICO.copy} 复制 chrome://extensions`}
              </button>
            </div>
          </div>
        </div>

        <div class="setup-step">
          <span class="step-num">3</span>
          <div class="step-content">
            <div class="step-title">粘贴配对密钥到扩展弹窗</div>
            <div class="step-desc">点击 Chrome 右上角扩展图标，粘贴密钥并点「保存并连接」，此处会自动识别上线。</div>
            <div class="row-gap">
              <button class="btn primary sm" data-action="copy-text" data-key="token" data-text="${esc(b.token || "")}" data-label="配对密钥">
                ${copiedKey === "token" ? `${ICO.check} 密钥已复制` : `${ICO.copy} 一键复制配对密钥`}
              </button>
              ${
                full
                  ? `<button class="btn sm" data-action="copy-text" data-key="wsurl" data-text="${esc(b.ws_url)}" data-label="桥接地址">
                      ${copiedKey === "wsurl" ? `${ICO.check} 已复制地址` : "复制桥接地址"}
                    </button>
                    <button class="btn sm" data-action="rotate-token">重置密钥</button>`
                  : ""
              }
            </div>
          </div>
        </div>
      </div>

      ${
        b.connected || full
          ? `
        <div class="row-gap" style="padding-top:4px">
          <button class="btn sm" data-action="ext-ensure" ${!b.connected ? "disabled" : ""}>后台打开 Flow</button>
          <button class="btn sm" data-action="ext-focus" ${!b.connected ? "disabled" : ""}>前台登录 / 查看</button>
          <button class="btn sm" data-action="ext-probe" ${!b.connected ? "disabled" : ""}>检测页面状态</button>
        </div>`
          : ""
      }
      ${probeResult ? `<div class="log-box">${esc(JSON.stringify(probeResult, null, 2))}</div>` : ""}
    </section>
  `;
}

function renderAttachmentTray(): string {
  if (genKind === "video_upscale" || genKind === "image_upscale") return "";

  if (genKind === "video_edit" || genKind === "video_extend") {
    return `
      <div class="attach-section">
        <div class="attach-head">
          <span class="step-title" style="font-size:12.5px">源视频素材</span>
          <span class="attach-hint">支持拖入本地 MP4 / MOV，或直接粘贴 Flow Media ID</span>
        </div>
        <div class="input-row">
          <input type="text" data-bind="source" value="${esc(form.source)}" placeholder="选择本地视频，或粘贴 Flow Media ID…" />
          <button class="btn" type="button" data-action="pick-file" data-target="source">${ICO.upload} 选视频</button>
        </div>
      </div>
    `;
  }

  const isVideo = genKind === "video";
  const showFrames = isVideo && videoAttachMode === "frames";

  const renderSlot = (slotKey: "initial_frame" | "end_frame", title: string, hint: string) => {
    const item = form[slotKey];
    if (item) {
      const thumb = item.preview || previewCache.get(item.path);
      return `
        <div class="drop-slot filled" data-drop-target="${slotKey}">
          ${
            thumb && thumb !== "ERR"
              ? `<img class="drop-slot-img" src="${thumb}" alt="${esc(title)}" />`
              : `<img class="drop-slot-img" data-preview-path="${esc(item.path)}" style="opacity:0" alt="${esc(title)}" />`
          }
          <span class="slot-label-overlay">${esc(title)} · ${esc(item.name)}</span>
          <button type="button" class="slot-remove" data-action="remove-frame" data-target="${slotKey}" title="移除">×</button>
        </div>
      `;
    }
    return `
      <div class="drop-slot" data-action="pick-file" data-target="${slotKey}" data-drop-target="${slotKey}">
        <div class="drop-slot-empty">
          ${ICO.upload}
          <strong>${esc(title)}</strong>
          <span class="drop-slot-sub">${esc(hint)}</span>
        </div>
      </div>
    `;
  };

  return `
    <div class="attach-section">
      <div class="attach-head">
        ${
          isVideo
            ? `
          <div class="seg-group">
            <button type="button" class="seg-btn sm ${videoAttachMode === "refs" ? "active" : ""}" data-action="set-attach-mode" data-value="refs">参考图 (R2V)</button>
            <button type="button" class="seg-btn sm ${videoAttachMode === "frames" ? "active" : ""}" data-action="set-attach-mode" data-value="frames">首尾帧 (I2V)</button>
          </div>
        `
            : `<span class="step-title" style="font-size:12.5px">参考图（可选 · 图生图）</span>`
        }
        <div class="row-gap">
          <span class="attach-hint">支持拖拽 / ⌘V 粘贴图片</span>
          <button type="button" class="btn ghost sm" data-action="switch-tab" data-value="catalog">从素材库选</button>
        </div>
      </div>

      ${
        showFrames
          ? `
        <div class="frames-pair">
          ${renderSlot("initial_frame", "首帧图片", "点击选择或拖入")}
          <button type="button" class="icon-btn" data-action="swap-frames" title="互换首尾帧" ${!form.initial_frame && !form.end_frame ? "disabled" : ""}>${ICO.swap}</button>
          ${renderSlot("end_frame", "尾帧图片（可选）", "控制结束画面")}
        </div>
      `
          : `
        <div class="ref-strip" data-drop-target="refs">
          ${form.refs
            .map((r, idx) => {
              const thumb = r.preview || previewCache.get(r.path);
              return `
                <div class="ref-thumb" title="${esc(r.name)}">
                  ${
                    thumb && thumb !== "ERR"
                      ? `<img src="${thumb}" alt="${esc(r.name)}" />`
                      : `<img data-preview-path="${esc(r.path)}" style="opacity:0" alt="${esc(r.name)}" />`
                  }
                  <button type="button" class="slot-remove" data-action="remove-ref" data-index="${idx}" title="移除">×</button>
                </div>
              `;
            })
            .join("")}
          <button type="button" class="ref-add-tile" data-action="pick-file" data-target="refs">
            ${ICO.upload}
            <span>${form.refs.length ? "继续添加图片" : "上传参考图"}</span>
          </button>
        </div>
      `
      }
    </div>
  `;
}

function renderGenerateTab(s: StudioState): string {
  const isExt = s.settings.engine === "chrome_ext";
  const isUpscale = genKind === "video_upscale" || genKind === "image_upscale";
  const isAdvancedKind = !["video", "image"].includes(genKind);

  const imgModels = s.models?.image?.models || [];
  const vidModels = s.models?.video?.models || [];
  const editModels = vidModels.filter((m) => m.name.startsWith("omni"));

  let modelOptions = "";
  if (genKind === "image") {
    modelOptions = imgModels
      .map((m) => {
        const alias = m.aliases?.[0] || m.name;
        const selected = form.model === alias || form.model === m.name ? "selected" : "";
        return `<option value="${esc(alias)}" ${selected}>${esc(friendlyModelLabel(alias, m.label, m.ref_cap))}</option>`;
      })
      .join("");
  } else if (genKind === "video" || genKind === "video_edit") {
    const list = genKind === "video_edit" ? editModels : vidModels;
    modelOptions = list
      .map((m) => {
        const alias = m.aliases?.[0] || m.name;
        const selected = form.model === alias || form.model === m.name ? "selected" : "";
        return `<option value="${esc(alias)}" ${selected}>${esc(friendlyModelLabel(alias, undefined, m.ref_cap, m.max_duration))}</option>`;
      })
      .join("");
  }

  const aspectChoices = genKind === "image" ? ["9:16", "16:9", "1:1", "4:3", "3:4"] : ["9:16", "16:9"];
  const durationChoices = getSelectedVideoDurations();

  const projectOptions = [
    `<option value="">自动新建项目</option>`,
    ...(s.projects || []).slice(0, 25).map((p) => {
      const sel = form.project === p.project_id ? "selected" : "";
      const title = p.title || p.project_id.slice(0, 8);
      return `<option value="${esc(p.project_id)}" ${sel}>${esc(title)}</option>`;
    }),
  ].join("");

  const canExecute = isExt ? Boolean(s.bridge?.connected) || (isAdvancedKind && s.cli.installed) : s.cli.installed;
  const ctaLabel =
    genKind === "video"
      ? "生成视频"
      : genKind === "image"
        ? "生成图片"
        : genKind === "video_edit"
          ? "执行视频编辑"
          : genKind === "video_extend"
            ? "执行视频续写"
            : "开始超分";

  const hasContent = Boolean(
    form.prompt.trim() || form.refs.length || form.initial_frame || form.end_frame || form.source || form.media_id,
  );

  const starters = genKind === "image" ? STARTER_PROMPTS.image : genKind === "video" ? STARTER_PROMPTS.video : [];

  const recentJobs = (s.jobs || []).slice(0, 5);
  const recentMedia = [...(s.recent_images || []).slice(0, 4), ...(s.recent_videos || []).slice(0, 4)].slice(0, 4);

  return `
    <div class="workspace-grid">
      <!-- Left: Prompt-First Composer -->
      <div class="composer-col">
        <div class="mode-bar-wrap">
          <div class="mode-bar">
            <div class="seg-group" role="tablist">
              <button type="button" class="seg-btn ${genKind === "video" ? "active" : ""}" data-action="set-gen-kind" data-value="video">${ICO.video} 视频生成</button>
              <button type="button" class="seg-btn ${genKind === "image" ? "active" : ""}" data-action="set-gen-kind" data-value="image">${ICO.image} 图片生成</button>
              <button type="button" class="seg-btn ${isAdvancedKind || showMoreTools ? "active" : ""}" data-action="toggle-more-tools">更多工具 ${ICO.chevron}</button>
            </div>
          </div>

          ${
            showMoreTools || isAdvancedKind
              ? `
            <div class="extra-tools-strip">
              <span class="extra-tools-label">后期工具（CLI）</span>
              ${(
                [
                  ["video_edit", "视频编辑"],
                  ["video_extend", "视频续写"],
                  ["video_upscale", "视频超分"],
                  ["image_upscale", "图片超分"],
                ] as Array<[GenKind, string]>
              )
                .map(
                  ([id, lbl]) =>
                    `<button type="button" class="btn sm ${genKind === id ? "primary" : ""}" data-action="set-gen-kind" data-value="${id}">${lbl}</button>`,
                )
                .join("")}
            </div>
          `
              : ""
          }
        </div>

        <section class="composer-card" id="composer-dropzone">
          <input type="file" id="hidden-file-input" class="hidden-file-input" />
          <div class="composer-body">
            ${
              isUpscale
                ? `
              <div class="form-grid-2">
                <div class="field">
                  <label>素材 Media ID</label>
                  <input type="text" data-bind="media_id" value="${esc(form.media_id)}" placeholder="可从「素材库」点超分一键填入" class="mono" />
                </div>
                <div class="field">
                  <label>目标清晰度</label>
                  <div class="chip-group">
                    ${(genKind === "video_upscale" ? ["1080p", "4k", "720p"] : ["2k", "4k"])
                      .map(
                        (v) =>
                          `<button type="button" class="chip-btn ${form.scale === v ? "active" : ""}" data-action="set-field" data-field="scale" data-value="${v}">${v.toUpperCase()}</button>`,
                      )
                      .join("")}
                  </div>
                </div>
              </div>
            `
                : `
              <textarea
                id="prompt-input"
                class="prompt-textarea"
                data-bind="prompt"
                placeholder="${
                  genKind === "image"
                    ? "描述你想生成的画面主体、构图、光线与质感…（支持直接粘贴参考图）"
                    : genKind === "video"
                      ? "描述镜头主体、动作变化、运镜方式与氛围光线…（⌘+Enter 快速生成）"
                      : "描述你希望如何修改或延展这段视频…"
                }"
              >${esc(form.prompt)}</textarea>

              ${
                starters.length && !form.prompt.trim()
                  ? `
                <div class="starter-row">
                  <span class="starter-label">试试灵感</span>
                  ${starters
                    .map(
                      (st, idx) =>
                        `<button type="button" class="starter-btn" data-action="use-starter" data-index="${idx}">${esc(st.label)}</button>`,
                    )
                    .join("")}
                </div>
              `
                  : ""
              }

              ${renderAttachmentTray()}
            `
            }
          </div>

          ${
            !isUpscale
              ? `
            <div class="composer-controls">
              ${
                genKind !== "video_extend"
                  ? `
                <div class="ctrl-group">
                  <select class="ctrl-select" data-bind="model" aria-label="选择模型">${modelOptions}</select>
                </div>

                <div class="aspect-group" aria-label="画幅比例">
                  ${aspectChoices
                    .map(
                      (a) => `
                      <button type="button" class="aspect-btn ${form.aspect === a ? "active" : ""}" data-action="set-field" data-field="aspect" data-value="${a}" title="画幅 ${a}">
                        <span class="aspect-box r-${a.replace(":", "-")}"></span>
                        <span>${a}</span>
                      </button>`,
                    )
                    .join("")}
                </div>
              `
                  : ""
              }

              ${
                genKind === "video" || genKind === "video_extend"
                  ? `
                <div class="chip-group" aria-label="视频时长">
                  ${durationChoices
                    .map(
                      (sec) =>
                        `<button type="button" class="chip-btn ${String(form.duration) === String(sec) ? "active" : ""}" data-action="set-field" data-field="duration" data-value="${sec}">${sec}s</button>`,
                    )
                    .join("")}
                </div>
              `
                  : ""
              }

              ${
                genKind === "image" || genKind === "video"
                  ? `
                <div class="chip-group" aria-label="生成数量">
                  ${["1", "2", "4"]
                    .map(
                      (n) =>
                        `<button type="button" class="chip-btn ${String(form.count) === n ? "active" : ""}" data-action="set-field" data-field="count" data-value="${n}">${n} 条</button>`,
                    )
                    .join("")}
                </div>
              `
                  : ""
              }
            </div>
          `
              : ""
          }

          <div class="composer-footer">
            <div class="composer-footer-left">
              <span class="engine-hint">
                ${ICO.chrome}
                <span>${isExt && !isAdvancedKind ? "Chrome 后台静默执行" : "本机 gflow-cli 执行"}</span>
              </span>
              ${hasContent ? `<button type="button" class="btn ghost sm" data-action="clear-form">清空</button>` : ""}
              ${canSendMessage && form.prompt.trim() ? `<button type="button" class="btn ghost sm" data-action="send-to-chat">让 AI 润色提示词</button>` : ""}
            </div>

            <button type="button" class="btn primary" data-action="run-generation" ${!canExecute ? "disabled" : ""}>
              ${ICO.spark}
              <span>${ctaLabel}</span>
              <span class="kbd-hint">⌘↵</span>
            </button>
          </div>
        </section>

        <!-- Collapsible Advanced Settings -->
        <section class="advanced-panel">
          <button type="button" class="advanced-toggle" data-action="toggle-advanced">
            <span class="advanced-summary">
              ${ICO.sliders}
              <span>高级设置</span>
              <span>·</span>
              <span>积分护栏 ${Number(form.max_credits) > 0 ? `≤ ${esc(form.max_credits)}` : "不限"}</span>
              ${genKind === "video" || genKind === "video_edit" ? `<span>·</span><span>${esc(form.resolution || "默认画质")}</span>` : ""}
              <span>·</span>
              <span>${esc(form.out_file ? basename(form.out_file) : "默认输出目录")}</span>
            </span>
            <span>${showAdvanced ? "收起" : "展开"}</span>
          </button>

          ${
            showAdvanced
              ? `
            <div class="advanced-body">
              <div class="form-grid-2">
                ${
                  genKind !== "image"
                    ? `
                  <div class="field">
                    <label>积分上限护栏</label>
                    <input type="number" min="0" data-bind="max_credits" value="${esc(form.max_credits)}" />
                    <span class="field-hint">提交前读取 Flow 预估报价，超限自动中止（0 为不限）</span>
                  </div>
                `
                    : ""
                }
                ${
                  genKind === "video" || genKind === "video_edit"
                    ? `
                  <div class="field">
                    <label>视频分辨率</label>
                    <select data-bind="resolution">
                      <option value="" ${form.resolution === "" ? "selected" : ""}>跟随默认</option>
                      <option value="720p" ${form.resolution === "720p" ? "selected" : ""}>720p 标准</option>
                      <option value="360p" ${form.resolution === "360p" ? "selected" : ""}>360p 快速预览（仅 Omni）</option>
                    </select>
                  </div>
                `
                    : ""
                }
                <div class="field">
                  <label>归属 Flow 项目</label>
                  <select data-bind="project">${projectOptions}</select>
                </div>
                <div class="field">
                  <label>自定义输出路径（留空存默认目录）</label>
                  <div class="input-row">
                    <input type="text" data-bind="out_file" value="${esc(form.out_file)}" placeholder="${esc(s.settings.default_out_dir)}" class="mono" />
                    <button type="button" class="btn sm" data-action="open-output-folder" title="打开默认输出目录">${ICO.folder}</button>
                  </div>
                </div>
              </div>
            </div>
          `
              : ""
          }
        </section>
      </div>

      <!-- Right: Connection Helper & Live Output Stage -->
      <div class="stage-col">
        ${isExt ? renderChromeOnboarding(s, false) : ""}

        <section class="panel">
          <div class="panel-head">
            <h2 class="panel-title">实时进度与作品</h2>
            <div class="row-gap">
              <button type="button" class="btn ghost sm" data-action="open-output-folder">${ICO.folder} 输出目录</button>
              <button type="button" class="btn ghost sm" data-action="switch-tab" data-value="jobs">全部任务</button>
            </div>
          </div>

          ${
            recentJobs.length
              ? `<div class="job-list">${recentJobs.map((j) => renderJobCard(j)).join("")}</div>`
              : recentMedia.length
                ? `
              <div class="job-list">
                ${recentMedia.map((m) => renderCompactMediaRow(m)).join("")}
              </div>
            `
                : `
              <div class="empty-state">
                ${ICO.spark}
                <div>提交左侧提示词后，这里会实时展示进度并自动保存成品到本地</div>
              </div>
            `
          }
        </section>
      </div>
    </div>
  `;
}

function stageStepIndex(job: JobRecord): number {
  if (job.status === "succeeded") return 4;
  const st = (job.stage || "").toLowerCase();
  if (st.includes("download") || st.includes("upload") || st.includes("artifact")) return 3;
  if (st.includes("wait") || st.includes("submit") || st.includes("generat") || st.includes("observ")) return 2;
  if (st.includes("config") || st.includes("setting") || st.includes("tab")) return 1;
  return 0;
}

function renderJobCard(j: JobRecord): string {
  const statusMap: Record<JobRecord["status"], string> = {
    running: "进行中",
    succeeded: "已完成",
    failed: "失败",
    cancelled: "已中止",
  };
  const stepIdx = stageStepIndex(j);
  const progressPct = j.status === "succeeded" ? 100 : [18, 42, 72, 90][stepIdx] || 20;
  const stepNames = ["派发任务", "配置参数", "Flow 渲染", "自动保存"];

  const outputsHtml = (j.output_paths || [])
    .map((p) => {
      const isImg = isImagePath(p);
      const cached = previewCache.get(p);
      return `
        <div class="output-row">
          ${
            isImg
              ? `<img class="output-thumb ${cached && cached !== "ERR" ? "" : "pending"}" ${cached && cached !== "ERR" ? `src="${cached}"` : `data-preview-path="${esc(p)}"`} data-action="preview-img" data-path="${esc(p)}" alt="预览" />`
              : ""
          }
          <span class="output-name mono" title="${esc(p)}">${esc(basename(p))}</span>
          <div class="row-gap" style="flex-shrink:0">
            <button type="button" class="btn sm" data-action="open-file" data-path="${esc(p)}">打开</button>
            <button type="button" class="btn sm" data-action="open-file-folder" data-path="${esc(p)}" title="所在文件夹">${ICO.folder}</button>
            ${isImg ? `<button type="button" class="btn sm" data-action="use-init-frame" data-path="${esc(p)}">作首帧</button>` : ""}
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="job-card">
      <div class="job-top">
        <div class="job-meta-row">
          <span class="state-tag ${j.status}">${statusMap[j.status] || j.status}</span>
          <span>${j.engine === "chrome_ext" ? "Chrome 后台" : "CLI"}</span>
          <span>${j.elapsed_seconds ?? 0}s</span>
          ${j.quoted_credits != null ? `<span>报价 ${j.quoted_credits} 积分</span>` : ""}
        </div>
        ${
          j.status === "running"
            ? `<button type="button" class="btn sm danger" data-action="cancel-job" data-id="${esc(j.id)}">中止</button>`
            : `<span class="field-hint">${shortTime(j.started_at)}</span>`
        }
      </div>

      <div class="job-summary">${esc(j.summary)}</div>

      ${
        j.status === "running"
          ? `
        <div class="progress-track"><div class="progress-fill" style="width:${progressPct}%"></div></div>
        <div class="stage-steps">
          ${stepNames
            .map((name, i) => `<span class="${i < stepIdx ? "done" : i === stepIdx ? "active" : ""}">${name}</span>`)
            .join("")}
        </div>
      `
          : ""
      }

      ${j.error ? `<div class="alert-bar error" style="margin:0;padding:8px 10px;font-size:12px">${esc(j.error)}</div>` : ""}
      ${outputsHtml}
      ${
        j.log_tail
          ? `<details class="log-details"><summary>查看执行日志</summary><div class="log-box">${esc(j.log_tail)}</div></details>`
          : ""
      }
    </div>
  `;
}

function renderCompactMediaRow(m: MediaItem): string {
  const isImg = Boolean(m.local_path && isImagePath(m.local_path));
  const cached = m.local_path ? previewCache.get(m.local_path) : undefined;
  return `
    <div class="output-row" style="padding:10px">
      ${
        isImg && m.local_exists && m.local_path
          ? `<img class="output-thumb ${cached && cached !== "ERR" ? "" : "pending"}" ${cached && cached !== "ERR" ? `src="${cached}"` : `data-preview-path="${esc(m.local_path)}"`} data-action="preview-img" data-path="${esc(m.local_path)}" alt="缩略图" />`
          : ""
      }
      <div style="flex:1;min-width:0">
        <div class="job-summary" style="-webkit-line-clamp:1;font-size:13px">${esc(m.prompt_preview || m.prompt || m.model || "历史作品")}</div>
        <div class="field-hint">${esc(m.model || "")} ${m.aspect ? `· ${esc(m.aspect)}` : ""} · ${shortTime(m.created_at)}</div>
      </div>
      ${
        m.local_exists && m.local_path
          ? `<button type="button" class="btn sm" data-action="open-file" data-path="${esc(m.local_path)}">打开</button>`
          : ""
      }
    </div>
  `;
}

function renderCatalogTab(): string {
  const subTabs: Array<{ id: CatalogKind; label: string }> = [
    { id: "videos", label: "视频" },
    { id: "images", label: "图片" },
    { id: "projects", label: "项目" },
    { id: "errors", label: "失败记录" },
  ];

  const cardsHtml = catalogItems.length
    ? catalogItems
        .map((raw) => {
          if (catalogKind === "projects") {
            const p = raw as ProjectItem;
            return `
              <article class="media-card">
                <div class="media-body">
                  <div class="media-meta-line">
                    <strong style="color:var(--text)">${esc(p.title || "未命名项目")}</strong>
                    <span>${shortTime(p.created_at)}</span>
                  </div>
                  <div class="field-hint">${p.video_count ?? 0} 个视频 · ${p.image_count ?? 0} 张图片</div>
                  <div class="field-hint mono" style="word-break:break-all">${esc(p.project_id)}</div>
                  <div class="media-actions">
                    <button type="button" class="btn sm primary" data-action="use-project" data-id="${esc(p.project_id)}">在此项目创作</button>
                    ${p.url ? `<button type="button" class="btn sm" data-action="open-url" data-url="${esc(p.url)}">${ICO.external} 打开</button>` : ""}
                  </div>
                </div>
              </article>
            `;
          }

          const m = raw as MediaItem;
          const isImg = catalogKind === "images";
          const isVid = catalogKind === "videos";
          const cached = m.local_path ? previewCache.get(m.local_path) : undefined;

          return `
            <article class="media-card">
              ${
                catalogKind !== "errors"
                  ? `
                <div class="media-stage" ${isImg && m.local_exists && m.local_path ? `data-action="preview-img" data-path="${esc(m.local_path)}"` : m.local_exists && m.local_path ? `data-action="open-file" data-path="${esc(m.local_path)}"` : ""}>
                  ${
                    isImg && m.local_exists && m.local_path
                      ? `<img ${cached && cached !== "ERR" ? `src="${cached}"` : `data-preview-path="${esc(m.local_path)}" style="opacity:0"`} alt="生成图片" />`
                      : `<div class="media-placeholder">${isVid ? ICO.video : ICO.image}<span>${isVid ? `${m.duration ? `${m.duration}s ` : ""}视频素材` : "仅云端记录"}</span></div>`
                  }
                </div>
              `
                  : ""
              }
              <div class="media-body">
                <div class="media-meta-line">
                  <span>${esc(m.model || "Flow")} ${m.aspect ? `· ${esc(m.aspect)}` : ""}</span>
                  <span>${shortTime(m.created_at)}</span>
                </div>
                <div class="media-caption">${esc(m.prompt_preview || m.prompt || m.error || m.message || "无提示词记录")}</div>
                <div class="media-actions">
                  ${isImg && m.local_path ? `<button type="button" class="btn sm" data-action="use-init-frame" data-path="${esc(m.local_path)}">用作首帧</button>` : ""}
                  ${isImg && m.local_path ? `<button type="button" class="btn sm" data-action="add-ref" data-path="${esc(m.local_path)}">加参考图</button>` : ""}
                  ${m.local_exists && m.local_path ? `<button type="button" class="btn sm" data-action="open-file" data-path="${esc(m.local_path)}">打开</button>` : ""}
                  ${isVid && m.media_id ? `<button type="button" class="btn sm" data-action="prefill-upscale" data-id="${esc(m.media_id)}" data-kind="video_upscale">超分</button>` : ""}
                  ${isVid && (m.local_path || m.media_id) ? `<button type="button" class="btn sm" data-action="prefill-edit" data-src="${esc(m.local_path || m.media_id || "")}">编辑</button>` : ""}
                  ${isVid && m.media_id && !m.local_exists ? `<button type="button" class="btn sm primary" data-action="download-media" data-id="${esc(m.media_id)}">0 积分补下</button>` : ""}
                  ${canUpdateContext && (m.local_path || m.media_id) ? `<button type="button" class="btn sm ghost" data-action="attach-context" data-text="${esc(m.local_path || m.media_id || "")}">引用到对话</button>` : ""}
                </div>
              </div>
            </article>
          `;
        })
        .join("")
    : `<div class="panel empty-state"><div>暂无匹配素材</div><div class="field-hint">生成的成品会自动出现在这里和你的输出目录中</div></div>`;

  return `
    <div class="gallery-toolbar">
      <div class="seg-group">
        ${subTabs
          .map(
            (t) =>
              `<button type="button" class="seg-btn sm ${catalogKind === t.id ? "active" : ""}" data-action="load-catalog" data-value="${t.id}">${t.label}</button>`,
          )
          .join("")}
      </div>
      <div class="search-box">
        ${ICO.search}
        <input type="text" id="catalog-search-input" value="${esc(catalogSearch)}" placeholder="搜索提示词、模型或文件名…" />
        <button type="button" class="btn sm ghost" data-action="search-catalog">筛选</button>
      </div>
    </div>

    ${catalogItems.length ? `<div class="gallery-grid">${cardsHtml}</div>` : cardsHtml}
  `;
}

function renderJobsTab(s: StudioState): string {
  const st = s.stats_summary || { projects_count: 0, succeeded: 0, failed: 0, models: {} };
  return `
    <div class="metrics-row">
      <div class="metric-card">
        <div class="metric-val" style="color:${s.bridge?.connected ? "var(--ok)" : "var(--warn)"}">${s.bridge?.connected ? "在线" : "未连"}</div>
        <div class="metric-label">Chrome 后台扩展</div>
      </div>
      <div class="metric-card">
        <div class="metric-val">${(s.jobs || []).length}</div>
        <div class="metric-label">最近任务记录</div>
      </div>
      <div class="metric-card">
        <div class="metric-val">${st.succeeded}</div>
        <div class="metric-label">CLI 累计成功</div>
      </div>
      <div class="metric-card">
        <div class="metric-val">${st.projects_count}</div>
        <div class="metric-label">Flow 项目数</div>
      </div>
    </div>

    <section class="panel" style="margin-bottom:16px">
      <div class="panel-head">
        <h2 class="panel-title">任务历史</h2>
        <div class="row-gap">
          <button type="button" class="btn sm" data-action="run-doctor">运行健康诊断</button>
          <button type="button" class="btn sm" data-action="poll-jobs">${ICO.refresh} 刷新</button>
        </div>
      </div>
      ${doctorData ? `<div class="log-box" style="margin-bottom:12px">${esc(JSON.stringify(doctorData, null, 2))}</div>` : ""}
      <div class="job-list">
        ${(s.jobs || []).length ? s.jobs.map((j) => renderJobCard(j)).join("") : `<div class="empty-state">暂无任务记录</div>`}
      </div>
    </section>
  `;
}

function renderSettingsTab(s: StudioState): string {
  const cfg = s.settings;
  const profileOpts = [
    `<option value="" ${!cfg.default_profile ? "selected" : ""}>跟随默认 Profile</option>`,
    ...(s.profiles || []).map(
      (p) =>
        `<option value="${esc(p.name)}" ${cfg.default_profile === p.name ? "selected" : ""}>${esc(p.name)}${p.google_account ? ` (${esc(p.google_account)})` : ""}</option>`,
    ),
  ].join("");

  return `
    <div class="settings-grid">
      ${renderChromeOnboarding(s, true)}

      <section class="panel">
        <div class="panel-head">
          <h2 class="panel-title">默认引擎与偏好</h2>
        </div>
        <form id="settings-form" style="display:flex;flex-direction:column;gap:14px">
          <div class="form-grid-2">
            <div class="field">
              <label>默认执行引擎</label>
              <select name="engine">
                <option value="chrome_ext" ${cfg.engine === "chrome_ext" ? "selected" : ""}>Chrome 后台扩展（推荐 · 跨平台）</option>
                <option value="gflow_cli" ${cfg.engine === "gflow_cli" ? "selected" : ""}>本机 gflow-cli</option>
              </select>
            </div>
            <div class="field">
              <label>本地桥接端口</label>
              <input type="number" name="bridge_port" min="1024" max="65535" value="${esc(cfg.bridge_port)}" />
            </div>
            <div class="field">
              <label>默认积分上限护栏</label>
              <input type="number" name="max_credits" min="0" max="100000" value="${esc(cfg.max_credits)}" />
            </div>
            <div class="field">
              <label>默认画幅比例</label>
              <select name="default_aspect">
                ${["9:16", "16:9", "1:1", "4:3", "3:4"]
                  .map((a) => `<option value="${a}" ${cfg.default_aspect === a ? "selected" : ""}>${a}</option>`)
                  .join("")}
              </select>
            </div>
            <div class="field">
              <label>默认视频模型</label>
              <input type="text" name="default_video_model" value="${esc(cfg.default_video_model)}" />
            </div>
            <div class="field">
              <label>默认图片模型</label>
              <input type="text" name="default_image_model" value="${esc(cfg.default_image_model)}" />
            </div>
          </div>

          <div class="field">
            <label>成品默认保存目录</label>
            <div class="input-row">
              <input type="text" name="default_out_dir" value="${esc(cfg.default_out_dir)}" class="mono" />
              <button type="button" class="btn sm" data-action="open-output-folder">${ICO.folder} 打开</button>
            </div>
          </div>

          <details class="log-details">
            <summary>可选：本机 gflow-cli 高级配置</summary>
            <div class="form-grid-2" style="margin-top:10px">
              <div class="field">
                <label>CLI 浏览器模式</label>
                <select name="browser_visibility">
                  <option value="auto" ${cfg.browser_visibility === "auto" ? "selected" : ""}>自动</option>
                  <option value="headless" ${cfg.browser_visibility === "headless" ? "selected" : ""}>无头静默</option>
                  <option value="headed" ${cfg.browser_visibility === "headed" ? "selected" : ""}>可见窗口</option>
                </select>
              </div>
              <div class="field">
                <label>CLI 账号 Profile</label>
                <select name="default_profile">${profileOpts}</select>
              </div>
            </div>
            <div class="field" style="margin-top:10px">
              <label>自定义 gflow 可执行路径（留空自动查找）</label>
              <input type="text" name="gflow_bin" value="${esc(cfg.gflow_bin)}" placeholder="${esc(s.cli.bin || "未安装时留空即可")}" class="mono" />
            </div>
          </details>

          <div class="row-gap">
            <button type="submit" class="btn primary sm">保存设置</button>
            ${s.cli.installed ? `<button type="button" class="btn sm" data-action="trigger-login">终端刷新 CLI 登录</button>` : ""}
          </div>
        </form>
      </section>
    </div>
  `;
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;
  if (!state) {
    root.innerHTML = `<div class="boot-screen"><div class="boot-spinner"></div><div class="boot-label">正在加载 Google Flow Studio…</div></div>`;
    return;
  }

  // Preserve active input focus & cursor position across background polls
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const activeBind = active?.dataset?.bind || (active?.id === "catalog-search-input" ? "__search__" : "");
  const selStart = active && "selectionStart" in active ? active.selectionStart : null;
  const selEnd = active && "selectionEnd" in active ? active.selectionEnd : null;

  const bodyHtml =
    activeTab === "generate"
      ? renderGenerateTab(state)
      : activeTab === "catalog"
        ? renderCatalogTab()
        : activeTab === "jobs"
          ? renderJobsTab(state)
          : renderSettingsTab(state);

  const modalHtml = previewModal
    ? `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal-card" onclick="event.stopPropagation()">
          <div class="modal-head">
            <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(basename(previewModal.path))}</span>
            <div class="row-gap" style="flex-shrink:0">
              <button type="button" class="btn sm" data-action="use-init-frame" data-path="${esc(previewModal.path)}">用作首帧</button>
              <button type="button" class="btn sm" data-action="add-ref" data-path="${esc(previewModal.path)}">加参考图</button>
              <button type="button" class="btn sm" data-action="open-file-folder" data-path="${esc(previewModal.path)}">${ICO.folder} 目录</button>
              <button type="button" class="btn sm" data-action="close-modal">关闭</button>
            </div>
          </div>
          <div class="modal-img-wrap">
            <img src="${previewModal.dataUri}" alt="大图预览" />
          </div>
        </div>
      </div>
    `
    : "";

  root.innerHTML = `
    ${renderHeader(state)}
    <main class="main-stage">
      ${
        errorBanner
          ? `<div class="alert-bar error"><span>${esc(errorBanner)}</span><button type="button" class="btn sm ghost" data-action="dismiss-error">关闭</button></div>`
          : ""
      }
      ${bodyHtml}
    </main>
    ${modalHtml}
    <div id="toast-stack" class="toast-stack"></div>
  `;

  renderToastOnly();
  bindEvents(root);
  scheduleLazyThumbnails(root);

  // Restore focus & selection
  if (activeBind) {
    const target =
      activeBind === "__search__"
        ? root.querySelector<HTMLInputElement>("#catalog-search-input")
        : root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-bind="${CSS.escape(activeBind)}"]`);
    if (target) {
      target.focus();
      if (selStart !== null && selEnd !== null && "setSelectionRange" in target) {
        try {
          target.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore non-text inputs
        }
      }
    }
  }
}

function bindEvents(root: HTMLElement): void {
  // Bind standard text/select fields
  root.querySelectorAll<HTMLElement>("[data-bind]").forEach((el) => {
    const key = el.dataset.bind as keyof typeof form;
    const evt = el.tagName === "SELECT" ? "change" : "input";
    el.addEventListener(evt, () => {
      const val = (el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
      (form as Record<string, unknown>)[key] = val;
      if (key === "model" && genKind === "video") {
        const durs = getSelectedVideoDurations();
        if (!durs.includes(Number(form.duration))) {
          form.duration = String(durs[Math.min(1, durs.length - 1)] || 8);
        }
        render();
      }
    });
  });

  // Prompt keyboard shortcut (Cmd/Ctrl + Enter) & paste image support
  const promptEl = root.querySelector<HTMLTextAreaElement>("#prompt-input");
  if (promptEl) {
    promptEl.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void startGeneration();
      }
    });
    promptEl.addEventListener("paste", (e) => {
      const files = e.clipboardData?.files;
      if (files && files.length > 0) {
        const mediaFiles = Array.from(files).filter((f) => f.type.startsWith("image/"));
        if (mediaFiles.length) {
          e.preventDefault();
          const target = genKind === "video" && videoAttachMode === "frames"
            ? (form.initial_frame ? "end_frame" : "initial_frame")
            : "refs";
          void handleUploadFiles(mediaFiles, target);
        }
      }
    });
  }

  // Composer Drag & Drop
  const dropzone = root.querySelector<HTMLElement>("#composer-dropzone");
  if (dropzone) {
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("drag-over");
    });
    dropzone.addEventListener("dragleave", (e) => {
      if (!dropzone.contains(e.relatedTarget as Node | null)) {
        dropzone.classList.remove("drag-over");
      }
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag-over");
      const files = e.dataTransfer?.files;
      if (!files || !files.length) return;
      const slotEl = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-target]");
      let target = (slotEl?.dataset.dropTarget || "") as "refs" | "initial_frame" | "end_frame" | "source" | "";
      if (!target) {
        if (genKind === "video_edit" || genKind === "video_extend") target = "source";
        else if (genKind === "video" && videoAttachMode === "frames") {
          target = form.initial_frame ? "end_frame" : "initial_frame";
        } else {
          target = "refs";
        }
      }
      void handleUploadFiles(files, target);
    });
  }

  // Hidden file input
  const fileInput = root.querySelector<HTMLInputElement>("#hidden-file-input");
  let pendingUploadTarget: "refs" | "initial_frame" | "end_frame" | "source" = "refs";
  if (fileInput) {
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files.length) {
        void handleUploadFiles(fileInput.files, pendingUploadTarget);
        fileInput.value = "";
      }
    });
  }

  // Catalog search
  const searchInput = root.querySelector<HTMLInputElement>("#catalog-search-input");
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      catalogSearch = searchInput.value;
    });
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void loadCatalog(catalogKind, catalogSearch);
    });
  }

  // Settings form
  const settingsForm = root.querySelector<HTMLFormElement>("#settings-form");
  if (settingsForm) {
    settingsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(settingsForm);
      showToast("busy", "正在保存设置…");
      errorBanner = "";
      const res = await callTool<{ ok: boolean; state?: StudioState }>("app_update_settings", {
        engine: String(fd.get("engine") || "chrome_ext"),
        bridge_port: Number(fd.get("bridge_port") || 19420),
        browser_visibility: String(fd.get("browser_visibility") || "auto"),
        default_profile: String(fd.get("default_profile") || ""),
        default_out_dir: String(fd.get("default_out_dir") || ""),
        max_credits: Number(fd.get("max_credits") || 0),
        default_image_model: String(fd.get("default_image_model") || ""),
        default_video_model: String(fd.get("default_video_model") || ""),
        default_aspect: String(fd.get("default_aspect") || "9:16"),
        gflow_bin: String(fd.get("gflow_bin") || ""),
      });
      if (res?.state) {
        applyState(res.state, true);
        showToast("ok", "设置已保存");
      }
    });
  }

  // Click actions
  root.querySelectorAll<HTMLElement>("[data-action]").forEach((el) => {
    el.addEventListener("click", async (evt) => {
      evt.stopPropagation();
      const act = el.dataset.action;
      if (!act) return;

      if (act === "dismiss-error") {
        errorBanner = "";
        render();
      } else if (act === "close-modal") {
        previewModal = null;
        render();
      } else if (act === "switch-tab") {
        activeTab = (el.dataset.value as TabId) || "generate";
        if (activeTab === "catalog" && catalogLoadedKind !== catalogKind) {
          void loadCatalog(catalogKind, catalogSearch);
          return;
        }
        render();
      } else if (act === "toggle-more-tools") {
        showMoreTools = !showMoreTools;
        render();
      } else if (act === "toggle-advanced") {
        showAdvanced = !showAdvanced;
        render();
      } else if (act === "set-gen-kind") {
        genKind = (el.dataset.value as GenKind) || "video";
        if (genKind === "image") {
          form.model = state?.settings.default_image_model || "nano2.1";
          showMoreTools = false;
        } else if (genKind === "video") {
          form.model = state?.settings.default_video_model || "omni-1.2-flash";
          if (!["9:16", "16:9"].includes(form.aspect)) form.aspect = "9:16";
          showMoreTools = false;
        } else if (genKind === "video_edit") {
          form.model = "omni-1.2";
        } else if (genKind === "video_upscale") {
          form.scale = "1080p";
        } else if (genKind === "image_upscale") {
          form.scale = "2k";
        }
        render();
      } else if (act === "set-field" && el.dataset.field) {
        const k = el.dataset.field as keyof typeof form;
        (form as Record<string, unknown>)[k] = el.dataset.value || "";
        render();
      } else if (act === "set-attach-mode") {
        videoAttachMode = (el.dataset.value as VideoAttachMode) || "refs";
        render();
      } else if (act === "use-starter") {
        const idx = Number(el.dataset.index || 0);
        const list = genKind === "image" ? STARTER_PROMPTS.image : STARTER_PROMPTS.video;
        if (list[idx]) {
          form.prompt = list[idx].prompt;
          render();
        }
      } else if (act === "pick-file" && fileInput) {
        const target = (el.dataset.target || "refs") as "refs" | "initial_frame" | "end_frame" | "source";
        pendingUploadTarget = target;
        fileInput.multiple = target === "refs";
        fileInput.accept = target === "source" ? "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" : "image/png,image/jpeg,image/webp,image/gif";
        fileInput.click();
      } else if (act === "remove-frame") {
        const target = el.dataset.target as "initial_frame" | "end_frame";
        form[target] = null;
        render();
      } else if (act === "swap-frames") {
        const tmp = form.initial_frame;
        form.initial_frame = form.end_frame;
        form.end_frame = tmp;
        render();
      } else if (act === "remove-ref") {
        const idx = Number(el.dataset.index);
        if (!Number.isNaN(idx)) {
          form.refs.splice(idx, 1);
          render();
        }
      } else if (act === "clear-form") {
        form.prompt = "";
        form.initial_frame = null;
        form.end_frame = null;
        form.refs = [];
        form.source = "";
        form.source_name = "";
        form.media_id = "";
        form.out_file = "";
        render();
      } else if (act === "refresh-all") {
        await refreshState();
      } else if (act === "refresh-credits") {
        await refreshState({ refreshCredits: true });
      } else if (act === "ext-probe") {
        await runExtensionAction("probe_flow");
      } else if (act === "ext-ensure") {
        await runExtensionAction("ensure_tab");
      } else if (act === "ext-focus") {
        await runExtensionAction("focus_tab");
      } else if (act === "open-ext-folder") {
        await openFolderInOS("extension");
      } else if (act === "open-output-folder") {
        await openFolderInOS("output");
      } else if (act === "open-file-folder" && el.dataset.path) {
        await openFolderInOS("file_parent", el.dataset.path);
      } else if (act === "rotate-token") {
        const res = await callTool<{ ok: boolean; state?: StudioState }>("app_rotate_bridge_token", {});
        if (res?.state) applyState(res.state);
      } else if (act === "trigger-login") {
        const res = await callTool<{ ok: boolean; message?: string; command?: string }>("app_trigger_auth_login", {
          profile: state?.active_profile || "",
        });
        if (res?.ok) showToast("ok", res.message || `请运行：${res.command}`);
      } else if (act === "run-generation") {
        await startGeneration();
      } else if (act === "send-to-chat" && canSendMessage) {
        const msg = `请帮我润色这段用于 Google Flow (${genKind}, model=${form.model}, aspect=${form.aspect}) 的提示词，使其镜头语言、光线与细节更有质感：\n${form.prompt}`;
        await app.sendMessage({ role: "user", content: [{ type: "text", text: msg }] });
        showToast("ok", "已发送到当前对话，由 AI 帮你润色");
      } else if (act === "load-catalog") {
        await loadCatalog((el.dataset.value as CatalogKind) || "videos", catalogSearch);
      } else if (act === "search-catalog") {
        await loadCatalog(catalogKind, catalogSearch);
      } else if (act === "preview-img" && el.dataset.path) {
        await openPreviewModal(el.dataset.path);
      } else if (act === "open-file" && el.dataset.path) {
        await openFileInSidePane(el.dataset.path);
      } else if (act === "open-url" && el.dataset.url) {
        await app.openLink({ url: el.dataset.url });
      } else if (act === "copy-text" && el.dataset.text) {
        await copyText(el.dataset.text, el.dataset.label || "内容", el.dataset.key || "");
      } else if (act === "use-init-frame" && el.dataset.path) {
        genKind = "video";
        videoAttachMode = "frames";
        form.initial_frame = {
          path: el.dataset.path,
          name: basename(el.dataset.path),
          preview: previewCache.get(el.dataset.path) !== "ERR" ? previewCache.get(el.dataset.path) : undefined,
        };
        previewModal = null;
        activeTab = "generate";
        showToast("ok", "已设为视频首帧");
        render();
      } else if (act === "add-ref" && el.dataset.path) {
        if (!form.refs.some((r) => r.path === el.dataset.path)) {
          form.refs.push({
            path: el.dataset.path,
            name: basename(el.dataset.path),
            preview: previewCache.get(el.dataset.path) !== "ERR" ? previewCache.get(el.dataset.path) : undefined,
          });
        }
        if (genKind === "video") videoAttachMode = "refs";
        previewModal = null;
        activeTab = "generate";
        showToast("ok", "已添加到参考图");
        render();
      } else if (act === "use-project" && el.dataset.id) {
        form.project = el.dataset.id;
        showAdvanced = true;
        activeTab = "generate";
        showToast("ok", "已选中目标项目");
        render();
      } else if (act === "prefill-upscale" && el.dataset.id) {
        genKind = (el.dataset.kind as GenKind) || "video_upscale";
        form.media_id = el.dataset.id;
        form.scale = genKind === "image_upscale" ? "2k" : "1080p";
        activeTab = "generate";
        render();
      } else if (act === "prefill-edit" && el.dataset.src) {
        genKind = "video_edit";
        form.source = el.dataset.src;
        form.model = "omni-1.2";
        activeTab = "generate";
        render();
      } else if (act === "download-media" && el.dataset.id) {
        showToast("busy", `正在 0 积分补下载 ${el.dataset.id}…`);
        const res = await callTool<{ ok: boolean }>("gflow_download_media", { media_id: el.dataset.id });
        if (res?.ok) {
          showToast("ok", "已恢复下载到本地");
          await loadCatalog("videos", catalogSearch);
        }
      } else if (act === "attach-context" && el.dataset.text && canUpdateContext) {
        await app.updateModelContext({
          content: [{ type: "text", text: `Google Flow asset: ${el.dataset.text}` }],
        });
        showToast("ok", "已引用到下一条对话");
      } else if (act === "cancel-job" && el.dataset.id) {
        await callTool("gflow_cancel_job", { job_id: el.dataset.id });
        showToast("ok", "已请求中止任务");
        await pollJobsSilently();
      } else if (act === "poll-jobs") {
        await pollJobsSilently();
      } else if (act === "run-doctor") {
        showToast("busy", "正在运行健康诊断…");
        const res = await callTool<{ ok: boolean; doctor?: Record<string, unknown> }>("gflow_doctor", {});
        clearToast();
        if (res?.doctor) doctorData = res.doctor;
        render();
      }
    });
  });
}

app.ontoolinput = () => {
  if (!state) render();
};

app.ontoolresult = (result) => {
  const sc = (result as { structuredContent?: StudioState }).structuredContent;
  if (sc && (sc.bridge || sc.cli)) {
    if (sc.initial_tab && ["generate", "catalog", "jobs", "settings"].includes(sc.initial_tab)) {
      activeTab = sc.initial_tab as TabId;
    }
    applyState(sc, true);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot(): Promise<void> {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  canSendMessage = Boolean(caps?.message);
  canUpdateContext = Boolean(caps?.updateModelContext);

  if (!state) {
    const initial = await callTool<StudioState>("app_get_state", {});
    if (initial) applyState(initial, true);
  }
}

void boot();
