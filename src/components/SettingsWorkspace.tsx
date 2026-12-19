import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import {
  Bot,
  Box,
  Check,
  ChevronDown,
  FolderOpen,
  GitBranch,
  Moon,
  Rocket,
  SlidersHorizontal,
  Sun,
  Terminal,
  Wrench,
} from "lucide-react";
import { fleetCompleteOnboarding, fleetListAgentProfiles } from "../bridge";
import { ExeggcubeLogo } from "./ExeggcubeLogo";
import type {
  ColorMode,
  EnvironmentReport,
  FleetMode,
  FleetPreset,
  FleetSnapshot,
  SettingsSection,
} from "../types";
import { ContainersPanel } from "./panels/ContainersPanel";
import {
  DOCKER_ROLE_LIST,
  RUNNER_OPTIONS,
  type ToolchainInstallerController,
} from "./panels/setupCatalog";
import { ToolchainPanel } from "./panels/ToolchainPanel";
import { TopologyPanel } from "./panels/TopologyPanel";

const AgentStudioPanel = lazy(() =>
  import("./panels/AgentStudioPanel").then((m) => ({ default: m.AgentStudioPanel }))
);

interface SettingsWorkspaceProps {
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  envReport: EnvironmentReport | null;
  snapshot: FleetSnapshot | null;
  colorMode: ColorMode;
  installer: ToolchainInstallerController;
  onColorModeChange: (mode: ColorMode) => void;
  onSetMode: (mode: FleetMode) => void;
  onSetPreset: (preset: FleetPreset) => void;
  onEnvUpdated: (env: EnvironmentReport) => void;
  onWorkspaceSaved: (updatedEnv: EnvironmentReport, message: string) => Promise<void> | void;
  onProfilesChanged: () => Promise<void> | void;
  onRunOnboarding: () => void;
}

export const SETTINGS_TAB_TEST_IDS: Record<SettingsSection, string> = {
  general: "settings-tab-general",
  toolchain: "settings-tab-toolchain",
  routing: "settings-tab-routing",
  docker: "settings-tab-docker",
  studio: "setup-tab-agents",
};

const SECTION_ITEMS: Array<{
  value: SettingsSection;
  label: string;
  testId: string;
  Icon: typeof SlidersHorizontal;
}> = [
  { value: "general", label: "General & Workspace", testId: SETTINGS_TAB_TEST_IDS.general, Icon: SlidersHorizontal },
  { value: "toolchain", label: "Toolchain & Skills", testId: SETTINGS_TAB_TEST_IDS.toolchain, Icon: Wrench },
  { value: "routing", label: "Routing & Models", testId: SETTINGS_TAB_TEST_IDS.routing, Icon: GitBranch },
  { value: "docker", label: "Docker & Accounts", testId: SETTINGS_TAB_TEST_IDS.docker, Icon: Box },
  { value: "studio", label: "Agent Studio", testId: SETTINGS_TAB_TEST_IDS.studio, Icon: Bot },
];

const REPO_PATH_PRESETS = ["~/repos", "~/workspace", "~/projects"];

export function SettingsWorkspace({
  section,
  onSectionChange,
  envReport,
  snapshot,
  colorMode,
  installer,
  onColorModeChange,
  onSetMode,
  onSetPreset,
  onEnvUpdated,
  onWorkspaceSaved,
  onProfilesChanged,
  onRunOnboarding,
}: SettingsWorkspaceProps) {
  const mode: FleetMode = snapshot?.mode ?? "delegate";
  const preset: FleetPreset = snapshot?.preset ?? "pro";

  const [reposRoot, setReposRoot] = useState(
    () => envReport?.repos_root || "~/repos"
  );
  const [createReposDir, setCreateReposDir] = useState(
    () => (envReport ? !envReport.repos_root_exists : true)
  );
  const [preferredCli, setPreferredCli] = useState(
    () => envReport?.preferred_cli || "agy"
  );
  const [windowsUseWsl, setWindowsUseWsl] = useState(
    () => envReport?.windows_use_wsl ?? false
  );
  const [syncCrossCli, setSyncCrossCli] = useState(() =>
    envReport ? envReport.claude_agents_synced || envReport.codex_agents_synced : true
  );
  const [containerClis, setContainerClis] = useState<string[]>(() =>
    envReport?.container_clis && envReport.container_clis.length > 0
      ? envReport.container_clis
      : ["agy", "claude", "codex"]
  );
  const [browserQa, setBrowserQa] = useState(
    () => envReport?.container_browser_qa ?? true
  );
  const [overrides, setOverrides] = useState<Record<string, string>>(
    () => envReport?.model_overrides ?? {}
  );
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [savingOverrides, setSavingOverrides] = useState(false);
  const [generalDirty, setGeneralDirty] = useState(false);
  const [containersDirty, setContainersDirty] = useState(false);
  const [overridesDirty, setOverridesDirty] = useState(false);

  useEffect(() => {
    if (!envReport) return;
    if (!generalDirty) {
      setReposRoot(envReport.repos_root || "~/repos");
      setCreateReposDir(!envReport.repos_root_exists);
      setPreferredCli(envReport.preferred_cli || "agy");
      setWindowsUseWsl(envReport.windows_use_wsl);
      setSyncCrossCli(envReport.claude_agents_synced || envReport.codex_agents_synced);
    }
    if (!containersDirty) {
      if (envReport.container_clis && envReport.container_clis.length > 0) {
        setContainerClis(envReport.container_clis);
      }
      if (envReport.container_browser_qa !== undefined) {
        setBrowserQa(envReport.container_browser_qa);
      }
    }
    if (!overridesDirty) {
      setOverrides(envReport.model_overrides ?? {});
    }
  }, [envReport, generalDirty, containersDirty, overridesDirty]);

  const dockerInstalled = useMemo(
    () => envReport?.tools.some((t) => t.name === "docker" && t.installed) ?? false,
    [envReport]
  );

  const readyToolsCount = useMemo(
    () => (envReport?.tools ?? []).filter((t) => t.installed).length,
    [envReport]
  );
  const totalToolsCount = envReport?.tools.length ?? 0;

  const runningContainersCount = useMemo(
    () =>
      DOCKER_ROLE_LIST.filter(
        (member) => snapshot?.entries.find((e) => e.role === member.role)?.running
      ).length,
    [snapshot]
  );

  const railBadgeFor = (value: SettingsSection): string => {
    switch (value) {
      case "general":
        return colorMode.toUpperCase();
      case "toolchain":
        return `${readyToolsCount}/${totalToolsCount}`;
      case "routing":
        return mode.toUpperCase();
      case "docker":
        return `${runningContainersCount}/${DOCKER_ROLE_LIST.length}`;
      case "studio":
        return "AGENTS";
    }
  };

  const platformReadout = envReport
    ? `${envReport.os}${envReport.arch ? ` / ${envReport.arch}` : ""}`
    : "Detecting";

  const persistConfig = async (
    nextOverrides: Record<string, string>,
    successMsg: string,
    setBusy: (busy: boolean) => void
  ) => {
    if (!snapshot) {
      toast.error("Waiting for fleet status probe before saving settings.");
      return;
    }
    setBusy(true);
    try {
      const profiles = await fleetListAgentProfiles().catch(() => []);
      const cleanOverrides: Record<string, string> = {};
      for (const [role, val] of Object.entries(nextOverrides)) {
        if (val && val !== "default") cleanOverrides[role] = val;
      }
      const updatedEnv = await fleetCompleteOnboarding({
        repos_root: reposRoot.trim(),
        create_repos_dir: createReposDir,
        mode: snapshot.mode,
        preset: snapshot.preset,
        preferred_cli: preferredCli,
        windows_use_wsl: windowsUseWsl,
        sync_cross_cli: syncCrossCli,
        selected_slugs: profiles.map((p) => p.slug),
        container_clis: containerClis,
        container_browser_qa: browserQa,
        model_overrides: cleanOverrides,
      });
      onEnvUpdated(updatedEnv);
      setGeneralDirty(false);
      setContainersDirty(false);
      setOverridesDirty(false);
      toast.success(successMsg);
      await onWorkspaceSaved(updatedEnv, successMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-workspace" data-testid="settings-workspace">
      <Tabs
        orientation="vertical"
        value={section}
        onValueChange={(val) => {
          if (
            val === "general" ||
            val === "toolchain" ||
            val === "routing" ||
            val === "docker" ||
            val === "studio"
          ) {
            onSectionChange(val);
          }
        }}
        className="settings-tabs"
      >
        <aside className="settings-rail">
          <div className="settings-rail-header">
            <ExeggcubeLogo
              variant="horizontal"
              height={20}
              label="Exeggcube"
              className="rail-brand-horizontal"
              data-testid="settings-logo-horizontal"
            />
            <span className="kicker-pair settings-rail-kicker">
              <span>SECTOR</span>
              <span className="bay-tier-tag">PREFERENCES</span>
            </span>
            <h1 className="sr-only">Settings</h1>
          </div>

          <TabsList className="settings-rail-list" aria-label="Settings sections">
            {SECTION_ITEMS.map(({ value, label, testId, Icon }) => (
              <TabsTab
                key={value}
                value={value}
                className="settings-rail-tab"
                data-testid={testId}
              >
                <span className="settings-rail-tab-left">
                  <TabsTabIcon className="settings-rail-icon">
                    <Icon size={14} aria-hidden="true" />
                  </TabsTabIcon>
                  <span className="settings-rail-label">{label}</span>
                </span>
                <span className="settings-rail-pill tabular-nums">{railBadgeFor(value)}</span>
              </TabsTab>
            ))}
          </TabsList>

          <div className="settings-rail-footer">
            <div className="settings-rail-launchpad">
              <span className="settings-rail-launchpad-kicker">INITIALIZATION</span>
              <p className="settings-rail-launchpad-copy">
                Re-run the 5-step guided setup splash at any time.
              </p>
              <Button
                className="btn btn-compact btn-secondary settings-reopen-btn"
                onClick={onRunOnboarding}
                data-testid="reopen-onboarding-btn"
              >
                <Rocket size={13} aria-hidden="true" />
                <span>Launch Setup Wizard</span>
              </Button>
            </div>
          </div>
        </aside>

        <div className="settings-content">
          <TabsPanel value="general" className="settings-panel">
            <div className="settings-bay-header">
              <span className="kicker-pair">
                <span className="bay-sector-tag">WORKSPACE</span>
                <span className="bay-tier-tag">HOST ENVIRONMENT</span>
              </span>
              <span className="settings-bay-meta mono">
                {platformReadout}
              </span>
            </div>
            <ScrollArea className="settings-scroll" type="hover">
              <ScrollAreaViewport className="setup-scroll-viewport">
                <ScrollAreaContent className="settings-panel-inner">
                  <header className="host-plaque-card">
                    <div className="host-plaque-top">
                      <div className="settings-brand-copy">
                        <span className="kicker-pair agent-card-kicker">
                          <span>HOST BRIDGE</span>
                          <span className="bay-tier-tag">SURFACE CONSOLE</span>
                        </span>
                        <h2 className="settings-panel-title">General &amp; Workspace</h2>
                        <p className="settings-panel-desc">
                          Configure repository mounts, host CLI defaults, cross-CLI persona sync,
                          and dual-theme surface polarity.
                        </p>
                      </div>
                      <div className="settings-brand-card" data-testid="settings-brand-card">
                        <ExeggcubeLogo
                          variant="vertical"
                          height={48}
                          label="Exeggcube vertical mark"
                          className="settings-brand-vertical"
                          data-testid="settings-logo-vertical"
                        />
                      </div>
                    </div>

                    <div
                      className="host-readout-strip"
                      role="group"
                      aria-label="Host environment readout"
                    >
                      <div className="host-readout-tile">
                        <span className="host-readout-label">PLATFORM</span>
                        <span className="host-readout-value mono">{platformReadout}</span>
                      </div>
                      <div className="host-readout-tile">
                        <span className="host-readout-label">PRIMARY RUNNER</span>
                        <span className="host-readout-value mono">{preferredCli}</span>
                      </div>
                      <div className="host-readout-tile">
                        <span className="host-readout-label">MOUNT STATUS</span>
                        <span
                          className={`host-readout-value mono ${
                            envReport?.repos_root_exists ? "is-ok" : "is-warn"
                          }`}
                        >
                          {envReport ? (envReport.repos_root_exists ? "Exists" : "Missing") : "Pending"}
                        </span>
                      </div>
                      <div className="host-readout-tile">
                        <span className="host-readout-label">PERSONA SYNC</span>
                        <span
                          className={`host-readout-value mono ${
                            syncCrossCli ? "is-accent" : ""
                          }`}
                        >
                          {syncCrossCli ? "ACTIVE" : "LOCAL"}
                        </span>
                      </div>
                    </div>
                  </header>

                  <section className="theme-studio-card" aria-label="Dual-Theme Surface Studio">
                    <div className="theme-studio-header">
                      <div className="setting-row-copy">
                        <span className="kicker-pair agent-card-kicker">
                          <span>SURFACE POLARITY</span>
                          <span className="bay-tier-tag">PRIMER TOKENS</span>
                        </span>
                        <span className="setting-row-title">Dual-Theme Surface Studio</span>
                      </div>
                      <SegmentedControl
                        aria-label="Color Theme"
                        value={colorMode}
                        onValueChange={(v) => {
                          if (v === "dark" || v === "light") onColorModeChange(v);
                        }}
                        className="ui-segmented"
                      >
                        <SegmentedControlIndicator className="ui-segmented-indicator" />
                        <SegmentedControlItem value="dark" className="ui-segmented-item">
                          Dark
                        </SegmentedControlItem>
                        <SegmentedControlItem value="light" className="ui-segmented-item">
                          Light
                        </SegmentedControlItem>
                      </SegmentedControl>
                    </div>

                    <div className="theme-preview-grid">
                      <button
                        type="button"
                        className={`theme-preview-card${colorMode === "dark" ? " is-active" : ""}`}
                        aria-pressed={colorMode === "dark"}
                        onClick={() => onColorModeChange("dark")}
                      >
                        <span className="theme-wireframe is-dark" aria-hidden="true">
                          <span className="tw-bar">
                            <span className="tw-dot" />
                            <span className="tw-pill" />
                          </span>
                          <span className="tw-body">
                            <span className="tw-bay">
                              <span className="tw-row is-selected" />
                              <span className="tw-row" />
                              <span className="tw-row" />
                            </span>
                            <span className="tw-bay is-side">
                              <span className="tw-meter" />
                              <span className="tw-meter is-short" />
                            </span>
                          </span>
                        </span>
                        <span className="theme-preview-meta">
                          <span className="theme-preview-title">
                            <Moon size={12} aria-hidden="true" />
                            <span>Primer Dark</span>
                          </span>
                          <span className="theme-preview-sub mono kicker-pair" aria-hidden="true">
                            <span>OBSIDIAN</span>
                            <span>#0d1117</span>
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        className={`theme-preview-card${colorMode === "light" ? " is-active" : ""}`}
                        aria-pressed={colorMode === "light"}
                        onClick={() => onColorModeChange("light")}
                      >
                        <span className="theme-wireframe is-light" aria-hidden="true">
                          <span className="tw-bar">
                            <span className="tw-dot" />
                            <span className="tw-pill" />
                          </span>
                          <span className="tw-body">
                            <span className="tw-bay">
                              <span className="tw-row is-selected" />
                              <span className="tw-row" />
                              <span className="tw-row" />
                            </span>
                            <span className="tw-bay is-side">
                              <span className="tw-meter" />
                              <span className="tw-meter is-short" />
                            </span>
                          </span>
                        </span>
                        <span className="theme-preview-meta">
                          <span className="theme-preview-title">
                            <Sun size={12} aria-hidden="true" />
                            <span>Primer Light</span>
                          </span>
                          <span className="theme-preview-sub mono kicker-pair" aria-hidden="true">
                            <span>PAPER</span>
                            <span>#ffffff</span>
                          </span>
                        </span>
                      </button>
                    </div>
                  </section>

                  <div className="host-console-grid">
                    <section className="console-module-card">
                      <div className="console-module-head">
                        <span className="agent-card-kicker">
                          <FolderOpen size={11} aria-hidden="true" />
                          <span>FILESYSTEM</span>
                          <span className="bay-tier-tag">REPOSITORIES ROOT</span>
                        </span>
                        {envReport && (
                          <span
                            className={`state-badge ${
                              envReport.repos_root_exists ? "sev-ok" : "sev-warn"
                            }`}
                          >
                            {envReport.repos_root_exists ? "Exists" : "Missing"}
                          </span>
                        )}
                      </div>

                      <Field className="form-field">
                        <FieldLabel className="setting-row-title">
                          Workspace Repositories Root
                        </FieldLabel>
                        <Input
                          value={reposRoot}
                          onValueChange={(val) => {
                            setGeneralDirty(true);
                            setReposRoot(val);
                          }}
                          className="form-input mono console-well-input"
                          placeholder="~/repos"
                          disabled={savingGeneral}
                          data-testid="settings-repos-root-input"
                        />
                      </Field>

                      <div
                        className="preset-path-chips"
                        role="group"
                        aria-label="Quick directory presets"
                      >
                        {REPO_PATH_PRESETS.map((dir) => (
                          <button
                            key={dir}
                            type="button"
                            className={`preset-path-chip mono${
                              reposRoot.trim() === dir ? " is-active" : ""
                            }`}
                            onClick={() => {
                              setGeneralDirty(true);
                              setReposRoot(dir);
                            }}
                          >
                            {dir}
                          </button>
                        ))}
                      </div>

                      <div className="console-switch-row">
                        <div className="setting-row-copy">
                          <span className="setting-row-title">Create folder if missing</span>
                          <span className="setting-row-desc">
                            Ensure directory exists on disk when saving
                          </span>
                        </div>
                        <Switch
                          checked={createReposDir}
                          onCheckedChange={(c) => {
                            setGeneralDirty(true);
                            setCreateReposDir(c === true);
                          }}
                          aria-label="Create folder if missing"
                          className="ui-switch"
                        >
                          <SwitchThumb className="ui-switch-thumb" />
                        </Switch>
                      </div>
                    </section>

                    <section className="console-module-card">
                      <div className="console-module-head">
                        <span className="agent-card-kicker">
                          <Terminal size={11} aria-hidden="true" />
                          <span>ORCHESTRATOR</span>
                          <span className="bay-tier-tag">CLI &amp; SYNC</span>
                        </span>
                      </div>

                      <Field className="form-field">
                        <FieldLabel className="setting-row-title">
                          Primary CLI Runner
                        </FieldLabel>
                        <Select
                          items={RUNNER_OPTIONS}
                          value={preferredCli}
                          onValueChange={(v) => {
                            if (v) {
                              setGeneralDirty(true);
                              setPreferredCli(v);
                            }
                          }}
                        >
                          <SelectTrigger
                            className="form-select console-well-select"
                            aria-label="Primary CLI Runner"
                          >
                            <SelectValue className="form-select-value" />
                            <ChevronDown size={13} className="select-chevron" aria-hidden="true" />
                          </SelectTrigger>
                          <SelectContent className="ui-popup select-popup" sideOffset={4}>
                            {RUNNER_OPTIONS.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value} className="select-item">
                                <SelectItemIndicator keepMounted className="select-item-indicator">
                                  <Check size={12} aria-hidden="true" />
                                </SelectItemIndicator>
                                <span className="select-item-label">{opt.label}</span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>

                      <div className="console-switch-row">
                        <div className="setting-row-copy">
                          <span className="setting-row-title">Cross-CLI Agent Sync</span>
                          <span className="sync-path-list">
                            <code className="sync-path-chip">~/.claude/agents</code>
                            <code className="sync-path-chip">~/.codex/AGENTS.md</code>
                          </span>
                        </div>
                        <Switch
                          checked={syncCrossCli}
                          onCheckedChange={(c) => {
                            setGeneralDirty(true);
                            setSyncCrossCli(c === true);
                          }}
                          aria-label="Sync agent roles to Claude Code and Codex"
                          className="ui-switch"
                        >
                          <SwitchThumb className="ui-switch-thumb" />
                        </Switch>
                      </div>

                      {envReport?.os === "windows" && (
                        <div className="console-switch-row">
                          <div className="setting-row-copy">
                            <span className="setting-row-title">Use WSL2 for Docker fleet</span>
                            <span className="setting-row-desc">
                              Route container mounts and fleet commands via WSL2
                            </span>
                          </div>
                          <Switch
                            checked={windowsUseWsl}
                            onCheckedChange={(c) => {
                              setGeneralDirty(true);
                              setWindowsUseWsl(c === true);
                            }}
                            aria-label="Use WSL2 for Docker fleet"
                            className="ui-switch"
                          >
                            <SwitchThumb className="ui-switch-thumb" />
                          </Switch>
                        </div>
                      )}
                    </section>
                  </div>

                  <div className="settings-save-bar">
                    <span className="settings-save-status mono kicker-pair">
                      {generalDirty ? (
                        <>
                          <span>UNSAVED CHANGES</span>
                          <span className="bay-tier-tag">READY TO COMMIT</span>
                        </>
                      ) : (
                        <>
                          <span>SYNCED</span>
                          <span className="bay-tier-tag">
                            {preferredCli.toUpperCase()} / {reposRoot.trim() || "~/repos"}
                          </span>
                        </>
                      )}
                    </span>
                    <Button
                      className="btn btn-md btn-primary"
                      onClick={() =>
                        void persistConfig(
                          overrides,
                          `Workspace settings saved (${preferredCli})`,
                          setSavingGeneral
                        )
                      }
                      disabled={savingGeneral}
                      data-testid="save-workspace-settings-btn"
                    >
                      <span>{savingGeneral ? "Saving…" : "Save Workspace Settings"}</span>
                    </Button>
                  </div>
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
                <ScrollAreaThumb className="scroll-thumb" />
              </ScrollAreaScrollbar>
            </ScrollArea>
          </TabsPanel>

          <TabsPanel value="toolchain" className="settings-panel">
            <div className="settings-bay-header">
              <span className="kicker-pair">
                <span className="bay-sector-tag">DIAGNOSTICS</span>
                <span className="bay-tier-tag">TOOLCHAIN &amp; SKILLS</span>
              </span>
              <span className="settings-bay-meta mono tabular-nums">
                {readyToolsCount}/{totalToolsCount} READY
              </span>
            </div>
            <ScrollArea className="settings-scroll" type="hover">
              <ScrollAreaViewport className="setup-scroll-viewport">
                <ScrollAreaContent className="settings-panel-inner">
                  <header className="settings-panel-header">
                    <h2 className="settings-panel-title">Toolchain &amp; Skills</h2>
                    <p className="settings-panel-desc">
                      Manage host runtimes, AI CLIs, core skills, and copyable zero-git install
                      commands.
                    </p>
                  </header>
                  <ToolchainPanel env={envReport} installer={installer} />
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
                <ScrollAreaThumb className="scroll-thumb" />
              </ScrollAreaScrollbar>
            </ScrollArea>
          </TabsPanel>

          <TabsPanel value="routing" className="settings-panel">
            <div className="settings-bay-header">
              <span className="kicker-pair">
                <span className="bay-sector-tag">TOPOLOGY</span>
                <span className="bay-tier-tag">SIGNAL ROUTING &amp; MODELS</span>
              </span>
              <span className="settings-bay-meta mono">
                {mode.toUpperCase()} / {preset.toUpperCase()}
              </span>
            </div>
            <ScrollArea className="settings-scroll" type="hover">
              <ScrollAreaViewport className="setup-scroll-viewport">
                <ScrollAreaContent className="settings-panel-inner">
                  <header className="settings-panel-header">
                    <h2 className="settings-panel-title">Routing &amp; Role Models</h2>
                    <p className="settings-panel-desc">
                      Mode and preset switch immediately. Override individual specialist models and
                      save when ready.
                    </p>
                  </header>
                  <TopologyPanel
                    mode={mode}
                    preset={preset}
                    overrides={overrides}
                    dockerInstalled={dockerInstalled}
                    onModeChange={onSetMode}
                    onPresetChange={onSetPreset}
                    onOverrideChange={(role, model) => {
                      setOverridesDirty(true);
                      setOverrides((prev) => ({ ...prev, [role]: model }));
                    }}
                    onResetOverrides={() => {
                      setOverridesDirty(true);
                      setOverrides({});
                    }}
                    onSaveOverrides={() =>
                      void persistConfig(
                        overrides,
                        "Routing model overrides saved",
                        setSavingOverrides
                      )
                    }
                    overridesDirty={overridesDirty}
                    savingOverrides={savingOverrides}
                  />
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
                <ScrollAreaThumb className="scroll-thumb" />
              </ScrollAreaScrollbar>
            </ScrollArea>
          </TabsPanel>

          <TabsPanel value="docker" className="settings-panel">
            <div className="settings-bay-header">
              <span className="kicker-pair">
                <span className="bay-sector-tag">CONTAINERS</span>
                <span className="bay-tier-tag">MULTI-ACCOUNT RACK</span>
              </span>
              <span className="settings-bay-meta mono tabular-nums">
                {runningContainersCount}/{DOCKER_ROLE_LIST.length} ONLINE
              </span>
            </div>
            <ScrollArea className="settings-scroll" type="hover">
              <ScrollAreaViewport className="setup-scroll-viewport">
                <ScrollAreaContent className="settings-panel-inner">
                  <header className="settings-panel-header">
                    <h2 className="settings-panel-title">Docker &amp; Multi-Account</h2>
                    <p className="settings-panel-desc">
                      Build isolated role containers with selected CLIs and sign each worker into
                      its own account.
                    </p>
                  </header>
                  <ContainersPanel
                    env={envReport}
                    snapshot={snapshot}
                    mode={mode}
                    reposRoot={reposRoot}
                    selectedClis={containerClis}
                    browserQa={browserQa}
                    onSelectedClisChange={(next) => {
                      setContainersDirty(true);
                      setContainerClis(next);
                    }}
                    onBrowserQaChange={(next) => {
                      setContainersDirty(true);
                      setBrowserQa(next);
                    }}
                    onEnvUpdated={(nextEnv) => {
                      setContainersDirty(false);
                      onEnvUpdated(nextEnv);
                    }}
                    onSwitchMode={onSetMode}
                    onGoToToolchain={() => onSectionChange("toolchain")}
                    onAfterProvision={onProfilesChanged}
                  />
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
                <ScrollAreaThumb className="scroll-thumb" />
              </ScrollAreaScrollbar>
            </ScrollArea>
          </TabsPanel>

          <TabsPanel value="studio" className="settings-panel settings-panel-bleed">
            <Suspense fallback={null}>
              <AgentStudioPanel onProfilesChanged={onProfilesChanged} />
            </Suspense>
          </TabsPanel>
        </div>
      </Tabs>
    </div>
  );
}
