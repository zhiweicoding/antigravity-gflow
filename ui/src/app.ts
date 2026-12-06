import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import type { JobRecord, MediaItem, ProjectItem, StudioState } from "./types";

type FeedKind = "all" | "videos" | "images" | "projects" | "errors";
type ViewMode = "grid" | "stream";
type GenKind = "video" | "image" | "video_edit" | "video_extend" | "video_upscale" | "image_upscale";
type DockGroup = "video" | "image" | "video_edit" | "video_extend" | "upscale";
type VideoAttachMode = "frames" | "refs";
type DrawerKind = null | "chrome" | "jobs" | "settings";
type PopoverKind = null | "model" | "aspect" | "duration" | "more";

interface AttachedMedia {
  path: string;
  name: string;
  preview?: string;
}

interface CinemaState {
  item: MediaItem;
  isVideo: boolean;
  blobUrl: string;
  loadingPct: number;
  loading: boolean;
  loadError: string;
  extracting: boolean;
}

const app = new App({ name: "Google Flow Studio", version: "0.4.0" }, {});

let state: StudioState | null = null;
let feedKind: FeedKind = "all";
let viewMode: ViewMode = "grid";
let genKind: GenKind = "video";
let videoAttachMode: VideoAttachMode = "frames";
let dockCollapsed = false;
let openPopover: PopoverKind = null;
let activeDrawer: DrawerKind = null;
let chromeBannerDismissed = false;
let themeMode: "light" | "dark" = "light";
let userOverrodeTheme = false;

let catalogSearch = "";
let catalogItems: (MediaItem | ProjectItem)[] = [];
let catalogLoadedKind: FeedKind | null = null;

let doctorData: Record<string, unknown> | null = null;
let probeResult: Record<string, unknown> | null = null;
let cinema: CinemaState | null = null;

let pollTimer: number | null = null;
let connectPollTimer: number | null = null;
let toastTimer: number | null = null;
let copiedKey = "";
let copiedTimer: number | null = null;
let canUpdateContext = false;

let toast: { kind: "ok" | "busy" | "error"; text: string } | null = null;
let errorBanner = "";

// Lazy thumbnail cache (local_path -> data_uri or "ERR")
const previewCache = new Map<string, string>();
const previewInFlight = new Set<string>();

// LRU in-memory Blob URL cache for smooth instant video replay
const videoBlobCache = new Map<string, string>();
const MAX_CACHED_VIDEOS = 5;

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
  source_preview: "",
  media_id: "",
  upscale_preview: "",
  scale: "1080p",
  project: "",
  project_name: "",
  out_file: "",
  max_credits: "100",
};

let starterCursor = 0;

// ==================== Crisp Inline SVG Icons ====================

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
  video: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3Z"/></svg>`,
  image: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>`,
  playFill: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>`,
  playSm: `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>`,
  spark: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>`,
  plus: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  swap: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 6h18"/><path d="m7 22-4-4 4-4"/><path d="M21 18H3"/></svg>`,
  search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  grid: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>`,
  stream: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><rect x="4" y="10" width="16" height="10" rx="2"/></svg>`,
  settings: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  queue: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>`,
  moon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  sun: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
  chevron: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  chevronUp: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`,
  close: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  copy: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  check: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  folder: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  sliders: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="var(--surface)"/><circle cx="15" cy="12" r="2" fill="var(--surface)"/><circle cx="11" cy="18" r="2" fill="var(--surface)"/></svg>`,
  camera: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
  external: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  expand: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
  wand: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8 19 13"/><path d="M15 9h.01"/><path d="M17.8 6.2 19 5"/><path d="m3 21 9-9"/><path d="M12.2 6.2 11 5"/></svg>`,
};

const STARTER_PROMPTS: Record<"video" | "image", Array<{ label: string; prompt: string }>> = {
  video: [
    {
      label: "雨夜霓虹街景",
      prompt: "雨夜东京小巷，镜头缓慢前推，湿润石板路倒映暖橙与青蓝霓虹灯光，行人撑着透明雨伞走过，电影感 35mm 胶片质感，自然环境雨声。",
    },
    {
      label: "极简产品特写",
      prompt: "极简摄影棚，磨砂钛金属咖啡手冲壶置于岩石台面，细腻热气缓缓升起，柔光灯从侧上方扫过金属边缘，慢动作环绕运镜。",
    },
    {
      label: "晨雾峡湾航拍",
      prompt: "清晨薄雾笼罩的北欧峡湾，无人机低空平稳掠过镜面般深蓝湖水，金色朝阳穿透云层洒在松林与雪峰上，自然纪录片光影。",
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
      prompt: "悬浮在清澈水波纹上的透明玻璃香水瓶，清晨逆光穿透瓶身折射细腻焦散光斑，干净高级商业广告摄影。",
    },
  ],
};

// ==================== Helpers ====================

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

function isVideoPath(path?: string | null): boolean {
  return /\.(mp4|mov|webm|m4v)$/i.test(path || "");
}

function isImagePath(path?: string | null): boolean {
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(path || "");
}

function isMediaVideo(m: MediaItem): boolean {
  if (m.media_type === "video") return true;
  if (m.media_type === "image") return false;
  if (typeof m.duration === "number" && m.duration > 0) return true;
  if (m.local_path && isVideoPath(m.local_path)) return true;
  if (m.local_path && isImagePath(m.local_path)) return false;
  return feedKind === "videos";
}

function normalizeAspectTag(raw?: string | null): string {
  const v = String(raw || "").toLowerCase();
  if (!v) return "";
  if (v.includes("portrait") || v === "9:16") return "9:16";
  if (v.includes("landscape") || v === "16:9") return "16:9";
  if (v.includes("square") || v === "1:1") return "1:1";
  if (v === "4:3" || v === "3:4") return v;
  return raw || "";
}

function aspectClass(raw?: string | null): "portrait" | "landscape" | "square" {
  const tag = normalizeAspectTag(raw);
  if (tag === "16:9" || tag === "4:3") return "landscape";
  if (tag === "1:1") return "square";
  return "portrait";
}

function aspectIconHtml(ratio: string): string {
  const cls =
    ratio === "16:9"
      ? "r-16-9"
      : ratio === "1:1"
        ? "r-1-1"
        : ratio === "4:3"
          ? "r-4-3"
          : ratio === "3:4"
            ? "r-3-4"
            : "r-9-16";
  return `<span class="aspect-ico ${cls}" aria-hidden="true"></span>`;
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

function shortModelName(raw?: string | null): string {
  if (!raw) return "Flow";
  const map: Record<string, string> = {
    omni_1_2_flash: "Omni 1.2 Flash",
    "omni-1.2-flash": "Omni 1.2 Flash",
    omni_1_2: "Omni 1.2",
    "omni-1.2": "Omni 1.2",
    omni_flash: "Omni Flash",
    "omni-flash": "Omni Flash",
    veo_3_1_lite: "Veo 3.1 Lite",
    "veo-lite": "Veo 3.1 Lite",
    veo_3_1_lite_lower_priority: "Veo 3.1 Lite LP",
    "veo-lite-lp": "Veo 3.1 Lite LP",
    veo_3_1_fast: "Veo 3.1 Fast",
    "veo-fast": "Veo 3.1 Fast",
    veo_3_1_quality: "Veo 3.1 Quality",
    "veo-quality": "Veo 3.1 Quality",
    NARWHAL: "Nano Banana 2.1",
    "nano2.1": "Nano Banana 2.1",
    GEM_PIX_2: "Nano Pro",
    "nano-pro": "Nano Pro",
    HARBOR_SEAL: "Nano 2 Lite",
    "nano2-lite": "Nano 2 Lite",
    IMAGEN_3_5: "Imagen 4",
    imagen4: "Imagen 4",
  };
  return map[raw] || raw;
}

function normalizeModelForForm(raw?: string | null, isImg = false): string {
  if (!raw) return isImg ? "nano2.1" : "omni-1.2-flash";
  const map: Record<string, string> = {
    omni_1_2_flash: "omni-1.2-flash",
    omni_1_2: "omni-1.2",
    omni_flash: "omni-flash",
    veo_3_1_lite: "veo-lite",
    veo_3_1_lite_lower_priority: "veo-lite-lp",
    veo_3_1_fast: "veo-fast",
    veo_3_1_quality: "veo-quality",
    NARWHAL: "nano2.1",
    GEM_PIX_2: "nano-pro",
    HARBOR_SEAL: "nano2-lite",
    IMAGEN_3_5: "imagen4",
  };
  return map[raw] || raw;
}

function dockGroupOf(kind: GenKind): DockGroup {
  if (kind === "video_upscale" || kind === "image_upscale") return "upscale";
  return kind;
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

function getRefCap(): number {
  if (genKind === "image") {
    const m = (state?.models?.image?.models || []).find((x) => x.name === form.model || (x.aliases || []).includes(form.model));
    return m?.ref_cap ?? 10;
  }
  const m = (state?.models?.video?.models || []).find((x) => x.name === form.model || (x.aliases || []).includes(form.model));
  return m?.ref_cap ?? 7;
}

function applyTheme(next: "light" | "dark", persist = false): void {
  themeMode = next;
  document.documentElement.dataset.theme = next;
  if (persist) {
    userOverrodeTheme = true;
    try {
      window.localStorage.setItem("gflow-studio-theme", next);
    } catch {
      // ignore sandboxed storage
    }
  }
}

function loadSavedTheme(): void {
  try {
    const saved = window.localStorage.getItem("gflow-studio-theme");
    if (saved === "dark" || saved === "light") {
      applyTheme(saved, false);
      userOverrodeTheme = true;
    }
  } catch {
    // ignore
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

function mergedAllMedia(s: StudioState): MediaItem[] {
  const vids = (s.recent_videos || []).map((v) => ({ ...v, media_type: "video" as const }));
  const imgs = (s.recent_images || []).map((i) => ({ ...i, media_type: "image" as const }));
  const combined = [...vids, ...imgs];
  combined.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  return combined;
}

function applyState(next: StudioState, resetDefaults = false): void {
  state = next;
  if (next.notice) {
    showToast("ok", next.notice);
  }
  if (resetDefaults && next.settings) {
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
    if (feedKind === "all") catalogItems = mergedAllMedia(next);
    else if (feedKind === "videos") catalogItems = (next.recent_videos || []).map((v) => ({ ...v, media_type: "video" as const }));
    else if (feedKind === "images") catalogItems = (next.recent_images || []).map((i) => ({ ...i, media_type: "image" as const }));
    else if (feedKind === "projects") catalogItems = next.projects || [];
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

// ==================== MCP Tool Calls ====================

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
  if (!state || cinema) return;
  const res = await callTool<StudioState>("app_get_state", {}, true);
  if (res?.ok && res.bridge?.connected && !state.bridge?.connected) {
    showToast("ok", "Chrome 扩展已连接，后台静默引擎就绪");
    applyState(res, false);
  }
}

async function pollJobsSilently(): Promise<void> {
  if (!state) return;
  const res = await callTool<{ ok: boolean; jobs?: JobRecord[] }>("gflow_job_status", {}, true);
  if (!res?.ok || !res.jobs) return;
  const prevRunning = state.jobs.filter((j) => j.status === "running").length;
  state.jobs = res.jobs;
  const nowRunning = res.jobs.filter((j) => j.status === "running").length;
  if (prevRunning > 0 && nowRunning === 0) {
    const latest = res.jobs[0];
    if (latest?.status === "succeeded") {
      showToast("ok", "生成完成，已自动同步到画廊");
      await refreshState({ silent: true });
      return;
    }
    if (latest?.status === "failed") {
      showToast("error", `任务失败：${latest.error || "请查看任务日志"}`, 5000);
    }
  }
  syncPolling();
  if (!cinema) render();
}

async function refreshState(opts?: { refreshCredits?: boolean; probeAuth?: boolean; silent?: boolean }): Promise<void> {
  if (!opts?.silent) {
    showToast("busy", opts?.refreshCredits ? "正在查询最新积分…" : "正在刷新画廊…");
  }
  errorBanner = "";
  const next = await callTool<StudioState>("app_get_state", {
    refresh_credits: Boolean(opts?.refreshCredits),
    probe_auth: Boolean(opts?.probeAuth),
  });
  if (!opts?.silent) clearToast();
  if (next?.ok) {
    if (catalogLoadedKind === null || feedKind === "all" || feedKind === "videos" || feedKind === "images") {
      catalogLoadedKind = null;
    }
    applyState(next, !state);
    if (opts?.refreshCredits) {
      if (next.credits?.ok) {
        showToast("ok", `当前积分：${next.credits.balance ?? "已更新"}`);
      } else if (next.credits?.error) {
        showToast("error", next.credits.error, 5500);
      }
    }
  }
}

async function loadFeed(kind: FeedKind, search = catalogSearch): Promise<void> {
  feedKind = kind;
  catalogSearch = search;
  catalogLoadedKind = kind;
  if (!search.trim() && state) {
    if (kind === "all") {
      catalogItems = mergedAllMedia(state);
      render();
      return;
    }
    if (kind === "projects") {
      catalogItems = state.projects || [];
      render();
      return;
    }
  }
  showToast("busy", "正在加载素材…");
  const res = await callTool<{ ok: boolean; items?: (MediaItem | ProjectItem)[] }>("gflow_list_catalog", {
    kind,
    limit: 50,
    search,
  });
  clearToast();
  if (res?.ok && res.items) {
    catalogItems = res.items;
  }
  render();
}

// ==================== Media Upload, Thumbnails, Video Playback & Frame Extraction ====================

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取本地文件失败"));
    reader.readAsDataURL(file);
  });
}

async function uploadFilesToTarget(
  files: FileList | File[],
  target: "initial" | "end" | "refs" | "source",
): Promise<void> {
  const list = Array.from(files || []);
  if (!list.length) return;
  const maxRef = getRefCap();

  for (const file of list) {
    if (file.size > 25 * 1024 * 1024) {
      showToast("error", `${file.name} 超过 25 MB 上限`, 4000);
      continue;
    }
    showToast("busy", `正在导入 ${file.name}…`);
    let dataUrl = "";
    try {
      dataUrl = await fileToDataUrl(file);
    } catch {
      showToast("error", `无法读取 ${file.name}`);
      continue;
    }
    const res = await callTool<{ ok: boolean; local_path: string; filename: string }>("app_upload_input_file", {
      filename: file.name || "pasted.png",
      data_base64: dataUrl,
    });
    if (res?.ok && res.local_path) {
      const isImg = isImagePath(res.filename) || file.type.startsWith("image/");
      if (isImg) previewCache.set(res.local_path, dataUrl);
      const media: AttachedMedia = {
        path: res.local_path,
        name: res.filename || file.name,
        preview: isImg ? dataUrl : undefined,
      };
      if (target === "initial") {
        form.initial_frame = media;
        genKind = "video";
        videoAttachMode = "frames";
      } else if (target === "end") {
        form.end_frame = media;
        genKind = "video";
        videoAttachMode = "frames";
      } else if (target === "source") {
        form.source = res.local_path;
        form.source_name = media.name;
        form.source_preview = "";
        if (!isImg) {
          void callTool<{ ok: boolean; data_uri: string }>("app_get_media_preview", { local_path: res.local_path }, true).then((p) => {
            if (p?.ok && p.data_uri) {
              previewCache.set(res.local_path, p.data_uri);
              form.source_preview = p.data_uri;
              render();
            }
          });
        }
      } else {
        if (form.refs.length >= maxRef) {
          showToast("error", `当前模型最多支持 ${maxRef} 张参考图`);
          break;
        }
        if (!form.refs.some((r) => r.path === media.path)) {
          form.refs.push(media);
        }
        if (genKind === "video") videoAttachMode = "refs";
      }
      dockCollapsed = false;
      showToast("ok", `已添加 ${media.name}`);
      render();
    }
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
        });
      } else {
        previewCache.set(p, "ERR");
      }
      // Continue loading remaining visible cards smoothly
      const rootEl = document.getElementById("root");
      if (rootEl) scheduleLazyThumbnails(rootEl);
    });
  }
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = window.atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function cacheVideoBlobUrl(path: string, url: string): void {
  if (videoBlobCache.has(path)) {
    videoBlobCache.delete(path);
  }
  videoBlobCache.set(path, url);
  while (videoBlobCache.size > MAX_CACHED_VIDEOS) {
    const oldestKey = videoBlobCache.keys().next().value;
    if (!oldestKey) break;
    const oldUrl = videoBlobCache.get(oldestKey);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    videoBlobCache.delete(oldestKey);
  }
}

async function openMediaLightbox(item: MediaItem): Promise<void> {
  const isVid = isMediaVideo(item);
  openPopover = null;
  const p = item.local_path || "";
  const cachedBlob = isVid && p ? videoBlobCache.get(p) || "" : "";

  cinema = {
    item,
    isVideo: isVid,
    blobUrl: cachedBlob,
    loadingPct: cachedBlob ? 100 : 0,
    loading: Boolean(isVid && item.local_exists && p && !cachedBlob),
    loadError: "",
    extracting: false,
  };
  render();

  if (!p || !item.local_exists) return;

  if (!isVid) {
    if (!previewCache.get(p) || previewCache.get(p) === "ERR") {
      const res = await callTool<{ ok: boolean; data_uri: string }>("app_get_media_preview", { local_path: p }, true);
      if (res?.ok && res.data_uri) {
        previewCache.set(p, res.data_uri);
        if (cinema && cinema.item.local_path === p) render();
      }
    }
    return;
  }

  if (cachedBlob) return;

  // Stream video chunks cleanly into a local Blob URL
  const parts: BlobPart[] = [];
  let offset = 0;
  let mime = "video/mp4";
  const chunkSize = 2 * 1024 * 1024;
  while (true) {
    if (!cinema || cinema.item.local_path !== p) return; // modal closed
    const res = await callTool<{
      ok: boolean;
      mime?: string;
      total_bytes?: number;
      next_offset?: number;
      done?: boolean;
      data_base64?: string;
      error?: string;
    }>("app_get_video_chunk", { local_path: p, offset, length: chunkSize }, true);

    if (!cinema || cinema.item.local_path !== p) return;
    if (!res?.ok || !res.data_base64) {
      cinema.loading = false;
      cinema.loadError = res?.error || "视频加载失败，请点击下方“系统播放器”播放";
      render();
      return;
    }
    if (res.mime) mime = res.mime;
    const bytes = decodeBase64ToBytes(res.data_base64);
    parts.push(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const total = res.total_bytes || 1;
    offset = res.next_offset || offset + bytes.length;
    cinema.loadingPct = Math.min(99, Math.round((offset / total) * 100));

    const pill = document.getElementById("cinema-load-label");
    if (pill) pill.textContent = `加载视频 ${cinema.loadingPct}%…`;

    if (res.done) break;
  }

  const blob = new Blob(parts, { type: mime });
  const blobUrl = URL.createObjectURL(blob);
  cacheVideoBlobUrl(p, blobUrl);

  if (cinema && cinema.item.local_path === p) {
    cinema.blobUrl = blobUrl;
    cinema.loading = false;
    cinema.loadingPct = 100;
    render();
  }
}

async function extractVideoFrameAndAssign(
  videoPath: string,
  mode: "first" | "last" | "timestamp",
  slot: "initial" | "end" | "refs",
  timestampSec?: number,
): Promise<void> {
  if (!videoPath) return;
  const label = mode === "last" ? "尾帧" : mode === "first" ? "首帧" : `${(timestampSec ?? 0).toFixed(1)}s 帧`;
  showToast("busy", `正在精准提取${label}…`);
  if (cinema) {
    cinema.extracting = true;
  }
  const res = await callTool<{
    ok: boolean;
    local_path: string;
    filename: string;
    preview_data_uri?: string;
  }>("app_extract_video_frame", {
    local_path: videoPath,
    mode,
    timestamp_sec: mode === "timestamp" ? timestampSec ?? 0 : undefined,
  });
  if (cinema) {
    cinema.extracting = false;
  }
  clearToast();
  if (!res?.ok || !res.local_path) return;

  if (res.preview_data_uri) {
    previewCache.set(res.local_path, res.preview_data_uri);
  }
  const attached: AttachedMedia = {
    path: res.local_path,
    name: res.filename || `${label}.png`,
    preview: res.preview_data_uri || undefined,
  };

  if (slot === "initial") {
    genKind = "video";
    videoAttachMode = "frames";
    form.initial_frame = attached;
  } else if (slot === "end") {
    genKind = "video";
    videoAttachMode = "frames";
    form.end_frame = attached;
  } else {
    if (genKind !== "image" && genKind !== "video") genKind = "video";
    if (genKind === "video") videoAttachMode = "refs";
    if (!form.refs.some((r) => r.path === attached.path)) {
      form.refs.push(attached);
    }
  }

  cinema = null;
  dockCollapsed = false;
  showToast("ok", `已将${label}填入${slot === "initial" ? "首帧" : slot === "end" ? "尾帧" : "参考图"}，输入动作即可续拍`);
  render();
  window.setTimeout(() => {
    const ta = document.getElementById("prompt-input") as HTMLTextAreaElement | null;
    ta?.focus();
  }, 40);
}

function reuseItemSettings(m: MediaItem): void {
  const isVid = isMediaVideo(m);
  genKind = isVid ? "video" : "image";
  form.prompt = m.prompt || m.prompt_preview || "";
  if (m.model) {
    form.model = normalizeModelForForm(m.model, !isVid);
  }
  const asp = normalizeAspectTag(m.aspect);
  if (asp) form.aspect = asp;
  if (isVid && typeof m.duration === "number" && m.duration > 0) {
    form.duration = String(Math.round(m.duration));
  }
  cinema = null;
  dockCollapsed = false;
  showToast("ok", "已复刻提示词与参数到创作框");
  render();
  window.setTimeout(() => {
    const ta = document.getElementById("prompt-input") as HTMLTextAreaElement | null;
    ta?.focus();
  }, 40);
}

// ==================== Generation Submit & Utilities ====================

async function submitGeneration(): Promise<void> {
  errorBanner = "";
  openPopover = null;
  const args: Record<string, unknown> = {
    kind: genKind,
    engine: state?.settings.engine || "auto",
  };

  if (genKind === "image") {
    if (!form.prompt.trim()) {
      showToast("error", "请先输入画面描述");
      return;
    }
    args.prompt = form.prompt.trim();
    args.model = form.model || state?.settings.default_image_model || "nano2.1";
    args.aspect = form.aspect || "9:16";
    args.count = Number(form.count || 1);
    if (form.refs.length) args.refs = form.refs.map((r) => r.path);
  } else if (genKind === "video") {
    if (!form.prompt.trim()) {
      showToast("error", "请先输入镜头动作与场景描述");
      return;
    }
    args.prompt = form.prompt.trim();
    args.model = form.model || state?.settings.default_video_model || "omni-1.2-flash";
    args.aspect = form.aspect || "9:16";
    args.duration = Number(form.duration || 8);
    args.resolution = form.resolution || "720p";
    args.count = Number(form.count || 1);
    if (videoAttachMode === "frames") {
      if (form.initial_frame) args.initial_frame = form.initial_frame.path;
      if (form.end_frame) {
        if (!form.initial_frame) {
          showToast("error", "设置尾帧时需要先放入首帧图片");
          return;
        }
        args.end_frame = form.end_frame.path;
      }
    } else if (form.refs.length) {
      args.refs = form.refs.map((r) => r.path);
    }
  } else if (genKind === "video_edit" || genKind === "video_extend") {
    if (!form.source.trim()) {
      showToast("error", "请先拖入源视频，或点击画廊任意视频的“编辑 / 续写”");
      return;
    }
    if (!form.prompt.trim()) {
      showToast("error", genKind === "video_edit" ? "请描述要对视频做的修改" : "请描述接下来要续写的镜头内容");
      return;
    }
    args.source = form.source.trim();
    args.prompt = form.prompt.trim();
    if (genKind === "video_edit") {
      args.model = form.model || "omni-1.2-flash";
      if (form.aspect) args.aspect = form.aspect;
      if (form.resolution) args.resolution = form.resolution;
      if (form.refs.length) args.refs = form.refs.map((r) => r.path);
    } else {
      args.duration = Number(form.duration || 8);
    }
  } else if (genKind === "video_upscale" || genKind === "image_upscale") {
    if (!form.media_id.trim()) {
      showToast("error", "请点击画廊素材的“超分”，或粘贴 Media ID");
      return;
    }
    args.media_id = form.media_id.trim();
    args.scale = form.scale || (genKind === "video_upscale" ? "1080p" : "2k");
  }

  if (form.project.trim()) args.project = form.project.trim();
  if (form.project_name.trim()) args.project_name = form.project_name.trim();
  if (form.out_file.trim()) args.out_file = form.out_file.trim();
  if (form.max_credits.trim()) args.max_credits = Number(form.max_credits);

  const isExt = state?.settings.engine === "chrome_ext";
  showToast("busy", isExt && (genKind === "image" || genKind === "video") ? "正在派发到 Chrome 后台执行…" : "正在启动生成任务…");
  const res = await callTool<{ ok: boolean; job?: JobRecord }>("gflow_run_generation", args);
  clearToast();
  if (res?.ok && res.job && state) {
    state.jobs = [res.job, ...state.jobs.filter((j) => j.id !== res.job!.id)];
    showToast("ok", `已开始生成 [${res.job.id}]，画廊顶部实时展示进度`);
    syncPolling();
    render();
    const scrollEl = document.getElementById("canvas-scroll");
    if (scrollEl) scrollEl.scrollTo({ top: 0, behavior: "smooth" });
  }
}

async function openFolderOrFile(target: "extension" | "output" | "file_parent" | "file", filePath = ""): Promise<void> {
  const res = await callTool<{ ok: boolean; path?: string }>("app_open_folder", {
    target,
    file_path: filePath,
  });
  if (res?.ok) {
    showToast("ok", target === "file" ? "已调用系统播放器打开" : "已在系统文件夹中打开");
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

function findMediaItemByKey(key: string): MediaItem | undefined {
  const searchPool: MediaItem[] = [];
  for (const row of catalogItems) {
    if ("media_id" in row || "local_path" in row) searchPool.push(row as MediaItem);
  }
  if (state) {
    searchPool.push(...(state.recent_videos || []), ...(state.recent_images || []));
  }
  return searchPool.find((m) => (m.media_id && m.media_id === key) || (m.local_path && m.local_path === key));
}

// ==================== Render: Topbar ====================

function renderTopbar(s: StudioState): string {
  const isExt = s.settings.engine === "chrome_ext";
  const connected = Boolean(s.bridge?.connected);
  const runningCount = (s.jobs || []).filter((j) => j.status === "running").length;
  const creditVal = s.credits?.balance;

  const navTabs: Array<{ id: FeedKind; label: string }> = [
    { id: "all", label: "全部作品" },
    { id: "videos", label: "视频" },
    { id: "images", label: "图片" },
    { id: "projects", label: "项目" },
    { id: "errors", label: "失败" },
  ];

  return `
    <header class="topbar">
      <div class="topbar-left">
        <div class="brand">
          ${BRAND_SVG}
          <span class="brand-name">Google Flow Studio</span>
        </div>
        <nav class="nav-pills" aria-label="作品筛选">
          ${navTabs
            .map(
              (t) =>
                `<button type="button" class="nav-pill ${feedKind === t.id ? "active" : ""}" data-action="set-feed" data-value="${t.id}">${t.label}</button>`,
            )
            .join("")}
        </nav>
      </div>

      <div class="topbar-right">
        <div class="search-inline">
          ${ICO.search}
          <input type="text" id="canvas-search-input" value="${esc(catalogSearch)}" placeholder="搜索提示词 / 模型…" />
          ${catalogSearch ? `<button type="button" class="search-clear" data-action="clear-search" title="清空">×</button>` : ""}
        </div>

        <div class="view-toggle" title="切换画廊网格 / 即梦对话流">
          <button type="button" class="view-btn ${viewMode === "grid" ? "active" : ""}" data-action="set-view" data-value="grid" title="画廊网格">${ICO.grid}</button>
          <button type="button" class="view-btn ${viewMode === "stream" ? "active" : ""}" data-action="set-view" data-value="stream" title="即梦对话流">${ICO.stream}</button>
        </div>

        <button type="button" class="status-btn ${isExt ? (connected ? "ok" : "warn") : ""}" data-action="open-drawer" data-value="chrome" title="管理 Chrome 后台桥接">
          <span class="status-dot"></span>
          <span>${isExt ? (connected ? "Chrome 就绪" : "配对 Chrome") : "CLI 引擎"}</span>
        </button>

        <button type="button" class="status-btn credits-pill" data-action="refresh-credits" title="点击查询最新积分">
          <span>${creditVal != null ? `${creditVal} 积分` : "查积分"}</span>
        </button>

        <button type="button" class="icon-btn" data-action="toggle-theme" title="切换明亮画廊 / 即梦暗黑影院">
          ${themeMode === "dark" ? ICO.sun : ICO.moon}
        </button>

        <button type="button" class="icon-btn ${activeDrawer === "jobs" ? "active" : ""}" data-action="open-drawer" data-value="jobs" title="任务队列与诊断">
          ${ICO.queue}
          ${runningCount > 0 ? `<span class="icon-badge">${runningCount}</span>` : ""}
        </button>

        <button type="button" class="icon-btn ${activeDrawer === "settings" ? "active" : ""}" data-action="open-drawer" data-value="settings" title="偏好设置">
          ${ICO.settings}
        </button>

        <button type="button" class="icon-btn" data-action="refresh" title="刷新作品列表">${ICO.refresh}</button>
      </div>
    </header>
  `;
}

// ==================== Render: Active Running Jobs ====================

function renderActiveJobsStrip(jobs: JobRecord[]): string {
  const running = jobs.filter((j) => j.status === "running");
  if (!running.length) return "";

  const stageIdxMap: Record<string, number> = {
    dispatching: 0,
    configuring: 1,
    submitting: 1,
    generating: 2,
    downloading: 3,
    done: 4,
  };
  const stepNames = ["派发", "配置", "渲染中", "保存"];

  return `
    <section class="active-jobs-strip ${viewMode === "stream" ? "stream-aligned" : ""}" aria-label="正在生成">
      ${running
        .map((j) => {
          const idx = stageIdxMap[j.stage || "generating"] ?? 2;
          const pct = Math.min(96, Math.max(15, (idx + 1) * 23));
          return `
            <div class="live-job-card">
              <div class="live-job-stage">
                <div class="boot-spinner" style="border-color:rgba(255,255,255,0.25);border-top-color:#fff;width:22px;height:22px"></div>
                <span>${j.elapsed_seconds != null ? `${j.elapsed_seconds}s` : "生成中"}</span>
              </div>
              <div class="live-job-body">
                <div class="live-job-head">
                  <div class="live-job-title">${esc(j.summary)}</div>
                  <button type="button" class="btn sm danger" data-action="cancel-job" data-id="${esc(j.id)}">中止</button>
                </div>
                <div class="live-job-meta">
                  <span>${j.engine === "chrome_ext" ? "Chrome 后台静默" : "gflow CLI"}</span>
                  ${j.quoted_credits != null ? `<span>· 预估 ${j.quoted_credits} 积分</span>` : ""}
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                <div class="stage-steps">
                  ${stepNames.map((n, i) => `<span class="${i < idx ? "done" : i === idx ? "active" : ""}">${n}</span>`).join("")}
                </div>
              </div>
            </div>
          `;
        })
        .join("")}
    </section>
  `;
}

// ==================== Render: Gallery Grid & Stream Feed ====================

function renderMediaThumb(m: MediaItem, isVid: boolean): string {
  const cached = m.local_path ? previewCache.get(m.local_path) : undefined;
  if (m.local_exists && m.local_path) {
    if (cached && cached !== "ERR") {
      return `<img src="${cached}" alt="${esc(m.prompt_preview || "Flow 作品")}" />`;
    }
    return `<img class="pending" data-preview-path="${esc(m.local_path)}" alt="${esc(m.prompt_preview || "Flow 作品")}" />`;
  }
  return `
    <div class="g-placeholder">
      ${isVid ? ICO.video : ICO.image}
      <span>${isVid ? `${m.duration ? `${Math.round(m.duration)}s ` : ""}云端视频` : "仅云端记录"}</span>
    </div>
  `;
}

function renderGalleryGrid(items: MediaItem[]): string {
  return `
    <div class="gallery-grid">
      ${items
        .map((m) => {
          const isVid = isMediaVideo(m);
          const itemKey = m.media_id || m.local_path || "";
          const aspTag = normalizeAspectTag(m.aspect);
          const isLand = aspectClass(m.aspect) === "landscape";
          const title = (m.prompt_preview || m.prompt || basename(m.local_path || "") || "无提示词记录").trim();
          const durLabel = isVid && m.duration ? `${Math.round(m.duration)}s` : "";

          return `
            <article class="g-card">
              <div class="g-stage ${isLand ? "is-landscape" : ""}" data-action="open-cinema" data-key="${esc(itemKey)}">
                ${renderMediaThumb(m, isVid)}
                ${
                  isVid
                    ? `<div class="g-play-pill">${ICO.playSm}<span>${durLabel || "视频"}</span></div>`
                    : ""
                }
                <div class="g-center-play">
                  <div class="play-orb">${isVid ? ICO.playFill : ICO.expand}</div>
                </div>
                <div class="g-hover-actions" data-stop-card="1">
                  ${
                    isVid && m.local_exists && m.local_path
                      ? `
                        <button type="button" class="g-act primary" data-action="extract-last-frame" data-path="${esc(m.local_path)}" title="提取尾帧作为首帧续拍">尾帧续拍</button>
                        <button type="button" class="g-act" data-action="prefill-edit" data-key="${esc(itemKey)}">编辑</button>
                        <button type="button" class="g-act" data-action="reuse-item" data-key="${esc(itemKey)}">做同款</button>
                      `
                      : isVid && m.media_id && !m.local_exists
                        ? `
                          <button type="button" class="g-act primary" data-action="download-media" data-id="${esc(m.media_id)}">0积分补下</button>
                          <button type="button" class="g-act" data-action="reuse-item" data-key="${esc(itemKey)}">做同款</button>
                        `
                        : m.local_exists && m.local_path
                          ? `
                            <button type="button" class="g-act primary" data-action="use-init-frame" data-path="${esc(m.local_path)}">作首帧</button>
                            <button type="button" class="g-act" data-action="use-end-frame" data-path="${esc(m.local_path)}">作尾帧</button>
                            <button type="button" class="g-act" data-action="add-ref" data-path="${esc(m.local_path)}">参考图</button>
                          `
                          : `<button type="button" class="g-act" data-action="reuse-item" data-key="${esc(itemKey)}">做同款</button>`
                  }
                </div>
              </div>
              <div class="g-foot">
                <div class="g-caption" title="${esc(m.prompt || title)}">${esc(title)}</div>
                <div class="g-meta">
                  <span class="g-meta-left">${esc(shortModelName(m.model))}${aspTag ? ` · ${esc(aspTag)}` : ""}</span>
                  <span class="g-meta-time">${shortTime(m.created_at)}</span>
                </div>
              </div>
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderStreamFeed(items: MediaItem[]): string {
  return `
    <div class="stream-list">
      ${items
        .map((m) => {
          const isVid = isMediaVideo(m);
          const itemKey = m.media_id || m.local_path || "";
          const aspTag = normalizeAspectTag(m.aspect);
          const aspCls = aspectClass(m.aspect);
          const title = (m.prompt || m.prompt_preview || basename(m.local_path || "") || "无提示词记录").trim();
          const durLabel = isVid && m.duration ? `${Math.round(m.duration)}s` : "";

          return `
            <article class="stream-item">
              <div class="stream-head">
                <div style="min-width:0;flex:1">
                  <div class="stream-prompt">${esc(title)}</div>
                  <div class="stream-meta">
                    ${esc(shortModelName(m.model))}${aspTag ? ` · ${esc(aspTag)}` : ""}${durLabel ? ` · ${durLabel}` : ""} · ${shortTime(m.created_at)}
                  </div>
                </div>
                <button type="button" class="btn sm ghost" data-action="reuse-item" data-key="${esc(itemKey)}">做同款</button>
              </div>
              <div class="stream-media-row">
                <div class="stream-thumb-wrap ${aspCls}" data-action="open-cinema" data-key="${esc(itemKey)}">
                  ${renderMediaThumb(m, isVid)}
                  ${isVid ? `<div class="g-play-pill">${ICO.playSm}<span>${durLabel || "播放"}</span></div>` : ""}
                  <div class="g-center-play"><div class="play-orb">${isVid ? ICO.playFill : ICO.expand}</div></div>
                </div>
                <div class="stream-actions">
                  ${
                    isVid && m.local_exists && m.local_path
                      ? `
                        <button type="button" class="btn sm primary" data-action="extract-last-frame" data-path="${esc(m.local_path)}">尾帧续拍</button>
                        <button type="button" class="btn sm" data-action="prefill-edit" data-key="${esc(itemKey)}">视频编辑</button>
                        <button type="button" class="btn sm" data-action="prefill-extend" data-key="${esc(itemKey)}">视频续写</button>
                      `
                      : ""
                  }
                  ${
                    !isVid && m.local_exists && m.local_path
                      ? `
                        <button type="button" class="btn sm primary" data-action="use-init-frame" data-path="${esc(m.local_path)}">设为首帧</button>
                        <button type="button" class="btn sm" data-action="use-end-frame" data-path="${esc(m.local_path)}">设为尾帧</button>
                        <button type="button" class="btn sm" data-action="add-ref" data-path="${esc(m.local_path)}">加参考图</button>
                      `
                      : ""
                  }
                  ${m.media_id ? `<button type="button" class="btn sm" data-action="prefill-upscale" data-key="${esc(itemKey)}">高清超分</button>` : ""}
                  ${m.local_exists && m.local_path ? `<button type="button" class="btn sm ghost" data-action="reveal-file" data-path="${esc(m.local_path)}">${ICO.folder} 访达</button>` : ""}
                </div>
              </div>
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderProjectsOrErrors(): string {
  if (!catalogItems.length) {
    return `<div class="empty-canvas"><h2 class="empty-title">${feedKind === "projects" ? "暂无 Flow 项目记录" : "暂无失败记录"}</h2></div>`;
  }
  if (feedKind === "projects") {
    return `
      <div class="project-grid">
        ${(catalogItems as ProjectItem[])
          .map(
            (p) => `
            <article class="simple-card">
              <div class="simple-card-title">${esc(p.title || "未命名项目")}</div>
              <div class="simple-card-sub">${p.video_count ?? 0} 个视频 · ${p.image_count ?? 0} 张图片 · ${shortTime(p.created_at)}</div>
              <div class="simple-card-sub">${esc(p.project_id)}</div>
              <div class="stream-actions">
                <button type="button" class="btn sm primary" data-action="use-project" data-id="${esc(p.project_id)}">在此项目创作</button>
                ${p.url ? `<button type="button" class="btn sm" data-action="open-url" data-url="${esc(p.url)}">${ICO.external} 打开</button>` : ""}
              </div>
            </article>
          `,
          )
          .join("")}
      </div>
    `;
  }

  return `
    <div class="project-grid">
      ${(catalogItems as MediaItem[])
        .map(
          (e) => `
          <article class="simple-card">
            <div class="simple-card-title">${esc(shortModelName(e.model))} · ${shortTime(e.created_at)}</div>
            <div class="simple-card-sub" style="color:var(--danger)">${esc(e.error || e.message || "生成失败")}</div>
            ${e.prompt_preview ? `<div class="simple-card-sub">${esc(e.prompt_preview)}</div>` : ""}
            ${e.prompt || e.prompt_preview ? `<div class="stream-actions"><button type="button" class="btn sm" data-action="reuse-item" data-key="${esc(e.media_id || e.local_path || "")}">重试此提示词</button></div>` : ""}
          </article>
        `,
        )
        .join("")}
    </div>
  `;
}

function renderEmptyCanvas(): string {
  const starters = STARTER_PROMPTS.video;
  return `
    <section class="empty-canvas">
      <h2 class="empty-title">在下方对话框开始你的第一个镜头</h2>
      <p class="empty-sub">直接输入画面描述、拖入首尾帧或参考图，生成的视频和图片会自动汇聚在这片画廊中，点击即可播放与抽帧续拍。</p>
      <div class="starter-grid">
        ${starters
          .map(
            (st, idx) => `
            <button type="button" class="starter-card" data-action="use-starter" data-index="${idx}">
              <strong>${esc(st.label)}</strong>
              <span>${esc(st.prompt)}</span>
            </button>
          `,
          )
          .join("")}
      </div>
    </section>
  `;
}

// ==================== Render: Floating Jimeng Bottom Creator Dock ====================

function renderDockSlots(): string {
  const group = dockGroupOf(genKind);

  if (group === "upscale") {
    const thumb = form.upscale_preview || (form.source ? previewCache.get(form.source) : "");
    return `
      <div class="dock-slots">
        <div class="frame-card ${thumb ? "filled" : ""}" style="cursor:default">
          ${thumb ? `<img src="${thumb}" alt="超分素材" /><span class="frame-label-overlay">目标</span>` : `${ICO.spark}<span>超分</span>`}
        </div>
      </div>
      <div class="upscale-inline">
        <input type="text" class="upscale-input" id="upscale-id-input" value="${esc(form.media_id)}" placeholder="点击画廊素材的“超分”，或粘贴 Media ID…" />
        <div class="pop-chip-row">
          ${(genKind === "video_upscale" ? ["1080p", "4k", "720p"] : ["2k", "4k"])
            .map(
              (sc) =>
                `<button type="button" class="pop-chip ${form.scale === sc ? "active" : ""}" data-action="set-scale" data-value="${sc}">${sc.toUpperCase()}</button>`,
            )
            .join("")}
        </div>
      </div>
    `;
  }

  if (group === "video_edit" || group === "video_extend") {
    const srcThumb = form.source_preview || (form.source ? previewCache.get(form.source) : "");
    return `
      <div class="dock-slots">
        <div class="frame-card ${form.source ? "filled" : ""}" data-drop-target="source" data-action="pick-file" data-target="source" title="点击或拖拽源视频到此处">
          ${
            srcThumb
              ? `<img src="${srcThumb}" alt="源视频" /><span class="frame-label-overlay">源视频</span>`
              : form.source
                ? `${ICO.video}<span style="padding:0 4px;font-size:11px;text-align:center;word-break:break-all">${esc(basename(form.source).slice(0, 10))}</span>`
                : `${ICO.video}<span>源视频</span>`
          }
          ${form.source ? `<button type="button" class="slot-remove" data-action="clear-source" title="移除源视频">×</button>` : ""}
        </div>
      </div>
    `;
  }

  if (group === "video" && videoAttachMode === "frames") {
    const initThumb = form.initial_frame ? form.initial_frame.preview || previewCache.get(form.initial_frame.path) : "";
    const endThumb = form.end_frame ? form.end_frame.preview || previewCache.get(form.end_frame.path) : "";
    return `
      <div class="dock-slots">
        <div class="frame-card ${form.initial_frame ? "filled" : ""}" data-drop-target="initial" data-action="pick-file" data-target="initial" title="点击或拖拽上传首帧图">
          ${
            form.initial_frame
              ? `${initThumb ? `<img src="${initThumb}" alt="首帧" />` : ICO.image}<span class="frame-label-overlay">首帧</span><button type="button" class="slot-remove" data-action="clear-initial" title="移除首帧">×</button>`
              : `${ICO.plus}<span>首帧</span>`
          }
        </div>
        <button type="button" class="swap-btn" data-action="swap-frames" title="首尾帧互换">${ICO.swap}</button>
        <div class="frame-card ${form.end_frame ? "filled" : ""}" data-drop-target="end" data-action="pick-file" data-target="end" title="点击或拖拽上传尾帧图（可选）">
          ${
            form.end_frame
              ? `${endThumb ? `<img src="${endThumb}" alt="尾帧" />` : ICO.image}<span class="frame-label-overlay">尾帧</span><button type="button" class="slot-remove" data-action="clear-end" title="移除尾帧">×</button>`
              : `${ICO.plus}<span>尾帧</span>`
          }
        </div>
      </div>
    `;
  }

  // Reference images tray (for video R2V or image generation)
  const cap = getRefCap();
  return `
    <div class="dock-slots">
      <div class="refs-tray">
        ${form.refs
          .map((r, i) => {
            const thumb = r.preview || previewCache.get(r.path);
            return `
              <div class="ref-mini" title="${esc(r.name)}">
                ${thumb ? `<img src="${thumb}" alt="参考图" />` : `<div class="g-placeholder">${ICO.image}</div>`}
                <button type="button" class="slot-remove" data-action="remove-ref" data-index="${i}" title="移除">×</button>
              </div>
            `;
          })
          .join("")}
        ${
          form.refs.length < cap
            ? `
              <div class="frame-card" data-drop-target="refs" data-action="pick-file" data-target="refs" title="点击或拖拽添加参考图（最多 ${cap} 张）">
                ${ICO.plus}
                <span>参考图${form.refs.length ? ` ${form.refs.length}/${cap}` : ""}</span>
              </div>
            `
            : ""
        }
      </div>
    </div>
  `;
}

function renderDockPopovers(s: StudioState): { model: string; aspect: string; duration: string; more: string } {
  const isImg = genKind === "image";
  const imgModels = s.models?.image?.models || [];
  const vidModels = s.models?.video?.models || [];
  const editModels = vidModels.filter((m) => ["omni_1_2_flash", "omni_1_2", "omni_flash", "omni-1.2-flash", "omni-1.2"].includes(m.name));

  let modelPop = "";
  if (openPopover === "model") {
    const list = isImg ? imgModels : genKind === "video_edit" ? (editModels.length ? editModels : vidModels) : vidModels;
    modelPop = `
      <div class="dock-popover" data-stop-pop="1">
        ${list
          .map((m) => {
            const val = (m.aliases && m.aliases[0]) || m.name;
            const selected = form.model === val || form.model === m.name;
            const descParts: string[] = [];
            if (typeof m.ref_cap === "number") descParts.push(m.ref_cap > 0 ? `最多 ${m.ref_cap} 图参考` : "纯文生视频");
            if ("max_duration" in m && m.max_duration) descParts.push(`最长 ${m.max_duration}s`);
            return `
              <button type="button" class="pop-option ${selected ? "selected" : ""}" data-action="pick-model" data-value="${esc(val)}">
                <span class="pop-option-main">
                  <span class="pop-option-title">${esc(shortModelName(val))}</span>
                  ${descParts.length ? `<span class="pop-option-desc">${descParts.join(" · ")}</span>` : ""}
                </span>
                ${selected ? ICO.check : ""}
              </button>
            `;
          })
          .join("")}
      </div>
    `;
  }

  let aspectPop = "";
  if (openPopover === "aspect") {
    const list = isImg ? ["9:16", "16:9", "1:1", "4:3", "3:4"] : ["9:16", "16:9"];
    const names: Record<string, string> = {
      "9:16": "竖屏短视频",
      "16:9": "横屏电影",
      "1:1": "方形构图",
      "4:3": "经典横幅",
      "3:4": "竖幅海报",
    };
    aspectPop = `
      <div class="dock-popover" data-stop-pop="1">
        ${list
          .map(
            (r) => `
            <button type="button" class="pop-option ${form.aspect === r ? "selected" : ""}" data-action="pick-aspect" data-value="${r}">
              <span style="display:inline-flex;align-items:center;gap:9px">
                ${aspectIconHtml(r)}
                <span class="pop-option-title">${r}</span>
                <span class="pop-option-desc">${names[r] || ""}</span>
              </span>
              ${form.aspect === r ? ICO.check : ""}
            </button>
          `,
          )
          .join("")}
      </div>
    `;
  }

  let durationPop = "";
  if (openPopover === "duration") {
    const durs = getSelectedVideoDurations();
    durationPop = `
      <div class="dock-popover" style="min-width:168px" data-stop-pop="1">
        ${durs
          .map(
            (d) => `
            <button type="button" class="pop-option ${Number(form.duration) === d ? "selected" : ""}" data-action="pick-duration" data-value="${d}">
              <span class="pop-option-title">${d} 秒</span>
              ${Number(form.duration) === d ? ICO.check : ""}
            </button>
          `,
          )
          .join("")}
      </div>
    `;
  }

  let morePop = "";
  if (openPopover === "more") {
    morePop = `
      <div class="dock-popover wide" data-stop-pop="1">
        ${
          genKind === "video" || genKind === "video_edit"
            ? `
            <div class="pop-field">
              <span class="pop-label">输出画质</span>
              <div class="pop-chip-row">
                ${["360p", "720p", "1080p"]
                  .map(
                    (res) =>
                      `<button type="button" class="pop-chip ${form.resolution === res ? "active" : ""}" data-action="pick-resolution" data-value="${res}">${res}</button>`,
                  )
                  .join("")}
              </div>
            </div>
          `
            : ""
        }
        ${
          genKind === "video" || genKind === "image"
            ? `
            <div class="pop-field">
              <span class="pop-label">单次生成数量</span>
              <div class="pop-chip-row">
                ${["1", "2", "4"]
                  .map(
                    (n) =>
                      `<button type="button" class="pop-chip ${form.count === n ? "active" : ""}" data-action="pick-count" data-value="${n}">${n} 条</button>`,
                  )
                  .join("")}
              </div>
            </div>
          `
            : ""
        }
        <div class="pop-field">
          <span class="pop-label">单次最高积分上限（防误扣）</span>
          <input type="number" class="pop-input" data-field="max_credits" min="0" max="5000" value="${esc(form.max_credits)}" />
        </div>
        ${
          s.projects.length
            ? `
            <div class="pop-field">
              <span class="pop-label">归属 Flow 项目</span>
              <select class="pop-select" data-field="project">
                <option value="">自动（默认项目）</option>
                ${s.projects
                  .map((p) => `<option value="${esc(p.project_id)}" ${form.project === p.project_id ? "selected" : ""}>${esc(p.title || p.project_id.slice(0, 12))}</option>`)
                  .join("")}
              </select>
            </div>
          `
            : ""
        }
        <div class="pop-field">
          <span class="pop-label">自定义输出文件名（可选）</span>
          <input type="text" class="pop-input" data-field="out_file" value="${esc(form.out_file)}" placeholder="留空自动保存到输出目录" />
        </div>
      </div>
    `;
  }

  return { model: modelPop, aspect: aspectPop, duration: durationPop, more: morePop };
}

function renderFloatingDock(s: StudioState): string {
  const group = dockGroupOf(genKind);
  const isUpscale = group === "upscale";
  const ctaLabel =
    genKind === "video"
      ? "生成视频"
      : genKind === "image"
        ? "生成图片"
        : genKind === "video_edit"
          ? "开始编辑"
          : genKind === "video_extend"
            ? "开始续写"
            : "开始超分";

  if (dockCollapsed) {
    return `
      <section class="composer-dock collapsed" id="composer-dock">
        <div class="dock-collapsed-bar">
          <div class="dock-collapsed-hint" data-action="expand-dock">
            ${form.prompt ? esc(form.prompt) : "点击展开即梦式悬浮创作框 — 支持首尾帧、全能参考、视频编辑与续写…"}
          </div>
          <div class="dock-send-wrap">
            <button type="button" class="btn sm" data-action="expand-dock">${ICO.chevronUp} 展开</button>
            <button type="button" class="dock-send-btn" style="height:32px;padding:0 14px" data-action="submit-gen">${ICO.spark}<span>${ctaLabel}</span></button>
          </div>
        </div>
      </section>
    `;
  }

  const pops = renderDockPopovers(s);
  const placeholder =
    genKind === "video"
      ? videoAttachMode === "frames"
        ? "描述镜头主体、动作过渡与光影变化… 可在左侧拖入首尾帧，支持 ⌘V 粘贴图片（⌘+Enter 发送）"
        : "描述画面主体、运镜和声音氛围… 可在左侧添加多张角色/场景参考图（⌘+Enter 发送）"
      : genKind === "image"
        ? "描述画面构图、风格、光影与细节… 可在左侧拖入参考图，支持 ⌘V 粘贴（⌘+Enter 发送）"
        : genKind === "video_edit"
          ? "描述要对源视频做的局部修改、换装、氛围或风格变化…"
          : "描述接下来的镜头动作，自然衔接源视频末尾画面与光影…";

  const modes: Array<{ id: DockGroup; label: string }> = [
    { id: "video", label: "视频生成" },
    { id: "image", label: "图片生成" },
    { id: "video_edit", label: "视频编辑" },
    { id: "video_extend", label: "视频续写" },
    { id: "upscale", label: "高清超分" },
  ];

  return `
    <section class="composer-dock" id="composer-dock">
      <div class="dock-top">
        <div class="dock-modes" role="tablist">
          ${modes
            .map(
              (m) =>
                `<button type="button" class="dock-mode-btn ${group === m.id ? "active" : ""}" data-action="set-dock-group" data-value="${m.id}">${m.label}</button>`,
            )
            .join("")}
        </div>

        <div class="dock-top-right">
          ${
            group === "video"
              ? `
              <div class="submode-toggle" title="切换首尾帧 / 全能参考">
                <button type="button" class="submode-btn ${videoAttachMode === "frames" ? "active" : ""}" data-action="set-attach-mode" data-value="frames">首尾帧</button>
                <button type="button" class="submode-btn ${videoAttachMode === "refs" ? "active" : ""}" data-action="set-attach-mode" data-value="refs">全能参考</button>
              </div>
            `
              : ""
          }
          ${
            isUpscale
              ? `
              <div class="submode-toggle">
                <button type="button" class="submode-btn ${genKind === "video_upscale" ? "active" : ""}" data-action="set-upscale-kind" data-value="video_upscale">视频超分</button>
                <button type="button" class="submode-btn ${genKind === "image_upscale" ? "active" : ""}" data-action="set-upscale-kind" data-value="image_upscale">图片超分</button>
              </div>
            `
              : ""
          }
          ${
            group === "video" || group === "image"
              ? `<button type="button" class="mini-link-btn" data-action="cycle-starter" title="填充灵感提示词">${ICO.wand} 灵感</button>`
              : ""
          }
          <button type="button" class="mini-link-btn" data-action="collapse-dock" title="收起创作框看大图">${ICO.chevron} 收起</button>
        </div>
      </div>

      <div class="dock-main">
        ${renderDockSlots()}
        ${
          !isUpscale
            ? `
            <div class="dock-input-wrap">
              <textarea id="prompt-input" class="dock-textarea" data-field="prompt" rows="2" placeholder="${esc(placeholder)}">${esc(form.prompt)}</textarea>
            </div>
          `
            : ""
        }
      </div>

      <div class="dock-bottom">
        <div class="dock-pills">
          ${
            !isUpscale && genKind !== "video_extend"
              ? `
              <div class="pill-anchor">
                <button type="button" class="ctrl-pill ${openPopover === "model" ? "open" : ""}" data-action="toggle-popover" data-value="model">
                  <span>${esc(shortModelName(form.model || (genKind === "image" ? "nano2.1" : "omni-1.2-flash")))}</span>
                  ${ICO.chevron}
                </button>
                ${pops.model}
              </div>
            `
              : ""
          }

          ${
            !isUpscale && genKind !== "video_extend"
              ? `
              <div class="pill-anchor">
                <button type="button" class="ctrl-pill ${openPopover === "aspect" ? "open" : ""}" data-action="toggle-popover" data-value="aspect">
                  ${aspectIconHtml(form.aspect)}
                  <span>${esc(form.aspect)}</span>
                  ${ICO.chevron}
                </button>
                ${pops.aspect}
              </div>
            `
              : ""
          }

          ${
            genKind === "video" || genKind === "video_extend"
              ? `
              <div class="pill-anchor">
                <button type="button" class="ctrl-pill ${openPopover === "duration" ? "open" : ""}" data-action="toggle-popover" data-value="duration">
                  <span>${esc(form.duration)}s</span>
                  ${ICO.chevron}
                </button>
                ${pops.duration}
              </div>
            `
              : ""
          }

          <div class="pill-anchor">
            <button type="button" class="ctrl-pill ${openPopover === "more" ? "open" : ""}" data-action="toggle-popover" data-value="more">
              ${ICO.sliders}
              <span>${
                genKind === "video" || genKind === "video_edit"
                  ? `${esc(form.resolution)} · ${esc(form.count)}条 · ≤${esc(form.max_credits)}分`
                  : genKind === "image"
                    ? `${esc(form.count)}张 · ≤${esc(form.max_credits)}分`
                    : `≤${esc(form.max_credits)}分`
              }</span>
              ${ICO.chevron}
            </button>
            ${pops.more}
          </div>
        </div>

        <div class="dock-send-wrap">
          <button type="button" class="dock-send-btn" data-action="submit-gen">
            ${ICO.spark}
            <span>${ctaLabel}</span>
            <span class="kbd-hint">⌘↵</span>
          </button>
        </div>
      </div>

      <input type="file" id="hidden-file-input" style="display:none" />
    </section>
  `;
}

// ==================== Render: Cinema Player & Frame Extractor Modal ====================

function renderCinemaModal(): string {
  if (!cinema) return "";
  const m = cinema.item;
  const isVid = cinema.isVideo;
  const p = m.local_path || "";
  const poster = p ? previewCache.get(p) : "";
  const itemKey = m.media_id || p;
  const aspTag = normalizeAspectTag(m.aspect);
  const fullPrompt = (m.prompt || m.prompt_preview || "无提示词记录").trim();

  return `
    <div class="modal-backdrop" data-action="close-cinema">
      <div class="cinema-modal" data-stop-modal="1">
        <div class="cinema-stage">
          <div class="cinema-media-box" id="cinema-media-box">
            ${
              isVid
                ? cinema.blobUrl
                  ? `<video id="cinema-video" src="${cinema.blobUrl}" ${poster && poster !== "ERR" ? `poster="${poster}"` : ""} controls autoplay loop playsinline></video>`
                  : `
                    ${poster && poster !== "ERR" ? `<img src="${poster}" alt="视频封面" />` : `<div class="g-placeholder" style="width:100%;height:100%">${ICO.video}<span>${cinema.loadError || "准备播放…"}</span></div>`}
                    ${
                      cinema.loading
                        ? `<div class="cinema-loading-pill"><div class="boot-spinner" style="width:14px;height:14px;border-width:2px;border-color:rgba(255,255,255,0.25);border-top-color:#fff"></div><span id="cinema-load-label">加载视频 ${cinema.loadingPct}%…</span></div>`
                        : cinema.loadError
                          ? `<div class="cinema-loading-pill">${esc(cinema.loadError)}</div>`
                          : ""
                    }
                  `
                : poster && poster !== "ERR"
                  ? `<img src="${poster}" alt="图片预览" />`
                  : `<div class="g-placeholder" style="width:100%;height:100%">${ICO.image}<span>${m.local_exists ? "加载原图中…" : "仅云端记录"}</span></div>`
            }
          </div>

          ${
            isVid && m.local_exists && p
              ? `
              <div class="cinema-frame-bar">
                <div class="stream-actions">
                  <button type="button" class="btn sm spark" data-action="capture-current-frame" data-slot="initial" data-path="${esc(p)}">${ICO.camera} 截当前帧 → 首帧</button>
                  <button type="button" class="btn sm" data-action="capture-current-frame" data-slot="end" data-path="${esc(p)}">截当前帧 → 尾帧</button>
                  <button type="button" class="btn sm" data-action="extract-last-frame" data-path="${esc(p)}">取尾帧续拍</button>
                </div>
                <button type="button" class="btn sm" data-action="open-os-file" data-path="${esc(p)}">${ICO.external} 系统播放器</button>
              </div>
            `
              : ""
          }
        </div>

        <aside class="cinema-inspector">
          <div class="inspector-head">
            <h3 class="inspector-title">${isVid ? "视频详情与帧工具" : "图片详情与二次创作"}</h3>
            <button type="button" class="icon-btn" data-action="close-cinema" title="关闭 (Esc)">${ICO.close}</button>
          </div>

          <div class="inspector-meta-grid">
            <div><span>模型</span><strong>${esc(shortModelName(m.model))}</strong></div>
            <div><span>画幅</span><strong>${esc(aspTag || "默认")}${isVid && m.duration ? ` · ${Math.round(m.duration)}s` : ""}</strong></div>
            <div><span>时间</span><strong>${shortTime(m.created_at) || "—"}</strong></div>
            <div><span>本地状态</span><strong>${m.local_exists ? "已缓存本地" : "仅云端"}</strong></div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between">
            <span class="pop-label">完整提示词</span>
            <button type="button" class="mini-link-btn" data-action="copy-text" data-label="提示词" data-key="prompt" data-text="${esc(fullPrompt)}">
              ${copiedKey === "prompt" ? `${ICO.check} 已复制` : `${ICO.copy} 复制提示词`}
            </button>
          </div>
          <div class="prompt-full-box">${esc(fullPrompt)}</div>

          <div class="inspector-actions">
            ${
              isVid && m.local_exists && p
                ? `
                  <button type="button" class="btn spark full" data-action="extract-last-frame" data-path="${esc(p)}">尾帧续拍（自动填入首帧）</button>
                  <button type="button" class="btn" data-action="extract-first-frame" data-path="${esc(p)}">提取首帧</button>
                  <button type="button" class="btn" data-action="reuse-item" data-key="${esc(itemKey)}">做同款</button>
                  <button type="button" class="btn" data-action="prefill-edit" data-key="${esc(itemKey)}">视频编辑</button>
                  <button type="button" class="btn" data-action="prefill-extend" data-key="${esc(itemKey)}">视频续写</button>
                `
                : !isVid && m.local_exists && p
                  ? `
                    <button type="button" class="btn spark full" data-action="use-init-frame" data-path="${esc(p)}">用作视频首帧</button>
                    <button type="button" class="btn" data-action="use-end-frame" data-path="${esc(p)}">用作视频尾帧</button>
                    <button type="button" class="btn" data-action="add-ref" data-path="${esc(p)}">加入参考图</button>
                    <button type="button" class="btn" data-action="reuse-item" data-key="${esc(itemKey)}">做同款</button>
                  `
                  : `<button type="button" class="btn primary full" data-action="reuse-item" data-key="${esc(itemKey)}">做同款（复用提示词）</button>`
            }
            ${m.media_id ? `<button type="button" class="btn" data-action="prefill-upscale" data-key="${esc(itemKey)}">高清超分</button>` : ""}
            ${isVid && m.media_id && !m.local_exists ? `<button type="button" class="btn primary" data-action="download-media" data-id="${esc(m.media_id)}">0 积分补下</button>` : ""}
            ${m.local_exists && p ? `<button type="button" class="btn" data-action="reveal-file" data-path="${esc(p)}">${ICO.folder} 访达显示</button>` : ""}
            ${m.local_exists && p ? `<button type="button" class="btn" data-action="open-os-file" data-path="${esc(p)}">${ICO.external} 系统打开</button>` : ""}
            ${canUpdateContext && (p || m.media_id) ? `<button type="button" class="btn full" data-action="attach-context" data-text="${esc(p || m.media_id || "")}">引用此素材到当前对话</button>` : ""}
          </div>
        </aside>
      </div>
    </div>
  `;
}

// ==================== Render: Slide-Over Drawers (Chrome / Jobs / Settings) ====================

function renderDrawer(s: StudioState): string {
  if (!activeDrawer) return "";

  if (activeDrawer === "chrome") {
    const b = s.bridge;
    const connected = Boolean(b?.connected);
    return `
      <div class="drawer-backdrop" data-action="close-drawer">
        <aside class="drawer-panel" data-stop-modal="1">
          <div class="drawer-head">
            <h2>Chrome 后台静默桥接</h2>
            <button type="button" class="icon-btn" data-action="close-drawer">${ICO.close}</button>
          </div>
          <div class="drawer-body">
            <div class="slim-banner ${connected ? "info" : ""}">
              <span>${connected ? "已连接：生成将在你 Chrome 后台标签页静默执行，不抢鼠标和窗口焦点。" : "未连接：按下面 3 步完成配对（约 10 秒），支持 macOS / Windows / Linux。"}</span>
            </div>

            ${
              connected
                ? `
                <div class="drawer-section">
                  <h3>实时连接状态</h3>
                  <div class="simple-card-sub">WebSocket: ${esc(b?.ws_url || "")}</div>
                  ${b?.flow_tab?.url ? `<div class="simple-card-sub">后台标签页: ${esc(b.flow_tab.url)}</div>` : ""}
                  <div class="stream-actions">
                    <button type="button" class="btn sm primary" data-action="ext-action" data-value="probe_flow">检测 Flow 页面</button>
                    <button type="button" class="btn sm" data-action="ext-action" data-value="ensure_tab">预热后台标签</button>
                    <button type="button" class="btn sm" data-action="ext-action" data-value="focus_tab">切到 Chrome</button>
                  </div>
                  ${probeResult ? `<div class="log-box">${esc(JSON.stringify(probeResult, null, 2))}</div>` : ""}
                </div>
              `
                : `
                <div class="drawer-section">
                  <h3>3 步完成配对</h3>
                  <div class="step-row">
                    <span class="step-num">1</span>
                    <div style="flex:1">
                      <div style="font-size:13px;font-weight:600">在 Chrome 加载扩展文件夹</div>
                      <div class="simple-card-sub">打开 chrome://extensions → 开启“开发者模式” → 加载已解压扩展程序</div>
                      <div class="stream-actions" style="margin-top:8px">
                        <button type="button" class="btn sm primary" data-action="open-folder" data-value="extension">${ICO.folder} 打开扩展目录</button>
                        <button type="button" class="btn sm" data-action="copy-text" data-label="扩展路径" data-key="extdir" data-text="${esc(b?.extension_dir || "")}">${copiedKey === "extdir" ? "已复制" : "复制路径"}</button>
                      </div>
                    </div>
                  </div>
                  <div class="step-row">
                    <span class="step-num">2</span>
                    <div style="flex:1">
                      <div style="font-size:13px;font-weight:600">复制配对密钥粘贴到扩展弹窗</div>
                      <div class="token-box" style="margin-top:6px">${esc(b?.token || "等待服务启动…")}</div>
                      <div class="stream-actions" style="margin-top:8px">
                        <button type="button" class="btn sm primary" data-action="copy-text" data-label="配对密钥" data-key="token" data-text="${esc(b?.token || "")}">${copiedKey === "token" ? "已复制" : "复制密钥"}</button>
                        <button type="button" class="btn sm" data-action="rotate-token">重新生成</button>
                      </div>
                    </div>
                  </div>
                  <div class="step-row">
                    <span class="step-num">3</span>
                    <div style="flex:1">
                      <div style="font-size:13px;font-weight:600">点击扩展内“连接”即可</div>
                      <div class="simple-card-sub">连接成功后此处会自动变绿，并支持后台静默生图/生视频。</div>
                    </div>
                  </div>
                </div>
              `
            }

            <div class="drawer-section">
              <h3>快速切换引擎</h3>
              <div class="stream-actions">
                <button type="button" class="btn sm ${s.settings.engine === "chrome_ext" ? "primary" : ""}" data-action="switch-engine" data-value="chrome_ext">Chrome 后台扩展（推荐）</button>
                <button type="button" class="btn sm ${s.settings.engine === "gflow_cli" ? "primary" : ""}" data-action="switch-engine" data-value="gflow_cli">本地 gflow CLI</button>
              </div>
            </div>
          </div>
        </aside>
      </div>
    `;
  }

  if (activeDrawer === "jobs") {
    const st = s.stats_summary || { projects_count: 0, succeeded: 0, failed: 0, models: {} };
    return `
      <div class="drawer-backdrop" data-action="close-drawer">
        <aside class="drawer-panel" data-stop-modal="1">
          <div class="drawer-head">
            <h2>任务队列与环境诊断</h2>
            <button type="button" class="icon-btn" data-action="close-drawer">${ICO.close}</button>
          </div>
          <div class="drawer-body">
            <div class="metrics-mini">
              <div class="metric-box"><span>累计成功</span><strong>${st.succeeded}</strong></div>
              <div class="metric-box"><span>累计失败</span><strong>${st.failed}</strong></div>
              <div class="metric-box"><span>项目数</span><strong>${st.projects_count}</strong></div>
            </div>

            <div class="drawer-section">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <h3>最近任务（${s.jobs.length}）</h3>
                <button type="button" class="btn sm" data-action="open-folder" data-value="output">${ICO.folder} 输出目录</button>
              </div>
              ${
                s.jobs.length
                  ? s.jobs
                      .map(
                        (j) => `
                        <div class="simple-card" style="padding:12px">
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                            <strong style="font-size:13px">${esc(j.summary)}</strong>
                            <span style="font-size:12px;color:${j.status === "succeeded" ? "var(--ok)" : j.status === "failed" ? "var(--danger)" : "var(--spark)"}">${
                              j.status === "running" ? "进行中" : j.status === "succeeded" ? "已完成" : j.status === "cancelled" ? "已中止" : "失败"
                            }</span>
                          </div>
                          <div class="simple-card-sub">${j.engine === "chrome_ext" ? "Chrome 后台" : "CLI"} · ${j.elapsed_seconds ?? 0}s · ${shortTime(j.started_at)}</div>
                          ${j.error ? `<div class="simple-card-sub" style="color:var(--danger)">${esc(j.error)}</div>` : ""}
                          ${j.status === "running" ? `<button type="button" class="btn sm danger" data-action="cancel-job" data-id="${esc(j.id)}">中止任务</button>` : ""}
                          ${
                            j.output_paths?.length
                              ? `<div class="stream-actions">${j.output_paths.map((op) => `<button type="button" class="btn sm" data-action="open-os-file" data-path="${esc(op)}">打开 ${esc(basename(op))}</button>`).join("")}</div>`
                              : ""
                          }
                          ${j.log_tail ? `<details><summary style="font-size:12px;color:var(--text-3);cursor:pointer">查看日志</summary><div class="log-box" style="margin-top:6px">${esc(j.log_tail)}</div></details>` : ""}
                        </div>
                      `,
                      )
                      .join("")
                  : `<div class="simple-card-sub">暂无后台任务记录</div>`
              }
            </div>

            <div class="drawer-section">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <h3>一键诊断 (Doctor)</h3>
                <button type="button" class="btn sm" data-action="run-doctor">运行诊断</button>
              </div>
              ${doctorData ? `<div class="log-box">${esc(JSON.stringify(doctorData, null, 2))}</div>` : `<div class="simple-card-sub">检查桥接端口、Chrome 扩展页面与 gflow-cli 状态。</div>`}
            </div>
          </div>
        </aside>
      </div>
    `;
  }

  // Settings drawer
  const cfg = s.settings;
  return `
    <div class="drawer-backdrop" data-action="close-drawer">
      <aside class="drawer-panel" data-stop-modal="1">
        <div class="drawer-head">
          <h2>Studio 偏好设置</h2>
          <button type="button" class="icon-btn" data-action="close-drawer">${ICO.close}</button>
        </div>
        <div class="drawer-body">
          <form id="settings-form" style="display:flex;flex-direction:column;gap:16px">
            <div class="drawer-section">
              <h3>执行引擎与输出</h3>
              <div class="form-grid">
                <div class="field full">
                  <label>默认执行方式</label>
                  <select name="engine">
                    <option value="chrome_ext" ${cfg.engine === "chrome_ext" ? "selected" : ""}>Chrome 后台扩展（静默不抢焦点）</option>
                    <option value="gflow_cli" ${cfg.engine === "gflow_cli" ? "selected" : ""}>本地 gflow-cli（支持全部编辑/超分）</option>
                  </select>
                </div>
                <div class="field">
                  <label>本地桥接端口</label>
                  <input type="number" name="bridge_port" min="1024" max="65535" value="${esc(cfg.bridge_port)}" />
                </div>
                <div class="field">
                  <label>单次最高积分上限</label>
                  <input type="number" name="max_credits" min="0" max="5000" value="${esc(cfg.max_credits)}" />
                </div>
                <div class="field full">
                  <label>默认作品保存目录</label>
                  <input type="text" name="default_out_dir" value="${esc(cfg.default_out_dir)}" />
                </div>
              </div>
            </div>

            <div class="drawer-section">
              <h3>默认模型与画幅</h3>
              <div class="form-grid">
                <div class="field">
                  <label>默认视频模型</label>
                  <input type="text" name="default_video_model" value="${esc(cfg.default_video_model)}" />
                </div>
                <div class="field">
                  <label>默认图片模型</label>
                  <input type="text" name="default_image_model" value="${esc(cfg.default_image_model)}" />
                </div>
                <div class="field">
                  <label>默认画幅比例</label>
                  <select name="default_aspect">
                    ${["9:16", "16:9", "1:1", "4:3", "3:4"]
                      .map((r) => `<option value="${r}" ${cfg.default_aspect === r ? "selected" : ""}>${r}</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="field">
                  <label>CLI 浏览器模式</label>
                  <select name="browser_visibility">
                    <option value="auto" ${cfg.browser_visibility === "auto" ? "selected" : ""}>自动</option>
                    <option value="headless" ${cfg.browser_visibility === "headless" ? "selected" : ""}>无头后台</option>
                    <option value="headed" ${cfg.browser_visibility === "headed" ? "selected" : ""}>可见窗口</option>
                  </select>
                </div>
              </div>
            </div>

            ${
              s.cli.installed
                ? `
                <div class="drawer-section">
                  <h3>本地 gflow-cli 账号（v${esc(s.cli.version || "?")}）</h3>
                  <div class="form-grid">
                    <div class="field full">
                      <label>当前 Profile</label>
                      <select name="default_profile">
                        <option value="">默认账号</option>
                        ${s.profiles
                          .map((p) => `<option value="${esc(p.name)}" ${cfg.default_profile === p.name ? "selected" : ""}>${esc(p.name)} (${esc(p.google_account || "")})</option>`)
                          .join("")}
                      </select>
                    </div>
                  </div>
                  <div class="stream-actions">
                    <button type="button" class="btn sm" data-action="probe-auth">检测登录态</button>
                    <button type="button" class="btn sm" data-action="trigger-login">终端重登录</button>
                  </div>
                </div>
              `
                : ""
            }

            <div class="stream-actions">
              <button type="submit" class="btn primary" style="flex:1">保存设置</button>
              <button type="button" class="btn" data-action="open-folder" data-value="output">${ICO.folder} 打开输出目录</button>
            </div>
          </form>
        </div>
      </aside>
    </div>
  `;
}

// ==================== Main Render & Focus/Scroll Preservation ====================

function render(): void {
  const root = document.getElementById("root");
  if (!root || !state) return;

  // Capture focus, cursor, and scroll so re-renders feel butter-smooth
  const activeEl = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const activeId = activeEl?.id || "";
  const selStart = activeEl && "selectionStart" in activeEl ? activeEl.selectionStart : null;
  const selEnd = activeEl && "selectionEnd" in activeEl ? activeEl.selectionEnd : null;
  const prevScroll = document.getElementById("canvas-scroll")?.scrollTop ?? 0;

  const isExtDisconnected = state.settings.engine === "chrome_ext" && !state.bridge?.connected && !chromeBannerDismissed;
  const isMediaFeed = feedKind === "all" || feedKind === "videos" || feedKind === "images";
  const mediaList = isMediaFeed ? (catalogItems as MediaItem[]) : [];

  const feedBody = !isMediaFeed
    ? renderProjectsOrErrors()
    : mediaList.length
      ? viewMode === "stream"
        ? renderStreamFeed(mediaList)
        : renderGalleryGrid(mediaList)
      : renderEmptyCanvas();

  root.innerHTML = `
    ${renderTopbar(state)}
    <main class="canvas-scroll ${dockCollapsed ? "dock-collapsed" : ""}" id="canvas-scroll">
      <div class="canvas-inner">
        ${
          errorBanner
            ? `
            <div class="slim-banner error">
              <span>${esc(errorBanner)}</span>
              <button type="button" class="btn sm ghost" data-action="dismiss-error">关闭</button>
            </div>
          `
            : ""
        }
        ${
          isExtDisconnected
            ? `
            <div class="slim-banner info">
              <div class="slim-banner-left">
                <span>Chrome 后台静默桥接尚未配对 — 10 秒连接即可后台生图/生视频不抢焦点</span>
              </div>
              <div class="slim-banner-actions">
                <button type="button" class="btn sm primary" data-action="open-drawer" data-value="chrome">立即配对</button>
                <button type="button" class="btn sm" data-action="switch-engine" data-value="gflow_cli">暂用 CLI</button>
                <button type="button" class="btn sm ghost" data-action="dismiss-chrome-banner">×</button>
              </div>
            </div>
          `
            : ""
        }
        ${renderActiveJobsStrip(state.jobs || [])}
        ${feedBody}
      </div>
    </main>
    ${renderFloatingDock(state)}
    ${renderCinemaModal()}
    ${renderDrawer(state)}
    <div id="toast-stack"></div>
  `;

  renderToastOnly();
  scheduleLazyThumbnails(root);

  const newScroll = document.getElementById("canvas-scroll");
  if (newScroll && prevScroll > 0) newScroll.scrollTop = prevScroll;

  if (activeId) {
    const nextEl = document.getElementById(activeId) as HTMLInputElement | HTMLTextAreaElement | null;
    if (nextEl) {
      nextEl.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null && typeof nextEl.setSelectionRange === "function") {
        try {
          nextEl.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore
        }
      }
    }
  }
}

// ==================== Event Delegation ====================

let pendingUploadTarget: "initial" | "end" | "refs" | "source" = "initial";

let searchDebounceTimer: number | null = null;

function bindEvents(): void {
  const root = document.getElementById("root");
  if (!root) return;

  // Input sync without full re-render
  root.addEventListener("input", (ev) => {
    const t = ev.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    if (!t) return;
    if (t.id === "canvas-search-input") {
      catalogSearch = t.value;
      if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
      searchDebounceTimer = window.setTimeout(() => {
        searchDebounceTimer = null;
        void loadFeed(feedKind, catalogSearch);
      }, 320);
      return;
    }
    if (t.id === "upscale-id-input") {
      form.media_id = t.value;
      return;
    }
    const field = t.dataset.field;
    if (field && field in form) {
      (form as Record<string, unknown>)[field] = t.value;
    }
  });

  root.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement | HTMLSelectElement;
    if (!t) return;
    if (t.id === "hidden-file-input" && t instanceof HTMLInputElement && t.files?.length) {
      void uploadFilesToTarget(t.files, pendingUploadTarget);
      t.value = "";
      return;
    }
    const field = t.dataset.field;
    if (field && field in form) {
      (form as Record<string, unknown>)[field] = t.value;
      render();
    }
  });

  // Keyboard shortcuts: Cmd+Enter submit, Enter search, Escape close overlays
  root.addEventListener("keydown", (ev) => {
    const t = ev.target as HTMLElement;
    if (t?.id === "canvas-search-input" && ev.key === "Enter") {
      ev.preventDefault();
      void loadFeed(feedKind, catalogSearch);
      return;
    }
    if (t?.id === "prompt-input" && (ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      void submitGeneration();
    }
  });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (cinema) {
        cinema = null;
        render();
      } else if (activeDrawer) {
        activeDrawer = null;
        render();
      } else if (openPopover) {
        openPopover = null;
        render();
      }
    }
  });

  // Paste clipboard images directly into the floating dock slots
  root.addEventListener("paste", (ev) => {
    const items = ev.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length) return;
    ev.preventDefault();
    const target =
      genKind === "video" && videoAttachMode === "frames"
        ? !form.initial_frame
          ? "initial"
          : !form.end_frame
            ? "end"
            : "initial"
        : "refs";
    void uploadFilesToTarget(files, target);
  });

  // Drag & Drop directly onto dock or specific slots
  root.addEventListener("dragover", (ev) => {
    const dock = (ev.target as HTMLElement)?.closest("#composer-dock");
    if (!dock) return;
    ev.preventDefault();
    dock.classList.add("drag-over");
  });

  root.addEventListener("dragleave", (ev) => {
    const dock = (ev.target as HTMLElement)?.closest("#composer-dock");
    if (!dock) return;
    if (!dock.contains(ev.relatedTarget as Node | null)) {
      dock.classList.remove("drag-over");
    }
  });

  root.addEventListener("drop", (ev) => {
    const dock = (ev.target as HTMLElement)?.closest("#composer-dock");
    if (!dock) return;
    ev.preventDefault();
    dock.classList.remove("drag-over");
    const files = ev.dataTransfer?.files;
    if (!files?.length) return;
    const slotEl = (ev.target as HTMLElement)?.closest<HTMLElement>("[data-drop-target]");
    const explicit = slotEl?.dataset.dropTarget as "initial" | "end" | "refs" | "source" | undefined;
    let target: "initial" | "end" | "refs" | "source" = explicit || "refs";
    if (!explicit) {
      if (genKind === "video_edit" || genKind === "video_extend") target = "source";
      else if (genKind === "video" && videoAttachMode === "frames") {
        target = !form.initial_frame ? "initial" : !form.end_frame ? "end" : "initial";
      } else {
        target = "refs";
      }
    }
    void uploadFilesToTarget(files, target);
  });

  // Settings form submit
  root.addEventListener("submit", (ev) => {
    const formEl = ev.target as HTMLFormElement;
    if (formEl?.id !== "settings-form") return;
    ev.preventDefault();
    const fd = new FormData(formEl);
    void (async () => {
      showToast("busy", "正在保存设置…");
      const res = await callTool<{ ok: boolean; state?: StudioState }>("app_update_settings", {
        engine: String(fd.get("engine") || "chrome_ext"),
        bridge_port: Number(fd.get("bridge_port") || 19420),
        browser_visibility: String(fd.get("browser_visibility") || "auto"),
        default_profile: String(fd.get("default_profile") || ""),
        default_out_dir: String(fd.get("default_out_dir") || ""),
        max_credits: Number(fd.get("max_credits") || 100),
        default_image_model: String(fd.get("default_image_model") || ""),
        default_video_model: String(fd.get("default_video_model") || ""),
        default_aspect: String(fd.get("default_aspect") || "9:16"),
      });
      clearToast();
      if (res?.ok && res.state) {
        activeDrawer = null;
        applyState(res.state, false);
        showToast("ok", "设置已保存");
      }
    })();
  });

  // Central click dispatcher
  root.addEventListener("click", (ev) => {
    const rawTarget = ev.target as HTMLElement;

    // Close open popover when clicking outside any popover or trigger
    if (openPopover && !rawTarget.closest(".pill-anchor")) {
      openPopover = null;
      render();
      if (!rawTarget.closest("[data-action]")) return;
    }

    const actionEl = rawTarget.closest<HTMLElement>("[data-action]");
    if (!actionEl) return;

    // Prevent clicks inside modal/drawer/hover-actions from triggering outer backdrop or card click
    const action = actionEl.dataset.action || "";
    if (action === "close-cinema" && rawTarget.closest("[data-stop-modal]")) return;
    if (action === "close-drawer" && rawTarget.closest("[data-stop-modal]")) return;
    if (action === "open-cinema" && rawTarget.closest("[data-stop-card]")) return;

    const val = actionEl.dataset.value || "";
    const path = actionEl.dataset.path || "";
    const key = actionEl.dataset.key || "";

    switch (action) {
      case "set-feed":
        void loadFeed((val as FeedKind) || "all", catalogSearch);
        break;
      case "clear-search":
        catalogSearch = "";
        void loadFeed(feedKind, "");
        break;
      case "set-view":
        viewMode = val === "stream" ? "stream" : "grid";
        render();
        break;
      case "toggle-theme":
        applyTheme(themeMode === "dark" ? "light" : "dark", true);
        render();
        break;
      case "refresh":
        void refreshState();
        break;
      case "refresh-credits":
        void refreshState({ refreshCredits: true });
        break;
      case "open-drawer":
        activeDrawer = (val as DrawerKind) || null;
        openPopover = null;
        render();
        break;
      case "close-drawer":
        activeDrawer = null;
        render();
        break;
      case "dismiss-error":
        errorBanner = "";
        render();
        break;
      case "dismiss-chrome-banner":
        chromeBannerDismissed = true;
        render();
        break;

      // Dock mode & controls
      case "collapse-dock":
        dockCollapsed = true;
        openPopover = null;
        render();
        break;
      case "expand-dock":
        dockCollapsed = false;
        render();
        window.setTimeout(() => (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus(), 30);
        break;
      case "set-dock-group": {
        openPopover = null;
        if (val === "upscale") {
          genKind = genKind === "image_upscale" ? "image_upscale" : "video_upscale";
          form.scale = genKind === "video_upscale" ? "1080p" : "2k";
        } else {
          genKind = (val as GenKind) || "video";
          if (genKind === "image") {
            form.model = state?.settings.default_image_model || "nano2.1";
          } else if (genKind === "video") {
            form.model = state?.settings.default_video_model || "omni-1.2-flash";
            if (!["9:16", "16:9"].includes(form.aspect)) form.aspect = "9:16";
          } else if (genKind === "video_edit") {
            form.model = "omni-1.2-flash";
          }
        }
        render();
        break;
      }
      case "set-upscale-kind":
        genKind = val === "image_upscale" ? "image_upscale" : "video_upscale";
        form.scale = genKind === "video_upscale" ? "1080p" : "2k";
        render();
        break;
      case "set-attach-mode":
        videoAttachMode = val === "refs" ? "refs" : "frames";
        render();
        break;
      case "cycle-starter": {
        const list = genKind === "image" ? STARTER_PROMPTS.image : STARTER_PROMPTS.video;
        const item = list[starterCursor % list.length];
        starterCursor++;
        if (item) {
          form.prompt = item.prompt;
          render();
          (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus();
        }
        break;
      }
      case "use-starter": {
        const idx = Number(actionEl.dataset.index || 0);
        const st = STARTER_PROMPTS.video[idx];
        if (st) {
          genKind = "video";
          form.prompt = st.prompt;
          dockCollapsed = false;
          render();
          (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus();
        }
        break;
      }
      case "toggle-popover":
        openPopover = openPopover === (val as PopoverKind) ? null : (val as PopoverKind);
        render();
        break;
      case "pick-model": {
        form.model = val;
        if (genKind === "video") {
          const allowed = getSelectedVideoDurations();
          if (!allowed.includes(Number(form.duration))) {
            form.duration = String(allowed[allowed.length - 1] || 8);
          }
        }
        openPopover = null;
        render();
        break;
      }
      case "pick-aspect":
        form.aspect = val;
        openPopover = null;
        render();
        break;
      case "pick-duration":
        form.duration = val;
        openPopover = null;
        render();
        break;
      case "pick-resolution":
        form.resolution = val;
        render();
        break;
      case "pick-count":
        form.count = val;
        render();
        break;
      case "set-scale":
        form.scale = val;
        render();
        break;
      case "pick-file": {
        if (rawTarget.closest(".slot-remove")) return;
        pendingUploadTarget = (actionEl.dataset.target as "initial" | "end" | "refs" | "source") || "initial";
        const inp = document.getElementById("hidden-file-input") as HTMLInputElement | null;
        if (inp) {
          inp.accept = pendingUploadTarget === "source" ? "video/*" : "image/*";
          inp.multiple = pendingUploadTarget === "refs";
          inp.click();
        }
        break;
      }
      case "clear-initial":
        ev.stopPropagation();
        form.initial_frame = null;
        render();
        break;
      case "clear-end":
        ev.stopPropagation();
        form.end_frame = null;
        render();
        break;
      case "clear-source":
        ev.stopPropagation();
        form.source = "";
        form.source_name = "";
        form.source_preview = "";
        render();
        break;
      case "swap-frames": {
        const tmp = form.initial_frame;
        form.initial_frame = form.end_frame;
        form.end_frame = tmp;
        render();
        break;
      }
      case "remove-ref": {
        const idx = Number(actionEl.dataset.index || -1);
        if (idx >= 0) form.refs.splice(idx, 1);
        render();
        break;
      }
      case "submit-gen":
        void submitGeneration();
        break;

      // Gallery & Cinema actions
      case "open-cinema": {
        const item = findMediaItemByKey(key);
        if (item) void openMediaLightbox(item);
        break;
      }
      case "close-cinema":
        cinema = null;
        render();
        break;
      case "extract-last-frame":
        void extractVideoFrameAndAssign(path, "last", "initial");
        break;
      case "extract-first-frame":
        void extractVideoFrameAndAssign(path, "first", "initial");
        break;
      case "capture-current-frame": {
        const vidEl = document.getElementById("cinema-video") as HTMLVideoElement | null;
        const ts = vidEl && Number.isFinite(vidEl.currentTime) ? vidEl.currentTime : 0;
        const slot = (actionEl.dataset.slot as "initial" | "end") || "initial";
        void extractVideoFrameAndAssign(path, "timestamp", slot, ts);
        break;
      }
      case "use-init-frame":
        genKind = "video";
        videoAttachMode = "frames";
        form.initial_frame = { path, name: basename(path), preview: previewCache.get(path) };
        cinema = null;
        dockCollapsed = false;
        showToast("ok", "已设为首帧图");
        render();
        window.setTimeout(() => (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus(), 40);
        break;
      case "use-end-frame":
        genKind = "video";
        videoAttachMode = "frames";
        form.end_frame = { path, name: basename(path), preview: previewCache.get(path) };
        cinema = null;
        dockCollapsed = false;
        showToast("ok", "已设为尾帧图");
        render();
        window.setTimeout(() => (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus(), 40);
        break;
      case "add-ref":
        if (genKind !== "image" && genKind !== "video") genKind = "video";
        if (genKind === "video") videoAttachMode = "refs";
        if (!form.refs.some((r) => r.path === path)) {
          form.refs.push({ path, name: basename(path), preview: previewCache.get(path) });
        }
        cinema = null;
        dockCollapsed = false;
        showToast("ok", "已加入参考图");
        render();
        break;
      case "reuse-item": {
        const item = findMediaItemByKey(key);
        if (item) reuseItemSettings(item);
        break;
      }
      case "prefill-edit": {
        const item = findMediaItemByKey(key);
        const src = item?.local_path || item?.media_id || "";
        genKind = "video_edit";
        form.source = src;
        form.source_name = basename(src);
        form.source_preview = item?.local_path ? previewCache.get(item.local_path) || "" : "";
        form.model = "omni-1.2-flash";
        cinema = null;
        dockCollapsed = false;
        showToast("ok", "已载入到视频编辑模式，描述想修改的内容即可");
        render();
        window.setTimeout(() => (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus(), 40);
        break;
      }
      case "prefill-extend": {
        const item = findMediaItemByKey(key);
        const src = item?.local_path || item?.media_id || "";
        genKind = "video_extend";
        form.source = src;
        form.source_name = basename(src);
        form.source_preview = item?.local_path ? previewCache.get(item.local_path) || "" : "";
        cinema = null;
        dockCollapsed = false;
        showToast("ok", "已载入到视频续写模式，描述接下来的镜头即可");
        render();
        window.setTimeout(() => (document.getElementById("prompt-input") as HTMLTextAreaElement | null)?.focus(), 40);
        break;
      }
      case "prefill-upscale": {
        const item = findMediaItemByKey(key);
        if (!item?.media_id) break;
        const isVid = isMediaVideo(item);
        genKind = isVid ? "video_upscale" : "image_upscale";
        form.media_id = item.media_id;
        form.scale = isVid ? "1080p" : "2k";
        form.upscale_preview = item.local_path ? previewCache.get(item.local_path) || "" : "";
        cinema = null;
        dockCollapsed = false;
        showToast("ok", "已填入超分目标，选好分辨率即可一键超分");
        render();
        break;
      }
      case "use-project":
        form.project = actionEl.dataset.id || "";
        feedKind = "all";
        dockCollapsed = false;
        showToast("ok", "已绑定目标 Flow 项目");
        render();
        break;
      case "download-media": {
        const mid = actionEl.dataset.id || "";
        void (async () => {
          showToast("busy", "正在 0 积分补下载到本地…");
          const res = await callTool<{ ok: boolean }>("gflow_download_media", { media_id: mid });
          clearToast();
          if (res?.ok) {
            showToast("ok", "补下载成功");
            await refreshState({ silent: true });
          }
        })();
        break;
      }
      case "reveal-file":
        void openFolderOrFile("file_parent", path);
        break;
      case "open-os-file":
        void openFolderOrFile("file", path);
        break;
      case "open-folder":
        void openFolderOrFile((val as "extension" | "output") || "output");
        break;
      case "open-url":
        if (actionEl.dataset.url) void app.openLink({ url: actionEl.dataset.url });
        break;
      case "copy-text":
        void copyText(actionEl.dataset.text || "", actionEl.dataset.label || "内容", key);
        break;
      case "attach-context": {
        const text = actionEl.dataset.text || "";
        void app
          .updateModelContext({ content: [{ type: "text", text: `Google Flow 素材引用：${text}` }] })
          .then(() => showToast("ok", "已引用到当前对话上下文"))
          .catch(() => showToast("error", "当前宿主不支持上下文引用"));
        break;
      }

      // Bridge, Queue & Settings actions
      case "cancel-job": {
        const jid = actionEl.dataset.id || "";
        void (async () => {
          showToast("busy", "正在中止任务…");
          const res = await callTool<{ ok: boolean }>("gflow_cancel_job", { job_id: jid });
          clearToast();
          if (res?.ok) {
            showToast("ok", "已中止任务");
            await pollJobsSilently();
          }
        })();
        break;
      }
      case "ext-action":
        void (async () => {
          showToast("busy", "正在与 Chrome 后台通信…");
          const res = await callTool<{ ok: boolean; result?: Record<string, unknown>; state?: StudioState }>(
            "app_extension_action",
            { action: val },
          );
          clearToast();
          if (res?.ok) {
            if (val === "probe_flow" && res.result) probeResult = res.result;
            if (res.state) applyState(res.state, false);
            showToast("ok", "Chrome 后台操作完成");
          }
        })();
        break;
      case "rotate-token":
        void (async () => {
          showToast("busy", "正在重新生成密钥…");
          const res = await callTool<{ ok: boolean; state?: StudioState }>("app_rotate_bridge_token");
          clearToast();
          if (res?.ok && res.state) applyState(res.state, false);
        })();
        break;
      case "switch-engine":
        void (async () => {
          showToast("busy", "正在切换执行引擎…");
          const res = await callTool<{ ok: boolean; state?: StudioState }>("app_update_settings", { engine: val });
          clearToast();
          if (res?.ok && res.state) {
            applyState(res.state, false);
            showToast("ok", val === "chrome_ext" ? "已切回 Chrome 后台静默引擎" : "已切换为本地 gflow CLI");
          }
        })();
        break;
      case "run-doctor":
        void (async () => {
          showToast("busy", "正在运行诊断…");
          const res = await callTool<{ ok: boolean; doctor?: Record<string, unknown> }>("gflow_doctor");
          clearToast();
          if (res?.ok && res.doctor) {
            doctorData = res.doctor;
            render();
          }
        })();
        break;
      case "probe-auth":
        void refreshState({ probeAuth: true });
        break;
      case "trigger-login":
        void (async () => {
          const res = await callTool<{ ok: boolean; message?: string }>("app_trigger_auth_login", {
            profile: state?.active_profile || "",
          });
          if (res?.ok) showToast("ok", res.message || "已打开登录终端");
        })();
        break;
    }
  });
}

// ==================== Bootstrap ====================

async function boot(): Promise<void> {
  loadSavedTheme();
  bindEvents();

  // Optional standalone visual preview hook when rendered outside an MCP host
  const mockWin = window as unknown as { __GFLOW_MOCK_STATE__?: StudioState; __GFLOW_MOCK_PREVIEWS__?: Record<string, string> };
  if (mockWin.__GFLOW_MOCK_STATE__) {
    if (mockWin.__GFLOW_MOCK_PREVIEWS__) {
      for (const [k, v] of Object.entries(mockWin.__GFLOW_MOCK_PREVIEWS__)) {
        previewCache.set(k, v);
      }
    }
    applyState(mockWin.__GFLOW_MOCK_STATE__, true);
    return;
  }

  app.ontoolresult = (result) => {
    const sc = (result as { structuredContent?: StudioState }).structuredContent;
    if (sc?.ok && sc.models) {
      applyState(sc, !state);
    }
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme);
      if (!userOverrodeTheme) {
        applyTheme(ctx.theme === "dark" ? "dark" : "light", false);
      }
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  };

  try {
    await app.connect();
    const hostCtx = app.getHostContext();
    if (hostCtx?.theme) {
      applyDocumentTheme(hostCtx.theme);
      if (!userOverrodeTheme) {
        applyTheme(hostCtx.theme === "dark" ? "dark" : "light", false);
      }
    }
    if (hostCtx?.styles?.variables) {
      applyHostStyleVariables(hostCtx.styles.variables);
    }
    const caps = app.getHostCapabilities();
    canUpdateContext = Boolean(caps?.updateModelContext);
    await refreshState({ silent: true });
  } catch (err) {
    const root = document.getElementById("root");
    if (root) {
      root.innerHTML = `
        <div class="boot-screen">
          <div style="font-weight:700;color:var(--danger)">连接 Google Flow Studio 服务失败</div>
          <div style="font-size:13px">${esc(err instanceof Error ? err.message : String(err))}</div>
        </div>
      `;
    }
  }
}

void boot();
