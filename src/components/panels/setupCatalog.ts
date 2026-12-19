import { useCallback, useRef, useState } from "react";
import { toast } from "@ui-sdk/react/toast";
import {
  fleetCancelInstall,
  fleetDetectEnvironment,
  fleetInstallTool,
} from "../../bridge";
import type { CliToolStatus, EnvironmentReport, FleetMode, FleetPreset } from "../../types";

export type ShellKind = "powershell" | "cmd" | "bash";

export interface RoleMeta {
  role: string;
  name: string;
  slug: string;
  container: string | null;
}

export const FLEET_ROLES_8: RoleMeta[] = [
  { role: "main", name: "Main", slug: "main", container: null },
  { role: "designer", name: "Isagani", slug: "isagani", container: "agy-designer" },
  { role: "frontend", name: "Angkatan", slug: "angkatan", container: "agy-frontend" },
  { role: "backend", name: "Ricardo", slug: "ricardo", container: "agy-backend" },
  { role: "tester", name: "Danilo", slug: "danilo", container: "agy-tester" },
  { role: "qa", name: "Tala", slug: "tala", container: "agy-qa" },
  { role: "reviewer", name: "Magat", slug: "magat", container: "agy-reviewer" },
  { role: "explorer", name: "Bagtas", slug: "bagtas", container: null },
];

export const DOCKER_ROLE_LIST = FLEET_ROLES_8.filter((r) => r.container !== null);

export const RUNNER_OPTIONS = [
  { value: "agy", label: "Antigravity CLI (agy)" },
  { value: "claude", label: "Claude Code (claude)" },
  { value: "codex", label: "Codex CLI (codex)" },
  { value: "opencode", label: "OpenCode CLI (opencode)" },
];

export const CONTAINER_CLI_OPTIONS = [
  { value: "agy", label: "agy", detail: "Antigravity CLI" },
  { value: "claude", label: "claude", detail: "Claude Code" },
  { value: "codex", label: "codex", detail: "Codex CLI" },
  { value: "opencode", label: "opencode", detail: "OpenCode CLI" },
];

export const MODE_DESCRIPTIONS: Array<{
  value: FleetMode;
  label: string;
  summary: string;
  badge?: string;
}> = [
  {
    value: "main",
    label: "MAIN-ROLES",
    summary: "Single account on host — Claude Opus/Sonnet 5.5 + Gemini Neon/Helium, zero Docker needed.",
  },
  {
    value: "pro-only",
    label: "PRO-ONLY",
    summary: "Hybrid — 5 roles on Main + Angkatan Frontend isolated in Paid Pro Docker.",
  },
  {
    value: "delegate",
    label: "DELEGATE",
    summary: "6-Account Docker Fleet — 1 isolated container and account per specialist role.",
  },
  {
    value: "magpie",
    label: "MAGPIE",
    summary: "Multi-Provider Gateway — Claude, Codex, Grok, OpenCode + Docker Frontend/QA.",
  },
];

export const MODEL_OVERRIDE_OPTIONS = [
  { value: "default", label: "Default (Role-Tailored)" },
  { value: "gemini-helium-low", label: "Gemini Helium (Low)" },
  { value: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
  { value: "gemini-helium-high", label: "Gemini Helium (High)" },
  { value: "gemini-helium-xhigh", label: "Gemini Helium (XHigh)" },
  { value: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
  { value: "gemini-4-neon-high", label: "Gemini Neon (High)" },
  { value: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
  { value: "gemini-4-carbon-high", label: "Gemini Carbon (High)" },
  { value: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)" },
  { value: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
  { value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
  { value: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)" },
  { value: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
  { value: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
];

export const MODEL_TIER_OPTIONS = [
  { value: "inherit", label: "inherit (follow active PRO / ULTRA role preset)" },
  ...MODEL_OVERRIDE_OPTIONS.slice(1),
];

const ROLE_MODEL_PREVIEW: Record<
  FleetMode,
  Record<FleetPreset, Record<string, { runner: string; model: string }>>
> = {
  main: {
    pro: {
      main: { runner: "host", model: "Gemini Neon (High)" },
      designer: { runner: "host-agy", model: "claude-sonnet-5-5-medium" },
      frontend: { runner: "local", model: "Gemini Neon (Medium)" },
      backend: { runner: "host-agy", model: "claude-sonnet-5-5-low" },
      tester: { runner: "local", model: "Gemini Helium (Medium)" },
      qa: { runner: "local", model: "Gemini Helium (Low)" },
      reviewer: { runner: "host-agy", model: "claude-opus-5-5-low" },
      explorer: { runner: "local", model: "Gemini Helium (Low)" },
    },
    ultra: {
      main: { runner: "host", model: "Gemini Carbon (High)" },
      designer: { runner: "host-agy", model: "claude-opus-5-5-high" },
      frontend: { runner: "local", model: "Gemini Neon (High)" },
      backend: { runner: "host-agy", model: "claude-sonnet-5-5-high" },
      tester: { runner: "host-agy", model: "claude-sonnet-5-5-medium" },
      qa: { runner: "local", model: "Gemini Helium (Medium)" },
      reviewer: { runner: "host-agy", model: "claude-opus-5-5-high" },
      explorer: { runner: "local", model: "Gemini Helium (Medium)" },
    },
  },
  "pro-only": {
    pro: {
      main: { runner: "host", model: "Gemini Neon (High)" },
      designer: { runner: "local", model: "Gemini Helium (High)" },
      frontend: { runner: "docker", model: "gemini-4-neon-medium" },
      backend: { runner: "local", model: "Gemini Helium (Medium)" },
      tester: { runner: "local", model: "Gemini Helium (Medium)" },
      qa: { runner: "local", model: "Gemini Helium (Low)" },
      reviewer: { runner: "local", model: "Gemini Helium (High)" },
      explorer: { runner: "local", model: "Gemini Helium (Low)" },
    },
    ultra: {
      main: { runner: "host", model: "Gemini Carbon (High)" },
      designer: { runner: "local", model: "Gemini Helium (XHigh)" },
      frontend: { runner: "docker", model: "gemini-4-neon-high" },
      backend: { runner: "local", model: "Gemini Helium (High)" },
      tester: { runner: "local", model: "Gemini Helium (High)" },
      qa: { runner: "local", model: "Gemini Helium (Medium)" },
      reviewer: { runner: "local", model: "Gemini Helium (XHigh)" },
      explorer: { runner: "local", model: "Gemini Helium (Medium)" },
    },
  },
  delegate: {
    pro: {
      main: { runner: "host", model: "Gemini Neon (High)" },
      designer: { runner: "docker", model: "gemini-helium-high" },
      frontend: { runner: "docker", model: "gemini-4-neon-medium" },
      backend: { runner: "docker", model: "gemini-helium-medium" },
      tester: { runner: "docker", model: "gemini-helium-medium" },
      qa: { runner: "docker", model: "gemini-helium-low" },
      reviewer: { runner: "docker", model: "gemini-helium-high" },
      explorer: { runner: "local", model: "Gemini Helium (Low)" },
    },
    ultra: {
      main: { runner: "host", model: "Gemini Carbon (High)" },
      designer: { runner: "docker", model: "gemini-helium-xhigh" },
      frontend: { runner: "docker", model: "gemini-4-neon-high" },
      backend: { runner: "docker", model: "gemini-helium-high" },
      tester: { runner: "docker", model: "gemini-helium-high" },
      qa: { runner: "docker", model: "gemini-helium-medium" },
      reviewer: { runner: "docker", model: "gemini-helium-xhigh" },
      explorer: { runner: "local", model: "Gemini Helium (Medium)" },
    },
  },
  magpie: {
    pro: {
      main: { runner: "host", model: "Gemini Neon (High)" },
      designer: { runner: "claude", model: "claude:aws-quick/balanced[1m]" },
      frontend: { runner: "docker", model: "gemini-4-neon-medium" },
      backend: { runner: "claude", model: "claude:aws-quick/balanced[1m]" },
      tester: { runner: "codex", model: "codex:gpt-6-luna-med" },
      qa: { runner: "docker", model: "gemini-helium-low" },
      reviewer: { runner: "grok", model: "grok:grok-4.7-med" },
      explorer: { runner: "opencode", model: "opencode:aws-quick/fast-low" },
    },
    ultra: {
      main: { runner: "host", model: "Gemini Carbon (High)" },
      designer: { runner: "claude", model: "claude:aws-quick/smart[1m]" },
      frontend: { runner: "docker", model: "gemini-4-neon-high" },
      backend: { runner: "claude", model: "claude:aws-quick/balanced[1m]" },
      tester: { runner: "codex", model: "codex:gpt-6-luna-high" },
      qa: { runner: "docker", model: "gemini-helium-medium" },
      reviewer: { runner: "grok", model: "grok:4.7-500k-high" },
      explorer: { runner: "opencode", model: "opencode:aws-quick/fast-med" },
    },
  },
};

export function resolveRolePreview(
  mode: FleetMode,
  preset: FleetPreset,
  role: string,
  overrides?: Record<string, string>
): { runner: string; model: string; overridden: boolean } {
  const base = ROLE_MODEL_PREVIEW[mode][preset][role] ?? {
    runner: "local",
    model: "Gemini Helium (Medium)",
  };
  const override = overrides?.[role];
  if (override && override !== "default") {
    return { runner: base.runner, model: override, overridden: true };
  }
  return { ...base, overridden: false };
}

export function compactModelLabel(raw: string): string {
  const trimmed = raw.trim();
  const geminiDisplay = trimmed.match(/^Gemini\s+([A-Za-z0-9-]+)\s*\(([^)]+)\)$/i);
  if (geminiDisplay) {
    return `${geminiDisplay[1].toLowerCase()}-${geminiDisplay[2].toLowerCase().replace(/^medium$/, "med")}`;
  }
  return trimmed
    .replace(/^gemini-(?:4-)?/i, "")
    .replace(/^claude-/i, "")
    .replace(/-medium$/i, "-med")
    .replace(/\[1m\]$/i, "");
}

export function defaultShellTab(env: EnvironmentReport | null): ShellKind {
  return env?.os === "windows" ? "powershell" : "bash";
}

export function inferCategory(tool: CliToolStatus): "runtime" | "cli" | "skill" {
  if (tool.category === "runtime" || tool.category === "cli" || tool.category === "skill") {
    return tool.category;
  }
  if (tool.name === "node" || tool.name === "docker" || tool.name === "git") return "runtime";
  if (tool.name === "skills") return "skill";
  return "cli";
}

export function inferOptional(tool: CliToolStatus): boolean {
  if (typeof tool.optional === "boolean") return tool.optional;
  return tool.name === "git" || tool.name === "codex" || tool.name === "opencode" || tool.name === "magpie";
}

export function inferLabel(tool: CliToolStatus): string {
  if (tool.label) return tool.label;
  switch (tool.name) {
    case "node":
      return "Node.js LTS";
    case "docker":
      return "Docker Engine";
    case "git":
      return "Git";
    case "agy":
      return "Antigravity CLI";
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex CLI";
    case "opencode":
      return "OpenCode CLI";
    case "magpie":
      return "Magpie Gateway";
    case "skills":
      return "Core Skills & UI System";
    default:
      return tool.name;
  }
}

export function getShellCommand(tool: CliToolStatus, shell: ShellKind): string {
  if (tool.install_commands?.[shell]) {
    return tool.install_commands[shell];
  }
  return tool.install_hint || `Install ${tool.name}`;
}

export function getMissingEssentials(env: EnvironmentReport | null): CliToolStatus[] {
  if (!env) return [];
  return env.tools.filter((t) => !t.installed && !inferOptional(t));
}

export function normalizeAgentModel(model: string | undefined, slug: string): string {
  const raw = (model || "inherit").trim();
  if (raw === "flash" || raw === "flash_lite") {
    return slug === "angkatan" ? "gemini-4-neon-high" : "gemini-helium-medium";
  }
  if (raw === "pro") {
    return "gemini-4-neon-high";
  }
  return raw;
}

export function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export interface ToolchainInstallerController {
  installing: boolean;
  currentTool: string | null;
  completedCount: number;
  totalCount: number;
  log: string;
  failedTools: Record<string, string>;
  detecting: boolean;
  installSingle: (tool: string, preferTerminal?: boolean) => Promise<void>;
  installMissingEssentials: () => Promise<void>;
  cancel: () => Promise<void>;
  redetect: () => Promise<void>;
}

export function useToolchainInstaller(
  env: EnvironmentReport | null,
  onEnvUpdated: (next: EnvironmentReport) => void,
  onFeedback?: (message: string, tone: "neutral" | "ok" | "warn" | "err") => void
): ToolchainInstallerController {
  const [installing, setInstalling] = useState(false);
  const [currentTool, setCurrentTool] = useState<string | null>(null);
  const [completedCount, setCompletedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [log, setLog] = useState("");
  const [failedTools, setFailedTools] = useState<Record<string, string>>({});
  const [detecting, setDetecting] = useState(false);
  const cancelRef = useRef(false);

  const appendLog = useCallback((chunk: string) => {
    setLog((prev) => (prev ? `${prev}\n${chunk}` : chunk));
  }, []);

  const installSingle = useCallback(
    async (tool: string, preferTerminal = false) => {
      if (installing) return;
      cancelRef.current = false;
      setInstalling(true);
      setCurrentTool(tool);
      setCompletedCount(0);
      setTotalCount(1);
      setFailedTools((prev) => {
        if (!(tool in prev)) return prev;
        const next = { ...prev };
        delete next[tool];
        return next;
      });
      appendLog(`> Installing ${tool}${preferTerminal ? " (terminal)" : ""}…`);
      try {
        const res = await fleetInstallTool({ tool, prefer_terminal: preferTerminal });
        onEnvUpdated(res.env);
        appendLog(res.log || `Completed ${tool}`);
        if (res.ok) {
          setCompletedCount(1);
          const msg = res.launched_in_terminal
            ? `Opened terminal installer for ${tool}`
            : `Installed ${tool}`;
          onFeedback?.(msg, "ok");
          toast.success(msg);
        } else {
          setFailedTools((prev) => ({ ...prev, [tool]: res.log || "Install failed" }));
          const msg = `Failed to install ${tool}`;
          onFeedback?.(msg, "err");
          toast.error(msg);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setFailedTools((prev) => ({ ...prev, [tool]: msg }));
        appendLog(`! ${tool}: ${msg}`);
        onFeedback?.(`Install error (${tool}): ${msg}`, "err");
        toast.error(`Install error (${tool}): ${msg}`);
      } finally {
        setInstalling(false);
        setCurrentTool(null);
      }
    },
    [installing, appendLog, onEnvUpdated, onFeedback]
  );

  const installMissingEssentials = useCallback(async () => {
    const queue = getMissingEssentials(env);
    if (installing || queue.length === 0) return;
    cancelRef.current = false;
    setInstalling(true);
    setTotalCount(queue.length);
    setCompletedCount(0);
    let done = 0;

    try {
      for (const item of queue) {
        if (cancelRef.current) {
          appendLog("> Install queue cancelled.");
          break;
        }
        setCurrentTool(item.name);
        appendLog(`> [${done + 1}/${queue.length}] Installing ${item.name}…`);
        try {
          const res = await fleetInstallTool({ tool: item.name });
          onEnvUpdated(res.env);
          appendLog(res.log || `Completed ${item.name}`);
          if (res.ok) {
            setFailedTools((prev) => {
              if (!(item.name in prev)) return prev;
              const next = { ...prev };
              delete next[item.name];
              return next;
            });
          } else {
            setFailedTools((prev) => ({ ...prev, [item.name]: res.log || "Install failed" }));
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setFailedTools((prev) => ({ ...prev, [item.name]: msg }));
          appendLog(`! ${item.name}: ${msg}`);
        }
        done += 1;
        setCompletedCount(done);
      }
      if (!cancelRef.current) {
        const msg = `Processed ${done} essential tool${done === 1 ? "" : "s"}`;
        onFeedback?.(msg, "ok");
        toast.success(msg);
      }
    } finally {
      setInstalling(false);
      setCurrentTool(null);
    }
  }, [env, installing, appendLog, onEnvUpdated, onFeedback]);

  const cancel = useCallback(async () => {
    cancelRef.current = true;
    try {
      const res = await fleetCancelInstall();
      appendLog(`> ${res.message}`);
      onFeedback?.(res.message, "warn");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendLog(`! Cancel failed: ${msg}`);
    }
  }, [appendLog, onFeedback]);

  const redetect = useCallback(async () => {
    setDetecting(true);
    try {
      const next = await fleetDetectEnvironment();
      onEnvUpdated(next);
      onFeedback?.("Re-detected system toolchain", "ok");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Re-detect failed: ${msg}`);
    } finally {
      setDetecting(false);
    }
  }, [onEnvUpdated, onFeedback]);

  return {
    installing,
    currentTool,
    completedCount,
    totalCount,
    log,
    failedTools,
    detecting,
    installSingle,
    installMissingEssentials,
    cancel,
    redetect,
  };
}
