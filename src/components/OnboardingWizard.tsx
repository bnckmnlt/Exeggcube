import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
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
  Stepper,
  StepperDescription,
  StepperIndicator,
  StepperItem,
  StepperList,
  StepperNext,
  StepperPanel,
  StepperPrevious,
  StepperSeparator,
  StepperTitle,
  StepperTrigger,
} from "@ui-sdk/react/stepper";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { toast } from "@ui-sdk/react/toast";
import { ArrowLeft, ArrowRight, Check, FolderOpen, Rocket, Sparkles } from "lucide-react";
import { fleetCompleteOnboarding, fleetListAgentProfiles } from "../bridge";
import { ExeggcubeLogo } from "./ExeggcubeLogo";
import type {
  AgentProfile,
  EnvironmentReport,
  FleetMode,
  FleetPreset,
  FleetSnapshot,
} from "../types";
import { ContainersPanel } from "./panels/ContainersPanel";
import {
  compactModelLabel,
  FLEET_ROLES_8,
  getMissingEssentials,
  resolveRolePreview,
  type ToolchainInstallerController,
} from "./panels/setupCatalog";
import { ToolchainPanel } from "./panels/ToolchainPanel";
import { TopologyPanel } from "./panels/TopologyPanel";

type OnboardingStep = "welcome" | "toolchain" | "topology" | "containers" | "launch";
type OnboardingTrack = "express" | "custom";

const STEPS: Array<{ value: OnboardingStep; title: string; description: string }> = [
  { value: "welcome", title: "Welcome", description: "Track & workspace" },
  { value: "toolchain", title: "Toolchain", description: "Runtimes, CLIs & skills" },
  { value: "topology", title: "Topology", description: "Mode, preset & models" },
  { value: "containers", title: "Containers", description: "Docker & accounts" },
  { value: "launch", title: "Launch", description: "Verify & enter fleet" },
];

const ONBOARDING_PATH_PRESETS = ["~/repos", "~/workspace"];

interface OnboardingWizardProps {
  envReport: EnvironmentReport | null;
  snapshot: FleetSnapshot | null;
  initialMode: FleetMode;
  initialPreset: FleetPreset;
  installer: ToolchainInstallerController;
  onEnvUpdated: (env: EnvironmentReport) => void;
  onCompleted: (updatedEnv: EnvironmentReport, message: string) => Promise<void> | void;
}

export function OnboardingWizard({
  envReport,
  snapshot,
  initialMode,
  initialPreset,
  installer,
  onEnvUpdated,
  onCompleted,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<OnboardingStep>("welcome");
  const [track, setTrack] = useState<OnboardingTrack>("express");
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollViewportRef.current) {
      scrollViewportRef.current.scrollTop = 0;
    }
  }, [step]);

  const dockerInstalled = useMemo(
    () => envReport?.tools.some((t) => t.name === "docker" && t.installed) ?? false,
    [envReport]
  );

  const [reposRoot, setReposRoot] = useState(
    () => envReport?.repos_root || "~/repos"
  );
  const [createReposDir, setCreateReposDir] = useState(
    () => (envReport ? !envReport.repos_root_exists : true)
  );
  const [windowsUseWsl, setWindowsUseWsl] = useState(
    () => envReport?.windows_use_wsl ?? false
  );
  const [preferredCli, setPreferredCli] = useState(
    () => envReport?.preferred_cli || "agy"
  );
  const [setupMode, setSetupMode] = useState<FleetMode>(() =>
    !dockerInstalled && initialMode === "delegate" ? "main" : initialMode
  );
  const [setupPreset, setSetupPreset] = useState<FleetPreset>(initialPreset);
  const modeTouchedRef = useRef(false);
  const presetTouchedRef = useRef(false);
  const hydratedSnapshotRef = useRef(Boolean(snapshot));

  useEffect(() => {
    if (!snapshot || hydratedSnapshotRef.current) return;
    hydratedSnapshotRef.current = true;
    if (!modeTouchedRef.current) {
      setSetupMode(!dockerInstalled && snapshot.mode === "delegate" ? "main" : snapshot.mode);
    }
    if (!presetTouchedRef.current) {
      setSetupPreset(snapshot.preset);
    }
  }, [snapshot, dockerInstalled]);
  const [overrides, setOverrides] = useState<Record<string, string>>(
    () => envReport?.model_overrides ?? {}
  );
  const [containerClis, setContainerClis] = useState<string[]>(() =>
    envReport?.container_clis && envReport.container_clis.length > 0
      ? envReport.container_clis
      : ["agy", "claude", "codex"]
  );
  const [browserQa, setBrowserQa] = useState(
    () => envReport?.container_browser_qa ?? true
  );
  const [syncCrossCli, setSyncCrossCli] = useState(() =>
    envReport ? envReport.claude_agents_synced || envReport.codex_agents_synced : true
  );
  const [submitting, setSubmitting] = useState(false);

  const hydratedEnvRef = useRef(Boolean(envReport));
  useEffect(() => {
    if (!envReport || hydratedEnvRef.current) return;
    hydratedEnvRef.current = true;
    setReposRoot(envReport.repos_root || "~/repos");
    setCreateReposDir(!envReport.repos_root_exists);
    setWindowsUseWsl(envReport.windows_use_wsl);
    setPreferredCli(envReport.preferred_cli || "agy");
    setSyncCrossCli(envReport.claude_agents_synced || envReport.codex_agents_synced);
    if (envReport.container_clis && envReport.container_clis.length > 0) {
      setContainerClis(envReport.container_clis);
    }
    if (envReport.container_browser_qa !== undefined) {
      setBrowserQa(envReport.container_browser_qa);
    }
    if (envReport.model_overrides) {
      setOverrides(envReport.model_overrides);
    }
    const hasDocker = envReport.tools.some((t) => t.name === "docker" && t.installed);
    if (!hasDocker && setupMode === "delegate") {
      setSetupMode("main");
    }
  }, [envReport, hydratedEnvRef, setupMode]);

  useEffect(() => {
    let cancelled = false;
    void fleetListAgentProfiles()
      .then((list) => {
        if (!cancelled) setProfiles(list);
      })
      .catch(() => {
        // Leave selected_slugs empty if profile listing fails transiently
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const missingEssentials = useMemo(() => getMissingEssentials(envReport), [envReport]);
  const readyToolsCount = useMemo(
    () => (envReport?.tools ?? []).filter((t) => t.installed).length,
    [envReport]
  );
  const totalToolsCount = envReport?.tools.length ?? 0;
  const skillsReady = useMemo(() => {
    if (envReport?.skills_installed !== undefined) return envReport.skills_installed;
    return envReport?.tools.some((t) => t.name === "skills" && t.installed) ?? false;
  }, [envReport]);

  const effectiveMode: FleetMode =
    !modeTouchedRef.current && track === "express" && !dockerInstalled ? "main" : setupMode;

  const cleanOverrides = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [role, val] of Object.entries(overrides)) {
      if (val && val !== "default") out[role] = val;
    }
    return out;
  }, [overrides]);

  const handleComplete = useCallback(
    async (chosenTrack: OnboardingTrack) => {
      if (submitting || installer.installing) return;
      setSubmitting(true);
      const targetMode: FleetMode =
        !modeTouchedRef.current && chosenTrack === "express" && !dockerInstalled
          ? "main"
          : setupMode;
      try {
        const updatedEnv = await fleetCompleteOnboarding({
          repos_root: reposRoot.trim(),
          create_repos_dir: createReposDir,
          mode: targetMode,
          preset: setupPreset,
          preferred_cli: preferredCli,
          windows_use_wsl: windowsUseWsl,
          sync_cross_cli: syncCrossCli,
          selected_slugs: profiles.map((p) => p.slug),
          track: chosenTrack,
          container_clis: containerClis,
          container_browser_qa: browserQa,
          model_overrides: cleanOverrides,
        });
        onEnvUpdated(updatedEnv);
        const msg = `Setup applied (${targetMode.toUpperCase()} / ${setupPreset.toUpperCase()} / ${preferredCli})`;
        toast.success(msg);
        await onCompleted(updatedEnv, msg);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    },
    [
      submitting,
      installer.installing,
      dockerInstalled,
      initialMode,
      setupMode,
      reposRoot,
      createReposDir,
      setupPreset,
      preferredCli,
      windowsUseWsl,
      syncCrossCli,
      profiles,
      containerClis,
      browserQa,
      cleanOverrides,
      onEnvUpdated,
      onCompleted,
    ]
  );

  const stepIndex = STEPS.findIndex((s) => s.value === step);

  const handleAdvanceShortcut = useCallback(() => {
    if (submitting || installer.installing) return;
    if (step === "welcome" && track === "express") {
      void handleComplete("express");
      return;
    }
    if (step === "launch") {
      void handleComplete(track);
      return;
    }
    const next = STEPS[stepIndex + 1];
    if (next) setStep(next.value);
  }, [submitting, installer.installing, step, track, stepIndex, handleComplete]);

  return (
    <div
      className="onboarding-shell"
      data-testid="onboarding-wizard"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          handleAdvanceShortcut();
        }
      }}
    >
      <Stepper
        aria-label="Fleet onboarding"
        orientation="vertical"
        linear={false}
        loop={false}
        value={step}
        onValueChange={(next) => {
          if (next) setStep(next as OnboardingStep);
        }}
        className="onboarding-stepper"
      >
        <aside className="onboarding-rail">
          <div className="onboarding-rail-head">
            <ExeggcubeLogo
              variant="horizontal"
              height={22}
              label="Exeggcube"
              className="rail-brand-horizontal"
              data-testid="onboarding-logo-horizontal"
            />
            <span className="onboarding-rail-sub tabular-nums kicker-pair">
              <span>Fleet Setup</span>
              <span className="bay-tier-tag">
                Step {stepIndex + 1} of {STEPS.length}
              </span>
            </span>
            <div className="onboarding-progress-pips" aria-hidden="true">
              {STEPS.map((s, idx) => (
                <span
                  key={s.value}
                  className={`onboarding-progress-pip${
                    idx < stepIndex
                      ? " is-done"
                      : idx === stepIndex
                        ? " is-current"
                        : ""
                  }`}
                />
              ))}
            </div>
          </div>
          <StepperList className="onboarding-step-list">
            {STEPS.map((item, idx) => (
              <StepperItem key={item.value} value={item.value} className="onboarding-step-item">
                <StepperTrigger
                  className="onboarding-step-trigger"
                  title={`${item.title} — ${item.description}`}
                  data-testid={`onboarding-step-${item.value}`}
                >
                  <StepperIndicator className="onboarding-step-indicator tabular-nums">
                    {idx < stepIndex ? (
                      <Check size={12} aria-hidden="true" />
                    ) : (
                      <span>{idx + 1}</span>
                    )}
                  </StepperIndicator>
                  <span className="onboarding-step-copy">
                    <StepperTitle className="onboarding-step-title">{item.title}</StepperTitle>
                    <StepperDescription className="onboarding-step-desc">
                      {item.description}
                    </StepperDescription>
                  </span>
                </StepperTrigger>
                {idx < STEPS.length - 1 && (
                  <StepperSeparator className="onboarding-step-separator" />
                )}
              </StepperItem>
            ))}
          </StepperList>
        </aside>

        <section className="onboarding-main">
          <ScrollArea className="onboarding-scroll" type="hover">
            <ScrollAreaViewport ref={scrollViewportRef} className="setup-scroll-viewport">
              <ScrollAreaContent className="onboarding-content">
                <StepperPanel value="welcome" className="onboarding-panel">
                  <div className="onboarding-hero-card">
                    <div className="onboarding-hero">
                      <div className="onboarding-hero-copy">
                        <span className="onboarding-hero-kicker kicker-pair">
                          <span>SYSTEM INITIALIZATION</span>
                          <span className="bay-tier-tag">FLIGHT BRIEFING</span>
                        </span>
                        <ExeggcubeLogo
                          variant="vertical"
                          height={64}
                          label="Exeggcube"
                          className="onboarding-hero-logo"
                          data-testid="onboarding-logo-vertical"
                        />
                        <h1 className="onboarding-heading">Welcome to Exeggcube</h1>
                        <p className="onboarding-lead">
                          Pick a workspace, verify your local CLI toolchain, and launch your
                          coordinated cluster of 8 role-tailored specialist agents.
                        </p>
                      </div>

                      <div
                        className="squadron-preview-card"
                        role="group"
                        aria-label="Role to model preview"
                      >
                        <div className="squadron-preview-bar">
                          <span className="agent-card-kicker kicker-pair">
                            <span>SQUADRON</span>
                            <span className="bay-tier-tag">
                              {effectiveMode.toUpperCase()} / {setupPreset.toUpperCase()}
                            </span>
                          </span>
                          <span className="role-chip is-muted tabular-nums">8 UNITS</span>
                        </div>
                        <div className="squadron-preview-head">
                          <span>Slot</span>
                          <span>Member</span>
                          <span>Role</span>
                          <span>Tailored Model</span>
                        </div>
                        {FLEET_ROLES_8.map((member, idx) => {
                          const resolved = resolveRolePreview(
                            effectiveMode,
                            setupPreset,
                            member.role,
                            cleanOverrides
                          );
                          return (
                            <div className="squadron-preview-row mono" key={member.role}>
                              <span className="squadron-slot-cap tabular-nums">
                                {String(idx + 1).padStart(2, "0")}
                              </span>
                              <span className="role-preview-name">{member.name}</span>
                              <span className="role-preview-role">{member.role}</span>
                              <span className="role-preview-model" title={resolved.model}>
                                {compactModelLabel(resolved.model)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="onboarding-section">
                    <div className="onboarding-section-head">
                      <span className="agent-card-kicker kicker-pair">
                        <span>TRACK</span>
                        <span className="bay-tier-tag">DEPLOYMENT PROFILE</span>
                      </span>
                      <h2 className="section-heading">Setup Track</h2>
                    </div>
                    <RadioGroup
                      aria-label="Setup Track"
                      value={track}
                      onValueChange={(v) => {
                        if (v === "express" || v === "custom") setTrack(v);
                      }}
                      className="track-choice-grid"
                    >
                      <label
                        className="choice-card"
                        data-testid="track-card-express"
                      >
                        <div className="choice-card-top">
                          <span className="choice-card-title-group">
                            <Radio value="express" className="ui-radio">
                              <RadioIndicator className="ui-radio-indicator" />
                            </Radio>
                            <span className="choice-card-title">Express Default</span>
                          </span>
                          <span className="state-badge sev-ok">Recommended</span>
                        </div>
                        <p className="choice-card-desc">
                          Auto-seeds skills &amp; rules, configures all 7 role-tailored specialists
                          ({effectiveMode.toUpperCase()}), and launches ready to code.
                        </p>
                        <div className="track-card-meta">
                          <span className="track-micro-tag mono">AUTO-SEED</span>
                          <span className="track-micro-tag mono">ZERO-WAIT</span>
                          <span className="track-micro-tag mono">{effectiveMode.toUpperCase()}</span>
                        </div>
                      </label>

                      <label
                        className="choice-card"
                        data-testid="track-card-custom"
                      >
                        <div className="choice-card-top">
                          <span className="choice-card-title-group">
                            <Radio value="custom" className="ui-radio">
                              <RadioIndicator className="ui-radio-indicator" />
                            </Radio>
                            <span className="choice-card-title">Custom Architecture</span>
                          </span>
                          <span className="role-chip is-muted">Senior / Multi-Account</span>
                        </div>
                        <p className="choice-card-desc">
                          Step through toolchain auto-install, custom role model overrides, and
                          multi-account Docker container spawning.
                        </p>
                        <div className="track-card-meta">
                          <span className="track-micro-tag mono">PREFLIGHT</span>
                          <span className="track-micro-tag mono">OVERRIDES</span>
                          <span className="track-micro-tag mono">DOCKER</span>
                        </div>
                      </label>
                    </RadioGroup>

                    <div className="effort-reactor-deck onboarding-reactor-bar">
                      <div className="effort-reactor-main">
                        <div className="topology-preset-copy">
                          <span className="agent-card-kicker">EXPRESS EFFORT REACTOR</span>
                          <span className="setting-row-desc">
                            Baseline reasoning tier applied across all 8 fleet units
                          </span>
                        </div>
                        <SegmentedControl
                          aria-label="Express Effort Preset"
                          value={setupPreset}
                          onValueChange={(v) => {
                            if (v === "pro" || v === "ultra") {
                              presetTouchedRef.current = true;
                              setSetupPreset(v);
                            }
                          }}
                          className="ui-segmented ui-segmented-compact"
                        >
                          <SegmentedControlIndicator className="ui-segmented-indicator" />
                          <SegmentedControlItem value="pro" className="ui-segmented-item">
                            PRO / Budget
                          </SegmentedControlItem>
                          <SegmentedControlItem value="ultra" className="ui-segmented-item">
                            ULTRA / Quality
                          </SegmentedControlItem>
                        </SegmentedControl>
                      </div>
                    </div>
                  </div>

                  <div className="onboarding-section">
                    <div className="onboarding-section-head">
                      <span className="agent-card-kicker kicker-pair">
                        <span>MOUNT</span>
                        <span className="bay-tier-tag">LOCAL WORKSPACE</span>
                      </span>
                      <h2 className="section-heading">Workspace Folder</h2>
                    </div>
                    <div className="console-module-card mount-console-card">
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
                            {envReport.repos_root_exists ? "Exists" : "Will create"}
                          </span>
                        )}
                      </div>

                      <Field className="form-field">
                        <FieldLabel className="field-label">
                          Workspace Repositories Root
                        </FieldLabel>
                        <Input
                          value={reposRoot}
                          onValueChange={setReposRoot}
                          className="form-input mono console-well-input"
                          placeholder="~/repos"
                          disabled={submitting}
                          data-testid="onboarding-repos-root-input"
                        />
                      </Field>

                      <div
                        className="preset-path-chips"
                        role="group"
                        aria-label="Quick directory presets"
                      >
                        {ONBOARDING_PATH_PRESETS.map((dir) => (
                          <button
                            key={dir}
                            type="button"
                            className={`preset-path-chip mono${
                              reposRoot.trim() === dir ? " is-active" : ""
                            }`}
                            onClick={() => setReposRoot(dir)}
                          >
                            {dir}
                          </button>
                        ))}
                      </div>

                      <div className="console-switch-row">
                        <div className="setting-row-copy">
                          <span className="setting-row-title">Create folder if missing</span>
                          <span className="setting-row-desc">
                            Ensure the repositories root exists on disk before launching
                          </span>
                        </div>
                        <Switch
                          checked={createReposDir}
                          onCheckedChange={(c) => setCreateReposDir(c === true)}
                          aria-label="Create folder if missing"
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
                              Route container commands through WSL2 for faster bind mounts
                            </span>
                          </div>
                          <Switch
                            checked={windowsUseWsl}
                            onCheckedChange={(c) => setWindowsUseWsl(c === true)}
                            aria-label="Use WSL2 for Docker fleet"
                            className="ui-switch"
                          >
                            <SwitchThumb className="ui-switch-thumb" />
                          </Switch>
                        </div>
                      )}
                    </div>
                  </div>
                </StepperPanel>

                <StepperPanel value="toolchain" className="onboarding-panel">
                  <div className="onboarding-step-banner">
                    <span className="kicker-pair">
                      <span className="bay-sector-tag">STEP 02</span>
                      <span className="bay-tier-tag">DIAGNOSTIC PREFLIGHT</span>
                    </span>
                    <span className="settings-bay-meta mono tabular-nums">
                      {readyToolsCount}/{totalToolsCount} READY
                    </span>
                  </div>
                  <div className="onboarding-panel-header">
                    <h2 className="onboarding-panel-title">Toolchain &amp; Core Skills</h2>
                    <p className="onboarding-panel-desc">
                      Install missing runtimes, AI CLIs, and anti-slop UI skills directly or copy
                      zero-git shell commands for PowerShell, CMD, or Bash.
                    </p>
                  </div>
                  <ToolchainPanel env={envReport} installer={installer} />
                </StepperPanel>

                <StepperPanel value="topology" className="onboarding-panel">
                  <div className="onboarding-step-banner">
                    <span className="kicker-pair">
                      <span className="bay-sector-tag">STEP 03</span>
                      <span className="bay-tier-tag">SIGNAL TOPOLOGY</span>
                    </span>
                    <span className="settings-bay-meta mono">
                      {setupMode.toUpperCase()} / {setupPreset.toUpperCase()}
                    </span>
                  </div>
                  <div className="onboarding-panel-header">
                    <h2 className="onboarding-panel-title">Routing &amp; Role Models</h2>
                    <p className="onboarding-panel-desc">
                      Configure how tasks route across your host account, local CLIs, Magpie
                      gateway, or isolated Docker worker containers.
                    </p>
                  </div>
                  <TopologyPanel
                    mode={setupMode}
                    preset={setupPreset}
                    overrides={overrides}
                    dockerInstalled={dockerInstalled}
                    preferredCli={preferredCli}
                    showRunnerSelect
                    onModeChange={(next) => {
                      modeTouchedRef.current = true;
                      setSetupMode(next);
                    }}
                    onPresetChange={(next) => {
                      presetTouchedRef.current = true;
                      setSetupPreset(next);
                    }}
                    onPreferredCliChange={setPreferredCli}
                    onOverrideChange={(role, model) =>
                      setOverrides((prev) => ({ ...prev, [role]: model }))
                    }
                    onResetOverrides={() => setOverrides({})}
                  />
                </StepperPanel>

                <StepperPanel value="containers" className="onboarding-panel">
                  <div className="onboarding-step-banner">
                    <span className="kicker-pair">
                      <span className="bay-sector-tag">STEP 04</span>
                      <span className="bay-tier-tag">CONTAINER RACK</span>
                    </span>
                    <span className="settings-bay-meta mono">
                      {dockerInstalled ? "DOCKER DETECTED" : "DOCKER OPTIONAL"}
                    </span>
                  </div>
                  <div className="onboarding-panel-header">
                    <h2 className="onboarding-panel-title">Docker &amp; Multi-Account</h2>
                    <p className="onboarding-panel-desc">
                      Optionally build isolated role containers with multiple AI CLIs and sign
                      each worker into its own account.
                    </p>
                  </div>
                  <ContainersPanel
                    env={envReport}
                    snapshot={snapshot}
                    mode={setupMode}
                    reposRoot={reposRoot}
                    selectedClis={containerClis}
                    browserQa={browserQa}
                    onSelectedClisChange={setContainerClis}
                    onBrowserQaChange={setBrowserQa}
                    onEnvUpdated={onEnvUpdated}
                    onSwitchMode={(next) => {
                      modeTouchedRef.current = true;
                      setSetupMode(next);
                    }}
                    onGoToToolchain={() => setStep("toolchain")}
                  />
                </StepperPanel>

                <StepperPanel value="launch" className="onboarding-panel">
                  <div className="onboarding-step-banner">
                    <span className="kicker-pair">
                      <span className="bay-sector-tag">STEP 05</span>
                      <span className="bay-tier-tag">IGNITION CHECKLIST</span>
                    </span>
                    <span className="settings-bay-meta mono">
                      {effectiveMode.toUpperCase()} / {setupPreset.toUpperCase()}
                    </span>
                  </div>
                  <div className="onboarding-panel-header">
                    <h2 className="onboarding-panel-title">Launchpad Readiness</h2>
                    <p className="onboarding-panel-desc">
                      Review your workspace, toolchain, routing mode, and cross-CLI agent sync
                      before entering the Fleet Workspace.
                    </p>
                  </div>

                  <div className="launchpad-grid" data-testid="launchpad-checklist">
                    <article className="launchpad-card">
                      <div className="launchpad-card-top">
                        <span className="launchpad-label">Workspace Root</span>
                        <span className={`state-badge ${reposRoot.trim() ? "sev-ok" : "sev-warn"}`}>
                          {createReposDir && !envReport?.repos_root_exists ? "Will create" : "Ready"}
                        </span>
                      </div>
                      <span className="launchpad-value mono" title={reposRoot || "Not set"}>
                        {reposRoot || "Not set"}
                      </span>
                      <div className="launchpad-card-foot">
                        <span className="launchpad-sub mono">FILESYSTEM MOUNT</span>
                        <Button
                          className="btn btn-compact btn-ghost"
                          aria-label="Fix Workspace Root"
                          onClick={() => setStep("welcome")}
                        >
                          Fix
                        </Button>
                      </div>
                    </article>

                    <article className="launchpad-card">
                      <div className="launchpad-card-top">
                        <span className="launchpad-label">Toolchain &amp; AI CLIs</span>
                        <span
                          className={`state-badge ${
                            missingEssentials.length === 0 ? "sev-ok" : "sev-warn"
                          }`}
                        >
                          {missingEssentials.length === 0 ? "Ready" : "Action needed"}
                        </span>
                      </div>
                      <span className="launchpad-value tabular-nums">
                        {readyToolsCount}/{totalToolsCount} detected
                        {missingEssentials.length > 0
                          ? ` — ${missingEssentials.length} essential missing`
                          : " — all essentials ready"}
                      </span>
                      <div className="launchpad-card-foot">
                        <span className="launchpad-sub mono">PREFLIGHT BUS</span>
                        <Button
                          className="btn btn-compact btn-ghost"
                          aria-label="Fix Toolchain and AI CLIs"
                          onClick={() => setStep("toolchain")}
                        >
                          Fix
                        </Button>
                      </div>
                    </article>

                    <article className="launchpad-card">
                      <div className="launchpad-card-top">
                        <span className="launchpad-label">Skills &amp; UI System</span>
                        <span className={`state-badge ${skillsReady ? "sev-ok" : "sev-warn"}`}>
                          {skillsReady ? "Seeded" : "Will seed"}
                        </span>
                      </div>
                      <span className="launchpad-value">
                        ui-system, ponytail, tool-choice
                        {envReport?.skills_count ? ` (${envReport.skills_count} packs)` : ""}
                      </span>
                      <div className="launchpad-card-foot">
                        <span className="launchpad-sub mono">INSTRUCTION VAULT</span>
                        <Button
                          className="btn btn-compact btn-ghost"
                          aria-label="Fix Skills and UI System"
                          onClick={() => setStep("toolchain")}
                        >
                          Fix
                        </Button>
                      </div>
                    </article>

                    <article className="launchpad-card">
                      <div className="launchpad-card-top">
                        <span className="launchpad-label">Routing Mode &amp; Preset</span>
                        <span className="state-badge sev-ok">Configured</span>
                      </div>
                      <span className="launchpad-value mono">
                        {effectiveMode.toUpperCase()} / {setupPreset.toUpperCase()} /{" "}
                        {preferredCli}
                      </span>
                      <div className="launchpad-card-foot">
                        <span className="launchpad-sub mono">SIGNAL TOPOLOGY</span>
                        <Button
                          className="btn btn-compact btn-ghost"
                          aria-label="Fix Routing Mode and Preset"
                          onClick={() => setStep("topology")}
                        >
                          Fix
                        </Button>
                      </div>
                    </article>

                    <article className="launchpad-card launchpad-card-wide">
                      <div className="launchpad-card-top">
                        <span className="launchpad-label">Docker Containers</span>
                        <span
                          className={`state-badge ${
                            envReport?.managed_fleet_ready || setupMode === "main"
                              ? "sev-ok"
                              : "sev-neutral"
                          }`}
                        >
                          {envReport?.managed_fleet_ready
                            ? "Ready"
                            : setupMode === "main"
                              ? "Optional"
                              : "Pending"}
                        </span>
                      </div>
                      <span className="launchpad-value mono">
                        {envReport?.managed_fleet_ready
                          ? `Ready (${containerClis.join(", ")})`
                          : setupMode === "main"
                            ? "Optional in MAIN-ROLES"
                            : "Not provisioned yet"}
                      </span>
                      <div className="launchpad-card-foot">
                        <span className="launchpad-sub mono">ISOLATED WORKER RACK</span>
                        <Button
                          className="btn btn-compact btn-ghost"
                          aria-label="Fix Docker Containers"
                          onClick={() => setStep("containers")}
                        >
                          Fix
                        </Button>
                      </div>
                    </article>

                    <article className="launchpad-card launchpad-card-wide launchpad-sync-card">
                      <div className="launchpad-sync-row">
                        <div className="setting-row-copy">
                          <span className="agent-card-kicker">CROSS-CLI PERSONA BRIDGE</span>
                          <span className="setting-row-title">Cross-CLI Agent Sync</span>
                          <span className="setting-row-desc sync-path-list mono">
                            <code className="sync-path-chip">~/.gemini/config/agents</code>
                            <code className="sync-path-chip">~/.claude/agents</code>
                            <code className="sync-path-chip">~/.codex/AGENTS.md</code>
                          </span>
                        </div>
                        <Switch
                          checked={syncCrossCli}
                          onCheckedChange={(c) => setSyncCrossCli(c === true)}
                          aria-label="Sync agent roles to Claude Code and Codex"
                          className="ui-switch"
                        >
                          <SwitchThumb className="ui-switch-thumb" />
                        </Switch>
                      </div>
                    </article>
                  </div>
                </StepperPanel>
              </ScrollAreaContent>
            </ScrollAreaViewport>
            <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
              <ScrollAreaThumb className="scroll-thumb" />
            </ScrollAreaScrollbar>
          </ScrollArea>

          <footer className="onboarding-footer">
            <div className="onboarding-footer-left">
              <StepperPrevious className="btn btn-md btn-ghost" disabled={submitting}>
                <ArrowLeft size={13} aria-hidden="true" />
                <span>Back</span>
              </StepperPrevious>
              <span className="onboarding-shortcut-legend" aria-hidden="true">
                <kbd className="kbd-cap">Ctrl</kbd>
                <span className="kbd-sep">+</span>
                <kbd className="kbd-cap">Enter</kbd>
                <span className="onboarding-shortcut-label">Advance</span>
              </span>
            </div>

            <div className="onboarding-footer-right">
              {step === "welcome" && track === "express" ? (
                <>
                  <Button
                    className="btn btn-md btn-secondary"
                    onClick={() => {
                      setTrack("custom");
                      setStep("toolchain");
                    }}
                    disabled={submitting || installer.installing}
                  >
                    <span>Customize</span>
                  </Button>
                  <Button
                    className="btn btn-md btn-primary"
                    onClick={() => void handleComplete("express")}
                    disabled={submitting || installer.installing}
                    data-testid="express-onboarding-btn"
                    data-agent-confirm="Applies Express workspace paths, mode, preset, and CLI agent configuration"
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>{submitting ? "Launching…" : "Express Setup & Launch"}</span>
                  </Button>
                </>
              ) : step === "launch" ? (
                <Button
                  className="btn btn-md btn-primary"
                  onClick={() => void handleComplete(track)}
                  disabled={submitting || installer.installing}
                  data-testid="complete-onboarding-btn"
                  data-agent-confirm="Applies workspace paths, mode, preset, and CLI agent configuration"
                >
                  <Rocket size={13} aria-hidden="true" />
                  <span>{submitting ? "Launching…" : "Launch Fleet Workspace"}</span>
                </Button>
              ) : (
                <StepperNext className="btn btn-md btn-primary" disabled={submitting}>
                  <span>Continue</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </StepperNext>
              )}
            </div>
          </footer>
        </section>
      </Stepper>
    </div>
  );
}
