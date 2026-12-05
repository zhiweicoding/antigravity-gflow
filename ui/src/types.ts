export interface ProfileInfo {
  name: string;
  google_account?: string;
  is_default?: boolean;
  cookies_present?: boolean;
  last_used_at?: string;
  profile_dir?: string;
}

export interface ImageModelSpec {
  name: string;
  label?: string;
  aliases?: string[];
  ref_cap?: number;
  default?: boolean;
}

export interface VideoModelSpec {
  name: string;
  aliases?: string[];
  ref_cap?: number;
  max_duration?: number;
  durations?: number[];
  retires_on?: string | null;
}

export interface AspectSpec {
  ratio: string;
  wire?: string;
}

export interface ModelsCatalog {
  image: {
    models: ImageModelSpec[];
    aspects: AspectSpec[];
  };
  video: {
    models: VideoModelSpec[];
    aspects: AspectSpec[];
    tiers?: string[];
  };
}

export interface ProjectItem {
  project_id: string;
  title?: string;
  profile?: string;
  created_at?: string;
  image_count?: number;
  video_count?: number;
  url?: string;
}

export interface MediaItem {
  media_id?: string;
  media_type?: "video" | "image" | "error";
  profile?: string;
  project_id?: string;
  prompt?: string | null;
  prompt_preview?: string;
  aspect?: string | null;
  model?: string | null;
  duration?: number | null;
  created_at?: string;
  local_path?: string | null;
  local_exists?: boolean;
  copy_count?: number;
  status?: string;
  error?: string;
  message?: string;
}

export interface JobRecord {
  id: string;
  engine?: string;
  kind: string;
  summary: string;
  command: string;
  stage?: string;
  out_target?: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  started_at?: string;
  finished_at?: string | null;
  elapsed_seconds?: number;
  returncode?: number | null;
  output_paths?: string[];
  media_ids?: string[];
  quoted_credits?: number | null;
  error?: string;
  log_tail?: string;
}

export interface BridgeStatus {
  listening: boolean;
  listen_error?: string | null;
  host: string;
  port: number;
  ws_url: string;
  http_url: string;
  token?: string;
  connected: boolean;
  extension_dir?: string;
  client?: {
    extension_version?: string;
    user_agent?: string;
    platform?: string;
  } | null;
  flow_tab?: {
    tabId?: number;
    url?: string;
    title?: string;
    active?: boolean;
  } | null;
  connected_at?: string | null;
  last_seen_at?: string | null;
}

export interface StudioSettings {
  engine: "chrome_ext" | "gflow_cli";
  bridge_port: number;
  browser_visibility: "auto" | "headless" | "headed";
  default_profile: string;
  default_out_dir: string;
  max_credits: number;
  default_image_model: string;
  default_video_model: string;
  default_aspect: string;
  gflow_bin: string;
}

export interface StudioState {
  ok: boolean;
  updated_at?: string;
  initial_tab?: string;
  cli: {
    installed: boolean;
    bin: string | null;
    version: string | null;
  };
  bridge?: BridgeStatus;
  active_profile: string;
  profiles: ProfileInfo[];
  credits?: {
    ok?: boolean;
    balance?: number | null;
    tier?: string | null;
    checked_at?: string;
    error?: string;
  } | null;
  auth?: {
    signed_in?: boolean;
    detail?: string;
    checked_at?: string;
  } | null;
  models: ModelsCatalog;
  projects: ProjectItem[];
  recent_videos: MediaItem[];
  recent_images: MediaItem[];
  stats_summary: {
    projects_count: number;
    succeeded: number;
    failed: number;
    models: Record<string, number>;
  };
  jobs: JobRecord[];
  settings: StudioSettings;
  notice?: string;
}
