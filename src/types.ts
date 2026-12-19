export type FleetMode = "delegate" | "magpie" | "pro-only" | "main";
export type FleetPreset = "pro" | "ultra";
export type RowSeverity = "ok" | "warn" | "err";
export type ColorMode = "dark" | "light";
export type AppView = "onboarding" | "fleet" | "settings";
export type SettingsSection = "general" | "toolchain" | "routing" | "docker" | "studio";

export interface QuotaWindow {
  pct: number | null;
  raw?: string;
  reset: string;
  reset_formatted: string;
}

export interface MemberQuotas {
  gemini_weekly: QuotaWindow;
  gemini_5h: QuotaWindow;
  other_weekly: QuotaWindow;
  other_5h: QuotaWindow;
}

export interface FleetEntry {
  role: string;
  name: string;
  agent: string;
  label: string;
  state_label: string;
  state_severity: RowSeverity;
  guidance: string;
  guidance_severity: RowSeverity;
  is_host: boolean;
  container: string;
  mount_mode: string;
  running: boolean;
  keyring_ok: boolean;
  authed: boolean;
  local_ready?: boolean;
  magpie_ready?: boolean;
  email: string | null;
  model: string;
  model_short: string;
  docker_model?: string;
  runner?: string;
  magpie_provider?: string;
  magpie_user?: string | null;
  quotas: MemberQuotas;
  duplicate_with: string[];
  error: string | null;
}

export interface FleetSnapshot {
  preset: FleetPreset;
  mode: FleetMode;
  explorer_tier: string;
  explorer_model: string;
  explorer_short: string;
  fetched_at: string;
  magpie: {
    running: boolean;
    url: string;
    providers: Record<string, unknown>;
  } | null;
  summary: {
    workers_total: number;
    workers_running: number;
    workers_authed: number;
  };
  duplicates: Array<{ email: string; roles: string[] }>;
  alerts: string[];
  entries: FleetEntry[];
}

export interface WarmupItem {
  role: string;
  action: "warmed" | "skipped" | "failed";
  reason: string;
}

export interface WarmupReport {
  target: string;
  model: string;
  warmed: string[];
  skipped: WarmupItem[];
  failed: WarmupItem[];
  results: WarmupItem[];
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

export interface DispatchRequest {
  worker: string;
  cwd: string;
  brief: string;
  conversation?: string;
  force_docker?: boolean;
  force?: boolean;
}

export interface DispatchResult {
  status: string;
  worker: string;
  mode?: string;
  runner?: string;
  model?: string;
  conversation_id?: string;
  duration_seconds?: number;
  response?: string;
  error?: string;
}

export interface ToolInstallCommands {
  powershell: string;
  cmd: string;
  bash: string;
}

export interface CliToolStatus {
  name: string;
  label?: string;
  installed: boolean;
  path: string | null;
  version?: string | null;
  category?: "runtime" | "cli" | "skill";
  optional?: boolean;
  can_auto_install?: boolean;
  requires_elevation?: boolean;
  install_hint: string;
  install_commands?: ToolInstallCommands;
}

export interface EnvironmentReport {
  os: string;
  arch: string;
  package_manager?: string;
  wsl_available: boolean;
  windows_use_wsl: boolean;
  repos_root: string;
  repos_root_exists: boolean;
  fleet_cli_installed: boolean;
  fleet_cli_path: string | null;
  preferred_cli: string;
  tools: CliToolStatus[];
  skills_installed?: boolean;
  skills_count?: number;
  docker_daemon_running?: boolean;
  managed_fleet_dir?: string;
  managed_fleet_ready?: boolean;
  container_clis?: string[];
  container_browser_qa?: boolean;
  model_overrides?: Record<string, string>;
  agents_dir: string;
  agents_configured_count: number;
  claude_agents_synced: boolean;
  codex_agents_synced: boolean;
  onboarding_completed: boolean;
  needs_onboarding: boolean;
}

export interface AgentProfile {
  slug: string;
  name: string;
  role: string;
  description: string;
  model: string;
  tools: string[];
  instructions: string;
  is_builtin: boolean;
  installed: boolean;
  customized: boolean;
}

export interface SaveAgentProfileRequest {
  slug: string;
  name: string;
  role: string;
  description: string;
  model?: string;
  tools?: string[];
  instructions: string;
  reset_to_default?: boolean;
  sync_cross_cli?: boolean;
}

export interface OnboardingSetupRequest {
  repos_root: string;
  create_repos_dir: boolean;
  mode: FleetMode;
  preset: FleetPreset;
  preferred_cli: string;
  windows_use_wsl: boolean;
  sync_cross_cli: boolean;
  selected_slugs: string[];
  track?: "express" | "custom";
  container_clis?: string[];
  container_browser_qa?: boolean;
  model_overrides?: Record<string, string>;
}

export interface InstallToolRequest {
  tool: string;
  prefer_terminal?: boolean;
}

export interface InstallToolResult {
  tool: string;
  ok: boolean;
  launched_in_terminal: boolean;
  command_run: string;
  log: string;
  env: EnvironmentReport;
}

export interface ProvisionContainersRequest {
  clis: string[];
  agent_browser: boolean;
  repos_root: string;
  spawn_now: boolean;
  prefer_terminal?: boolean;
}

export interface ContainerRoleStatus {
  role: string;
  name: string;
  container: string;
  running: boolean;
}

export interface ProvisionContainersResult {
  ok: boolean;
  launched_in_terminal: boolean;
  fleet_dir: string;
  compose_path: string;
  clis: string[];
  containers: ContainerRoleStatus[];
  log: string;
  env: EnvironmentReport;
}

export function isDispatchSuccess(result: DispatchResult): boolean {
  const s = (result.status || "").trim().toLowerCase();
  return (s === "ok" || s === "success") && !result.error;
}
