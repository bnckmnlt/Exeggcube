import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  ActionResult,
  AgentProfile,
  ContainerRoleStatus,
  DispatchRequest,
  DispatchResult,
  EnvironmentReport,
  FleetEntry,
  FleetMode,
  FleetPreset,
  FleetSnapshot,
  InstallToolRequest,
  InstallToolResult,
  OnboardingSetupRequest,
  ProvisionContainersRequest,
  ProvisionContainersResult,
  SaveAgentProfileRequest,
  WarmupItem,
  WarmupReport,
} from "./types";
export { isDispatchSuccess } from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

interface PreviewMemberSeed {
  role: string;
  name: string;
  agent: string;
  is_host: boolean;
  container: string;
  email: string;
  magpieProvider?: string;
  magpieModel?: string;
  magpieShort?: string;
  magpieUser?: string;
  gemini5h: number;
  geminiW: number;
  other5h: number;
  otherW: number;
}

const PREVIEW_MEMBERS: PreviewMemberSeed[] = [
  {
    role: "main",
    name: "main",
    agent: "main",
    is_host: true,
    container: "host",
    email: "operator.host@example.com",
    gemini5h: 96,
    geminiW: 88,
    other5h: 92,
    otherW: 84,
  },
  {
    role: "designer",
    name: "Isagani",
    agent: "isagani",
    is_host: false,
    container: "agy-designer",
    email: "isagani.designer@example.com",
    magpieProvider: "aws-quick",
    magpieUser: "isagani@q",
    gemini5h: 98,
    geminiW: 91,
    other5h: 86,
    otherW: 79,
  },
  {
    role: "frontend",
    name: "Angkatan",
    agent: "angkatan",
    is_host: false,
    container: "agy-frontend",
    email: "angkatan.frontend@example.com",
    gemini5h: 94,
    geminiW: 85,
    other5h: 72,
    otherW: 68,
  },
  {
    role: "backend",
    name: "Ricardo",
    agent: "ricardo",
    is_host: false,
    container: "agy-backend",
    email: "ricardo.backend@example.com",
    magpieProvider: "aws-quick",
    magpieUser: "ricardo@q",
    gemini5h: 100,
    geminiW: 93,
    other5h: 64,
    otherW: 74,
  },
  {
    role: "tester",
    name: "Danilo",
    agent: "danilo",
    is_host: false,
    container: "agy-tester",
    email: "danilo.tester@example.com",
    magpieProvider: "codex",
    magpieUser: "danilo@codex",
    gemini5h: 100,
    geminiW: 90,
    other5h: 88,
    otherW: 81,
  },
  {
    role: "qa",
    name: "Tala",
    agent: "tala",
    is_host: false,
    container: "agy-qa",
    email: "tala.qa@example.com",
    gemini5h: 95,
    geminiW: 89,
    other5h: 78,
    otherW: 76,
  },
  {
    role: "reviewer",
    name: "Magat",
    agent: "magat",
    is_host: false,
    container: "agy-reviewer",
    email: "magat.reviewer@example.com",
    magpieProvider: "grok",
    magpieUser: "magat@xai",
    gemini5h: 97,
    geminiW: 92,
    other5h: 82,
    otherW: 77,
  },
];

interface PreviewState {
  mode: FleetMode;
  preset: FleetPreset;
  workersRunning: boolean;
  warmedRoles: Set<string>;
  dispatchSeq: number;
  envReport: EnvironmentReport;
  agentProfiles: AgentProfile[];
}

const PREVIEW_REPOS = [
  "/home/operator/repos/agy-fleet-desktop",
  "/home/operator/repos/agy-fleet",
  "/home/operator/repos",
];

const BUILTIN_AGENT_PRESETS: AgentProfile[] = [
  {
    slug: "isagani",
    name: "Isagani",
    role: "designer",
    description: "UI/UX & visual design specialist: design systems, layout critique, and tokens.",
    model: "gemini-helium-xhigh",
    tools: ["read_file", "grep", "browser"],
    instructions:
      "Design crisp, high-signal developer interfaces. Reuse incumbent project tokens, keep spacing on the 4/8pt grid, verify contrast and 4 states (loading, empty, error, success), and write concise visual specs.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
  {
    slug: "angkatan",
    name: "Angkatan",
    role: "frontend",
    description: "Frontend engineer for WebApps, Tauri/Electron desktop UIs, and mobile apps.",
    model: "gemini-4-neon-high",
    tools: ["read_file", "edit_file", "run_command"],
    instructions:
      "Implement accessible, keyboard-first frontend components using existing project primitives and tokens. Keep layout spacing disciplined, preserve all data-testid and ARIA contracts, and run tsc, unit tests, and build checks.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
  {
    slug: "ricardo",
    name: "Ricardo",
    role: "backend",
    description: "Backend & systems engineer: APIs, data persistence, and Tauri/Rust native code.",
    model: "gemini-helium-high",
    tools: ["read_file", "edit_file", "run_command"],
    instructions:
      "Build reliable backend commands, IPC handlers, and CLI integrations with strict input validation, bounded timeouts, structured errors, and cargo/unit test verification.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
  {
    slug: "danilo",
    name: "Danilo",
    role: "tester",
    description: "Test engineer: unit, integration, and regression test suites.",
    model: "gemini-helium-high",
    tools: ["read_file", "edit_file", "run_command"],
    instructions:
      "Write fast, deterministic unit and integration tests covering happy paths, edge cases, and regressions. Avoid flaky timers and keep mocks local to each test.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
  {
    slug: "tala",
    name: "Tala",
    role: "qa",
    description: "QA tester: live browser & end-to-end user-flow verification.",
    model: "gemini-helium-medium",
    tools: ["browser", "read_file", "run_command"],
    instructions:
      "Verify end-to-end user flows in a real browser/webview across light and dark themes, keyboard navigation, and resize breakpoints. Report exact reproduction steps for any failure.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
  {
    slug: "magat",
    name: "Magat",
    role: "reviewer",
    description: "Read-only code reviewer: correctness, security, layout, and spec compliance.",
    model: "gemini-helium-xhigh",
    tools: ["read_file", "grep", "git_diff"],
    instructions:
      "Perform strict read-only code and UI reviews against the originating spec. Flag real bugs, layout clipping, accessibility gaps, and over-engineering with exact file and line citations.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
  {
    slug: "bagtas",
    name: "Bagtas",
    role: "explorer",
    description: "Codebase explorer: fast repository mapping, symbol search, and architecture briefs.",
    model: "gemini-helium-medium",
    tools: ["read_file", "grep", "find_files"],
    instructions:
      "Map unfamiliar repositories quickly. Return exact file paths, symbol names, line ranges, and data-flow summaries without making edits.",
    is_builtin: true,
    installed: true,
    customized: false,
  },
];

function createDefaultPreviewEnvironment(): EnvironmentReport {
  return {
    os: "linux",
    arch: "x86_64",
    package_manager: "apt",
    wsl_available: false,
    windows_use_wsl: false,
    repos_root: "/home/operator/repos",
    repos_root_exists: true,
    fleet_cli_installed: true,
    fleet_cli_path: "/home/operator/.local/bin/agy-fleet",
    preferred_cli: "agy",
    tools: [
      {
        name: "node",
        label: "Node.js LTS",
        installed: true,
        path: "/usr/bin/node",
        version: "22.14.0",
        category: "runtime",
        optional: false,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "winget install -e --id OpenJS.NodeJS.LTS",
        install_commands: {
          powershell: "winget install -e --id OpenJS.NodeJS.LTS",
          cmd: "winget install -e --id OpenJS.NodeJS.LTS",
          bash: "curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs",
        },
      },
      {
        name: "docker",
        label: "Docker Engine",
        installed: true,
        path: "/usr/bin/docker",
        version: "27.5.1",
        category: "runtime",
        optional: false,
        can_auto_install: true,
        requires_elevation: true,
        install_hint: "sudo apt-get install -y docker.io",
        install_commands: {
          powershell: "winget install -e --id Docker.DockerDesktop",
          cmd: "winget install -e --id Docker.DockerDesktop",
          bash: "curl -fsSL https://get.docker.com | sh",
        },
      },
      {
        name: "git",
        label: "Git",
        installed: true,
        path: "/usr/bin/git",
        version: "2.47.1",
        category: "runtime",
        optional: true,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "sudo apt-get install -y git",
        install_commands: {
          powershell: "winget install -e --id Git.Git",
          cmd: "winget install -e --id Git.Git",
          bash: "sudo apt-get install -y git",
        },
      },
      {
        name: "agy",
        label: "Antigravity CLI",
        installed: true,
        path: "/home/operator/.local/bin/agy",
        version: "1.4.2",
        category: "cli",
        optional: false,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "curl -fsSL https://antigravity.google/cli/install.sh | sh",
        install_commands: {
          powershell: "irm https://antigravity.google/cli/install.ps1 | iex",
          cmd: "powershell -ExecutionPolicy Bypass -Command \"irm https://antigravity.google/cli/install.ps1 | iex\"",
          bash: "curl -fsSL https://antigravity.google/cli/install.sh | sh",
        },
      },
      {
        name: "claude",
        label: "Claude Code",
        installed: true,
        path: "/usr/local/bin/claude",
        version: "1.0.18",
        category: "cli",
        optional: false,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "npm install -g @anthropic-ai/claude-code",
        install_commands: {
          powershell: "irm https://claude.ai/install.ps1 | iex",
          cmd: "npm install -g @anthropic-ai/claude-code",
          bash: "curl -fsSL https://claude.ai/install.sh | bash",
        },
      },
      {
        name: "codex",
        label: "Codex CLI",
        installed: true,
        path: "/usr/local/bin/codex",
        version: "0.42.0",
        category: "cli",
        optional: true,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "npm install -g @openai/codex",
        install_commands: {
          powershell: "npm install -g @openai/codex",
          cmd: "npm install -g @openai/codex",
          bash: "npm install -g @openai/codex",
        },
      },
      {
        name: "opencode",
        label: "OpenCode CLI",
        installed: false,
        path: null,
        version: null,
        category: "cli",
        optional: true,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "npm install -g opencode-ai",
        install_commands: {
          powershell: "npm install -g opencode-ai",
          cmd: "npm install -g opencode-ai",
          bash: "curl -fsSL https://opencode.ai/install | bash",
        },
      },
      {
        name: "magpie",
        label: "Magpie Gateway",
        installed: true,
        path: "/home/operator/.local/bin/magpie",
        version: "0.9.4",
        category: "cli",
        optional: true,
        can_auto_install: false,
        requires_elevation: false,
        install_hint: "Ensure Magpie binary is on PATH and run `magpie tray`",
        install_commands: {
          powershell: "magpie tray",
          cmd: "magpie tray",
          bash: "magpie tray",
        },
      },
      {
        name: "skills",
        label: "Core Skills & UI System",
        installed: true,
        path: "/home/operator/.gemini/antigravity-cli/skills",
        version: "3 packs",
        category: "skill",
        optional: false,
        can_auto_install: true,
        requires_elevation: false,
        install_hint: "Seed ui-system, ponytail, and tool-choice packs",
        install_commands: {
          powershell:
            "New-Item -ItemType Directory -Force \"$HOME\\.gemini\\skills\" | Out-Null; npx.cmd --yes skills@latest add vercel-labs/ui --skill ui-sdk -y",
          cmd: "mkdir \"%USERPROFILE%\\.gemini\\skills\" 2>nul & npx.cmd --yes skills@latest add vercel-labs/ui --skill ui-sdk -y",
          bash: "mkdir -p \"$HOME/.gemini/skills\" && npx --yes skills@latest add vercel-labs/ui --skill ui-sdk -y",
        },
      },
    ],
    skills_installed: true,
    skills_count: 3,
    docker_daemon_running: true,
    managed_fleet_dir: "/home/operator/.agy-fleet/containers",
    managed_fleet_ready: true,
    container_clis: ["agy", "claude", "codex"],
    container_browser_qa: true,
    model_overrides: {},
    agents_dir: "/home/operator/.gemini/config/agents",
    agents_configured_count: BUILTIN_AGENT_PRESETS.length,
    claude_agents_synced: true,
    codex_agents_synced: true,
    onboarding_completed: true,
    needs_onboarding: false,
  };
}

function cloneEnvReport(env: EnvironmentReport): EnvironmentReport {
  return {
    ...env,
    tools: env.tools.map((t) => ({
      ...t,
      ...(t.install_commands ? { install_commands: { ...t.install_commands } } : {}),
    })),
    ...(env.container_clis ? { container_clis: [...env.container_clis] } : {}),
    ...(env.model_overrides ? { model_overrides: { ...env.model_overrides } } : {}),
  };
}

function createInitialPreviewState(): PreviewState {
  return {
    mode: "delegate",
    preset: "pro",
    workersRunning: true,
    warmedRoles: new Set<string>(),
    dispatchSeq: 1,
    envReport: createDefaultPreviewEnvironment(),
    agentProfiles: BUILTIN_AGENT_PRESETS.map((p) => ({ ...p, tools: [...p.tools] })),
  };
}

interface ActivePreviewDispatch {
  timer: ReturnType<typeof setTimeout>;
  cancel: () => void;
}

let previewState: PreviewState = createInitialPreviewState();
let activePreviewDispatch: ActivePreviewDispatch | null = null;

export function resetPreviewState(): void {
  if (activePreviewDispatch) {
    clearTimeout(activePreviewDispatch.timer);
    activePreviewDispatch = null;
  }
  previewState = createInitialPreviewState();
}

interface ModelPair {
  model: string;
  model_short: string;
}

const DOCKER_WORKER_MODELS: Record<FleetPreset, Record<string, ModelPair>> = {
  pro: {
    designer: { model: "gemini-helium-high", model_short: "helium-high" },
    frontend: { model: "gemini-4-neon-medium", model_short: "neon-med" },
    backend: { model: "gemini-helium-medium", model_short: "helium-med" },
    tester: { model: "gemini-helium-medium", model_short: "helium-med" },
    qa: { model: "gemini-helium-low", model_short: "helium-low" },
    reviewer: { model: "gemini-helium-high", model_short: "helium-high" },
  },
  ultra: {
    designer: { model: "gemini-helium-xhigh", model_short: "helium-xhigh" },
    frontend: { model: "gemini-4-neon-high", model_short: "neon-high" },
    backend: { model: "gemini-helium-high", model_short: "helium-high" },
    tester: { model: "gemini-helium-high", model_short: "helium-high" },
    qa: { model: "gemini-helium-medium", model_short: "helium-med" },
    reviewer: { model: "gemini-helium-xhigh", model_short: "helium-xhigh" },
  },
};

const LOCAL_WORKER_MODELS: Record<FleetPreset, Record<string, ModelPair>> = {
  pro: {
    designer: { model: "Gemini Helium (High)", model_short: "helium-high" },
    frontend: { model: "Gemini Neon (Medium)", model_short: "neon-med" },
    backend: { model: "Gemini Helium (Medium)", model_short: "helium-med" },
    tester: { model: "Gemini Helium (Medium)", model_short: "helium-med" },
    qa: { model: "Gemini Helium (Low)", model_short: "helium-low" },
    reviewer: { model: "Gemini Helium (High)", model_short: "helium-high" },
  },
  ultra: {
    designer: { model: "Gemini Helium (XHigh)", model_short: "helium-xhigh" },
    frontend: { model: "Gemini Neon (High)", model_short: "neon-high" },
    backend: { model: "Gemini Helium (High)", model_short: "helium-high" },
    tester: { model: "Gemini Helium (High)", model_short: "helium-high" },
    qa: { model: "Gemini Helium (Medium)", model_short: "helium-med" },
    reviewer: { model: "Gemini Helium (XHigh)", model_short: "helium-xhigh" },
  },
};

const MAIN_WORKER_MODELS: Record<
  FleetPreset,
  Record<string, { model: string; model_short: string; runner: string }>
> = {
  pro: {
    designer: { model: "claude-sonnet-5-5-medium", model_short: "sonnet-5.5-m", runner: "host-agy" },
    frontend: { model: "Gemini Neon (Medium)", model_short: "neon-med", runner: "local" },
    backend: { model: "claude-sonnet-5-5-low", model_short: "sonnet-5.5-l", runner: "host-agy" },
    tester: { model: "Gemini Helium (Medium)", model_short: "helium-med", runner: "local" },
    qa: { model: "Gemini Helium (Low)", model_short: "helium-low", runner: "local" },
    reviewer: { model: "claude-opus-5-5-low", model_short: "opus-5.5-low", runner: "host-agy" },
  },
  ultra: {
    designer: { model: "claude-opus-5-5-high", model_short: "opus-5.5-hi", runner: "host-agy" },
    frontend: { model: "Gemini Neon (High)", model_short: "neon-high", runner: "local" },
    backend: { model: "claude-sonnet-5-5-high", model_short: "sonnet-5.5-h", runner: "host-agy" },
    tester: { model: "claude-sonnet-5-5-medium", model_short: "sonnet-5.5-m", runner: "host-agy" },
    qa: { model: "Gemini Helium (Medium)", model_short: "helium-med", runner: "local" },
    reviewer: { model: "claude-opus-5-5-high", model_short: "opus-5.5-hi", runner: "host-agy" },
  },
};

const MAGPIE_WORKER_MODELS: Record<
  FleetPreset,
  Record<string, { model: string; model_short: string; runner: string; magpieProvider: string }>
> = {
  pro: {
    designer: {
      model: "claude:aws-quick/balanced[1m]",
      model_short: "cc:aq-bal",
      runner: "claude",
      magpieProvider: "aws-quick",
    },
    backend: {
      model: "claude:aws-quick/balanced[1m]",
      model_short: "cc:aq-bal",
      runner: "claude",
      magpieProvider: "aws-quick",
    },
    tester: {
      model: "codex:gpt-6-luna-med",
      model_short: "cx:luna-med",
      runner: "codex",
      magpieProvider: "codex",
    },
    reviewer: {
      model: "grok:grok-4.7-med",
      model_short: "gk:grok-4.7",
      runner: "grok",
      magpieProvider: "grok",
    },
  },
  ultra: {
    designer: {
      model: "claude:aws-quick/smart[1m]",
      model_short: "cc:aq-smart",
      runner: "claude",
      magpieProvider: "aws-quick",
    },
    backend: {
      model: "claude:aws-quick/balanced[1m]",
      model_short: "cc:aq-bal",
      runner: "claude",
      magpieProvider: "aws-quick",
    },
    tester: {
      model: "codex:gpt-6-luna-high",
      model_short: "cx:luna-hi",
      runner: "codex",
      magpieProvider: "codex",
    },
    reviewer: {
      model: "grok:4.7-500k-high",
      model_short: "gk:4.7-500k",
      runner: "grok",
      magpieProvider: "grok",
    },
  },
};

function modelFor(
  seed: PreviewMemberSeed,
  mode: FleetMode,
  preset: FleetPreset
): {
  model: string;
  model_short: string;
  docker_model?: string;
  runner: string;
  magpie_provider?: string;
  magpie_user?: string | null;
} {
  if (seed.is_host) {
    return preset === "ultra"
      ? { model: "Gemini Carbon (High)", model_short: "carbon-high", runner: "host" }
      : { model: "Gemini Neon (High)", model_short: "neon-high", runner: "host" };
  }

  const dockerEntry =
    DOCKER_WORKER_MODELS[preset][seed.role] ?? {
      model: "gemini-helium-medium",
      model_short: "helium-med",
    };

  if (mode === "magpie") {
    const magpieEntry = MAGPIE_WORKER_MODELS[preset][seed.role];
    if (magpieEntry) {
      return {
        model: magpieEntry.model,
        model_short: magpieEntry.model_short,
        docker_model: dockerEntry.model,
        runner: magpieEntry.runner,
        magpie_provider: magpieEntry.magpieProvider,
        magpie_user: seed.magpieUser ?? null,
      };
    }
    return {
      model: dockerEntry.model,
      model_short: dockerEntry.model_short,
      runner: "docker",
    };
  }

  if (mode === "pro-only") {
    if (seed.role === "frontend") {
      return {
        model: dockerEntry.model,
        model_short: dockerEntry.model_short,
        runner: "docker",
      };
    }
    const localEntry =
      LOCAL_WORKER_MODELS[preset][seed.role] ?? { model: "inherit", model_short: "inherit" };
    return {
      model: localEntry.model,
      model_short: localEntry.model_short,
      runner: "local",
    };
  }

  if (mode === "main") {
    const mainEntry =
      MAIN_WORKER_MODELS[preset][seed.role] ?? {
        model: "inherit",
        model_short: "inherit",
        runner: "local",
      };
    return {
      model: mainEntry.model,
      model_short: mainEntry.model_short,
      runner: mainEntry.runner,
    };
  }

  return {
    model: dockerEntry.model,
    model_short: dockerEntry.model_short,
    runner: "docker",
  };
}

function buildPreviewSnapshot(): FleetSnapshot {
  const { mode, preset, workersRunning, warmedRoles } = previewState;
  const explorerModel =
    mode === "magpie"
      ? preset === "ultra"
        ? "opencode:aws-quick/fast-med"
        : "opencode:aws-quick/fast-low"
      : preset === "ultra"
        ? "Gemini Helium (Medium)"
        : "Gemini Helium (Low)";
  const explorerShort =
    mode === "magpie"
      ? "oc:aq-fast"
      : preset === "ultra"
        ? "helium-med"
        : "helium-low";
  const explorerTier = preset;

  const entries: FleetEntry[] = PREVIEW_MEMBERS.map((seed) => {
    const running = seed.is_host ? true : workersRunning;
    const resolved = modelFor(seed, mode, preset);
    const localReady =
      !seed.is_host &&
      (mode === "main" || (mode === "pro-only" && seed.role !== "frontend"));
    const magpieReady =
      !seed.is_host && mode === "magpie" && Boolean(resolved.magpie_provider);
    const effectiveReady = running || localReady || magpieReady;
    const authed = effectiveReady;
    const isWarmed = warmedRoles.has(seed.role);

    const g5h = running ? (isWarmed ? Math.max(seed.gemini5h - 2, 10) : seed.gemini5h) : null;
    const gW = running ? seed.geminiW : null;
    const o5h = running ? seed.other5h : null;
    const oW = running ? seed.otherW : null;

    const minPct = [g5h, gW, o5h, oW].reduce<number | null>((acc, v) => {
      if (v === null) return acc;
      return acc === null ? v : Math.min(acc, v);
    }, null);

    let state_label = "ready";
    let state_severity: FleetEntry["state_severity"] = "ok";
    let guidance = "";
    let guidance_severity: FleetEntry["guidance_severity"] = "ok";

    if (!effectiveReady) {
      state_label = "STOPPED";
      state_severity = "err";
      guidance = "Container is stopped. Start the fleet with `agy-fleet up`.";
      guidance_severity = "err";
    } else if (minPct !== null && minPct < 15) {
      state_label = "LOW";
      state_severity = "warn";
      guidance = "5H or weekly quota below 15%. Wait for reset or switch mode.";
      guidance_severity = "warn";
    }

    return {
      role: seed.role,
      name: seed.name,
      agent: seed.agent,
      label: seed.is_host ? "main (host)" : `${seed.name} / ${seed.role}`,
      state_label,
      state_severity,
      guidance,
      guidance_severity,
      is_host: seed.is_host,
      container: seed.container,
      mount_mode: seed.is_host ? "host" : "rw",
      running,
      keyring_ok: running,
      authed,
      local_ready: localReady,
      magpie_ready: magpieReady,
      email: running ? seed.email : seed.email,
      model: resolved.model,
      model_short: resolved.model_short,
      docker_model: resolved.docker_model,
      runner: resolved.runner,
      magpie_provider: resolved.magpie_provider,
      magpie_user: resolved.magpie_user,
      quotas: {
        gemini_5h: {
          pct: g5h,
          reset: running ? "Today 16:00" : "",
          reset_formatted: running
            ? isWarmed
              ? "Today 16:30 | 4h 58m"
              : "Today 16:00 | 3h 12m"
            : "—",
        },
        gemini_weekly: {
          pct: gW,
          reset: running ? "Mon 09:00" : "",
          reset_formatted: running ? "Mon 09:00 | 2d 14h" : "—",
        },
        other_5h: {
          pct: o5h,
          reset: running ? "Today 15:45" : "",
          reset_formatted: running ? "Today 15:45 | 2h 57m" : "—",
        },
        other_weekly: {
          pct: oW,
          reset: running ? "Tue 09:00" : "",
          reset_formatted: running ? "Tue 09:00 | 3d 14h" : "—",
        },
      },
      duplicate_with: [],
      error: null,
    };
  });

  const customEntries: FleetEntry[] = previewState.agentProfiles
    .filter((p) => !p.is_builtin && p.installed)
    .map((p) => ({
      role: p.slug,
      name: p.name,
      agent: p.slug,
      label: `${p.name} / ${p.role}`,
      state_label: "READY",
      state_severity: "ok",
      guidance: p.description,
      guidance_severity: "ok",
      is_host: false,
      container: "local-agent",
      mount_mode: "local",
      running: true,
      keyring_ok: true,
      authed: true,
      email: null,
      model: p.model,
      model_short: p.model,
      runner: "local-cli",
      quotas: {
        gemini_5h: { pct: null, reset: "", reset_formatted: "—" },
        gemini_weekly: { pct: null, reset: "", reset_formatted: "—" },
        other_5h: { pct: null, reset: "", reset_formatted: "—" },
        other_weekly: { pct: null, reset: "", reset_formatted: "—" },
      },
      duplicate_with: [],
      error: null,
    }));

  const allEntries = [...entries, ...customEntries];
  const workerEntries = allEntries.filter((e) => !e.is_host);
  const runningCount = workerEntries.filter((e) => e.running).length;
  const authedCount = workerEntries.filter((e) => e.authed).length;

  const alerts: string[] = [];
  const stoppedDockerCount = workerEntries.filter(
    (e) => !e.running && !e.local_ready && !e.magpie_ready
  ).length;
  if (stoppedDockerCount > 0) {
    alerts.push(
      `STOPPED: ${stoppedDockerCount}/${workerEntries.length} worker containers not running`
    );
  }

  return {
    preset,
    mode,
    explorer_tier: explorerTier,
    explorer_model: explorerModel,
    explorer_short: explorerShort,
    fetched_at: new Date().toISOString(),
    magpie:
      mode === "magpie"
        ? {
            running: true,
            url: "http://127.0.0.1:8317",
            providers: { "aws-quick": true, codex: true, grok: true },
          }
        : null,
    summary: {
      workers_total: workerEntries.length,
      workers_running: runningCount,
      workers_authed: authedCount,
    },
    duplicates: [],
    alerts,
    entries: allEntries,
  };
}

export async function fleetStatus(forceRefresh = false): Promise<FleetSnapshot> {
  if (isTauriRuntime()) {
    return invoke<FleetSnapshot>("fleet_status", { forceRefresh });
  }
  return buildPreviewSnapshot();
}

export async function fleetSetMode(mode: FleetMode): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("fleet_set_mode", { mode });
  }
  previewState.mode = mode;
  return `Mode set to ${mode}`;
}

export async function fleetSetPreset(preset: FleetPreset): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("fleet_set_preset", { preset });
  }
  previewState.preset = preset;
  return `Preset set to ${preset}`;
}

export async function fleetWarmup(target: string, force = false): Promise<WarmupReport> {
  if (isTauriRuntime()) {
    return invoke<WarmupReport>("fleet_warmup", { target, force });
  }
  const snap = buildPreviewSnapshot();
  const candidates =
    target === "all"
      ? snap.entries.filter((e) => e.running && e.authed)
      : snap.entries.filter((e) => e.role === target || e.name.toLowerCase() === target.toLowerCase());

  const warmed: string[] = [];
  const skipped: WarmupItem[] = [];
  const failed: WarmupItem[] = [];
  const results: WarmupItem[] = [];

  for (const entry of candidates) {
    if (!entry.running) {
      const item: WarmupItem = { role: entry.role, action: "failed", reason: "container stopped" };
      failed.push(item);
      results.push(item);
      continue;
    }
    const alreadyWarmed = previewState.warmedRoles.has(entry.role);
    if (alreadyWarmed && !force) {
      const item: WarmupItem = { role: entry.role, action: "skipped", reason: "5H window active" };
      skipped.push(item);
      results.push(item);
      continue;
    }
    previewState.warmedRoles.add(entry.role);
    warmed.push(entry.role);
    results.push({ role: entry.role, action: "warmed", reason: "5H window started" });
  }

  return {
    target,
    model: snap.explorer_model,
    warmed,
    skipped,
    failed,
    results,
  };
}

export async function fleetLifecycle(action: "up" | "restart" | "down"): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("fleet_lifecycle", { action });
  }
  previewState.workersRunning = action !== "down";
  return action === "down"
    ? "Stopped 6 worker containers"
    : action === "up"
      ? "Started 6/6 worker containers"
      : "Restarted 6/6 worker containers";
}

export async function fleetClean(keepRecent = 10, dryRun = false): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("fleet_clean", { keepRecent, dryRun });
  }
  return dryRun
    ? `Dry run: would prune 4 saved conversations (keep ${keepRecent})`
    : `Pruned 4 saved conversations across 6 workers (kept ${keepRecent} recent)`;
}

export async function fleetOpenTerminalAction(
  role: string,
  action: "login" | "shell",
  cli?: string,
  useDocker?: boolean
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("fleet_open_terminal_action", {
      role,
      action,
      ...(cli ? { cli } : {}),
      ...(useDocker !== undefined ? { useDocker } : {}),
    });
  }
  const suffix = cli ? ` --cli ${cli}` : "";
  const containerHint = useDocker ? ` (docker container agy-${role})` : "";
  return `Preview mode: run \`agy-fleet ${action} ${role}${suffix}\` in a native terminal${containerHint}.`;
}

export async function fleetDispatchTask(req: DispatchRequest): Promise<DispatchResult> {
  if (isTauriRuntime()) {
    return invoke<DispatchResult>("fleet_dispatch_task", { req });
  }
  if (!req.brief.trim()) {
    return {
      status: "error",
      worker: req.worker,
      error: "Brief must not be empty",
    };
  }
  const snap = buildPreviewSnapshot();
  const entry = snap.entries.find((e) => e.role === req.worker);
  if (!entry || entry.is_host) {
    return {
      status: "error",
      worker: req.worker,
      error: `Invalid worker '${req.worker}'`,
    };
  }
  if (!entry.running) {
    return {
      status: "error",
      worker: req.worker,
      error: `Worker '${req.worker}' is stopped. Run agy-fleet up first.`,
    };
  }
  const seq = previewState.dispatchSeq++;
  const convId = req.conversation || `a1b2c3d4-000${seq}-4f10-8a11-00000000000${seq}`;
  const runner = req.force_docker ? "docker" : (entry.runner ?? "docker");
  const model = req.force_docker && entry.docker_model ? entry.docker_model : entry.model;
  return new Promise<DispatchResult>((resolve) => {
    const finish = (result: DispatchResult) => {
      activePreviewDispatch = null;
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({
        status: "SUCCESS",
        worker: entry.role,
        mode: snap.mode,
        runner,
        model,
        conversation_id: convId,
        duration_seconds: 1.42,
        response: `[preview:${entry.name}/${entry.role}] Completed task in ${req.cwd}\nBrief: ${req.brief.trim()}\nResult: Verified workspace state and reported clean checks.`,
      });
    }, 25);
    activePreviewDispatch = {
      timer,
      cancel: () => {
        clearTimeout(timer);
        finish({
          status: "CANCELLED",
          worker: entry.role,
          error: "Dispatch cancelled by user.",
        });
      },
    };
  });
}

export async function fleetCancelDispatch(): Promise<ActionResult> {
  if (isTauriRuntime()) {
    return invoke<ActionResult>("fleet_cancel_dispatch");
  }
  if (activePreviewDispatch) {
    activePreviewDispatch.cancel();
  }
  return { ok: true, message: "Cancelled active dispatch." };
}

export async function listRepoDirs(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_repo_dirs");
  }
  return [...PREVIEW_REPOS];
}

export async function fleetDetectEnvironment(): Promise<EnvironmentReport> {
  if (isTauriRuntime()) {
    return invoke<EnvironmentReport>("fleet_detect_environment");
  }
  return cloneEnvReport({
    ...previewState.envReport,
    agents_configured_count: previewState.agentProfiles.length,
  });
}

export async function fleetListAgentProfiles(): Promise<AgentProfile[]> {
  if (isTauriRuntime()) {
    return invoke<AgentProfile[]>("fleet_list_agent_profiles");
  }
  return previewState.agentProfiles.map((p) => ({ ...p, tools: [...p.tools] }));
}

export async function fleetSaveAgentProfile(
  req: SaveAgentProfileRequest
): Promise<AgentProfile> {
  if (isTauriRuntime()) {
    return invoke<AgentProfile>("fleet_save_agent_profile", { req });
  }
  const slug = req.slug.trim().toLowerCase();
  const builtinPreset = BUILTIN_AGENT_PRESETS.find((p) => p.slug === slug);

  if (req.reset_to_default && builtinPreset) {
    const resetProfile: AgentProfile = {
      ...builtinPreset,
      tools: [...builtinPreset.tools],
      customized: false,
      installed: true,
    };
    const idx = previewState.agentProfiles.findIndex((p) => p.slug === slug);
    if (idx >= 0) {
      previewState.agentProfiles[idx] = resetProfile;
    } else {
      previewState.agentProfiles.push(resetProfile);
    }
    return { ...resetProfile, tools: [...resetProfile.tools] };
  }

  const existingIdx = previewState.agentProfiles.findIndex((p) => p.slug === slug);
  const saved: AgentProfile = {
    slug,
    name: req.name.trim() || slug,
    role: req.role.trim() || slug,
    description: req.description.trim(),
    model: req.model || "inherit",
    tools: req.tools ? [...req.tools] : (builtinPreset?.tools ? [...builtinPreset.tools] : []),
    instructions: req.instructions,
    is_builtin: Boolean(builtinPreset),
    installed: true,
    customized: builtinPreset
      ? req.instructions !== builtinPreset.instructions ||
        req.name.trim() !== builtinPreset.name ||
        req.description.trim() !== builtinPreset.description ||
        (req.model || "inherit") !== builtinPreset.model
      : false,
  };

  if (existingIdx >= 0) {
    previewState.agentProfiles[existingIdx] = saved;
  } else {
    previewState.agentProfiles.push(saved);
  }
  if (req.sync_cross_cli !== undefined) {
    previewState.envReport.claude_agents_synced = req.sync_cross_cli;
    previewState.envReport.codex_agents_synced = req.sync_cross_cli;
  }
  previewState.envReport.agents_configured_count = previewState.agentProfiles.length;
  return { ...saved, tools: [...saved.tools] };
}

export async function fleetDeleteAgentProfile(slug: string): Promise<ActionResult> {
  if (isTauriRuntime()) {
    return invoke<ActionResult>("fleet_delete_agent_profile", { slug });
  }
  const normalized = slug.trim().toLowerCase();
  const target = previewState.agentProfiles.find((p) => p.slug === normalized);
  if (!target) {
    return { ok: false, message: `Agent role '${normalized}' not found.` };
  }
  if (target.is_builtin) {
    return { ok: false, message: `Cannot delete built-in role '${normalized}'.` };
  }
  previewState.agentProfiles = previewState.agentProfiles.filter((p) => p.slug !== normalized);
  previewState.envReport.agents_configured_count = previewState.agentProfiles.length;
  return { ok: true, message: `Deleted custom role '${normalized}'.` };
}

export async function fleetInstallTool(
  req: InstallToolRequest
): Promise<InstallToolResult> {
  if (isTauriRuntime()) {
    return invoke<InstallToolResult>("fleet_install_tool", { req });
  }
  const tool = previewState.envReport.tools.find((t) => t.name === req.tool);
  const cmd =
    tool?.install_commands?.bash ??
    tool?.install_hint ??
    `install ${req.tool}`;
  if (req.prefer_terminal) {
    return {
      tool: req.tool,
      ok: true,
      launched_in_terminal: true,
      command_run: cmd,
      log: `Launched terminal installer for ${req.tool}: ${cmd}`,
      env: cloneEnvReport(previewState.envReport),
    };
  }
  previewState.envReport.tools = previewState.envReport.tools.map((t) =>
    t.name === req.tool
      ? {
          ...t,
          installed: true,
          path: t.path ?? `/usr/local/bin/${t.name}`,
          version: t.version ?? "latest",
        }
      : t
  );
  if (req.tool === "skills") {
    previewState.envReport.skills_installed = true;
    previewState.envReport.skills_count = 3;
  }
  return {
    tool: req.tool,
    ok: true,
    launched_in_terminal: false,
    command_run: cmd,
    log: `$ ${cmd}\nInstalled ${req.tool} cleanly in preview mode.`,
    env: cloneEnvReport(previewState.envReport),
  };
}

export async function fleetCancelInstall(): Promise<ActionResult> {
  if (isTauriRuntime()) {
    return invoke<ActionResult>("fleet_cancel_install");
  }
  return { ok: true, message: "Cancelled active install job." };
}

export async function fleetProvisionContainers(
  req: ProvisionContainersRequest
): Promise<ProvisionContainersResult> {
  if (isTauriRuntime()) {
    return invoke<ProvisionContainersResult>("fleet_provision_containers", { req });
  }
  const fleetDir =
    previewState.envReport.managed_fleet_dir ?? "/home/operator/.agy-fleet/containers";
  const composePath = `${fleetDir}/docker-compose.yml`;
  previewState.envReport.container_clis = [...req.clis];
  previewState.envReport.container_browser_qa = req.agent_browser;
  previewState.envReport.managed_fleet_ready = true;
  if (req.spawn_now && !req.prefer_terminal) {
    previewState.workersRunning = true;
  }
  const roles = PREVIEW_MEMBERS.filter((m) => !m.is_host);
  const containers: ContainerRoleStatus[] = roles.map((m) => ({
    role: m.role,
    name: m.name,
    container: m.container,
    running: req.spawn_now ? true : previewState.workersRunning,
  }));
  const cliList = req.clis.length > 0 ? req.clis.join(", ") : "agy";
  const log = req.prefer_terminal
    ? `Opened terminal to build and spawn containers with CLIs: ${cliList}`
    : req.spawn_now
      ? `Generated ${composePath} (CLIs: ${cliList}${req.agent_browser ? ", agent-browser" : ""}) and spawned 6/6 worker containers.`
      : `Generated ${composePath} (CLIs: ${cliList}${req.agent_browser ? ", agent-browser" : ""}).`;
  return {
    ok: true,
    launched_in_terminal: Boolean(req.prefer_terminal),
    fleet_dir: fleetDir,
    compose_path: composePath,
    clis: [...req.clis],
    containers,
    log,
    env: cloneEnvReport(previewState.envReport),
  };
}

export async function fleetCompleteOnboarding(
  req: OnboardingSetupRequest
): Promise<EnvironmentReport> {
  if (isTauriRuntime()) {
    return invoke<EnvironmentReport>("fleet_complete_onboarding", { req });
  }
  previewState.mode = req.mode;
  previewState.preset = req.preset;
  previewState.envReport = {
    ...previewState.envReport,
    repos_root: req.repos_root.trim() || previewState.envReport.repos_root,
    repos_root_exists: true,
    preferred_cli: req.preferred_cli,
    windows_use_wsl: req.windows_use_wsl,
    claude_agents_synced: req.sync_cross_cli,
    codex_agents_synced: req.sync_cross_cli,
    onboarding_completed: true,
    needs_onboarding: false,
    ...(req.container_clis ? { container_clis: [...req.container_clis] } : {}),
    ...(req.container_browser_qa !== undefined
      ? { container_browser_qa: req.container_browser_qa }
      : {}),
    ...(req.model_overrides ? { model_overrides: { ...req.model_overrides } } : {}),
    agents_configured_count: previewState.agentProfiles.length,
  };
  return cloneEnvReport(previewState.envReport);
}

export async function forceQuitApp(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("force_quit_app");
  }
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().minimize();
  } catch {
    // Ignore when unavailable outside native window host
  }
}

export async function toggleMaximizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().toggleMaximize();
  } catch {
    // Ignore when unavailable outside native window host
  }
}

export async function isWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

export async function startWindowDrag(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().startDragging();
  } catch {
    // Ignore when drag cannot initiate
  }
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().close();
  } catch {
    await forceQuitApp();
  }
}
