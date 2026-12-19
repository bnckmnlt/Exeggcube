import { Button } from "@ui-sdk/react/button";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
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
import { Check, ChevronDown, RotateCcw } from "lucide-react";
import type { FleetMode, FleetPreset } from "../../types";
import {
  FLEET_ROLES_8,
  MODE_DESCRIPTIONS,
  MODEL_OVERRIDE_OPTIONS,
  resolveRolePreview,
  RUNNER_OPTIONS,
} from "./setupCatalog";

interface TopologyPanelProps {
  mode: FleetMode;
  preset: FleetPreset;
  overrides: Record<string, string>;
  dockerInstalled: boolean;
  preferredCli?: string;
  showRunnerSelect?: boolean;
  onModeChange: (mode: FleetMode) => void;
  onPresetChange: (preset: FleetPreset) => void;
  onPreferredCliChange?: (cli: string) => void;
  onOverrideChange: (role: string, model: string) => void;
  onResetOverrides: () => void;
  onSaveOverrides?: () => void;
  overridesDirty?: boolean;
  savingOverrides?: boolean;
}

function ModeSchematic({ mode }: { mode: FleetMode }) {
  if (mode === "delegate") {
    return (
      <svg className="mode-schematic" width="44" height="28" viewBox="0 0 44 28" fill="none" aria-hidden="true">
        <path d="M9 14H20M20 14L26 6H29M20 14L26 14H29M20 14L26 22H29" stroke="currentColor" strokeWidth="1.2" opacity="0.5" />
        <rect x="3" y="11" width="6" height="6" rx="1.5" fill="var(--fgColor-accent)" />
        <rect x="29" y="3.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
        <rect x="36" y="3.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
        <rect x="29" y="11.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
        <rect x="36" y="11.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
        <rect x="29" y="19.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
        <rect x="36" y="19.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }
  if (mode === "magpie") {
    return (
      <svg className="mode-schematic" width="44" height="28" viewBox="0 0 44 28" fill="none" aria-hidden="true">
        <path d="M8 14H15M29 14L36 5M29 14L36 11M29 14L36 17M29 14L36 23" stroke="currentColor" strokeWidth="1.2" opacity="0.5" />
        <circle cx="5.5" cy="14" r="2.8" fill="currentColor" />
        <polygon points="22,6 29,14 22,22 15,14" stroke="var(--fgColor-accent)" strokeWidth="1.4" fill="var(--bgColor-accent-muted)" />
        <circle cx="38" cy="5" r="2.2" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="38" cy="11" r="2.2" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="38" cy="17" r="2.2" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="38" cy="23" r="2.2" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }
  if (mode === "pro-only") {
    return (
      <svg className="mode-schematic" width="44" height="28" viewBox="0 0 44 28" fill="none" aria-hidden="true">
        <path d="M12 14H28M12 14L6 6M12 14L17 6M12 14L6 22M12 14L17 22M12 14L4 14" stroke="currentColor" strokeWidth="1.2" opacity="0.45" />
        <circle cx="12" cy="14" r="3" fill="currentColor" />
        <circle cx="6" cy="6" r="1.8" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="17" cy="6" r="1.8" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="4" cy="14" r="1.8" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="6" cy="22" r="1.8" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="17" cy="22" r="1.8" stroke="currentColor" strokeWidth="1.2" />
        <polygon points="34,7 36,12 41,14 36,16 34,21 32,16 27,14 32,12" fill="var(--fgColor-accent)" />
      </svg>
    );
  }
  return (
    <svg className="mode-schematic" width="44" height="28" viewBox="0 0 44 28" fill="none" aria-hidden="true">
      <circle cx="22" cy="14" r="9.5" stroke="currentColor" strokeWidth="1" opacity="0.28" strokeDasharray="2 2" />
      <path d="M22 14L22 4.5M22 14L30.2 9.2M22 14L30.2 18.8M22 14L22 23.5M22 14L13.8 18.8M22 14L13.8 9.2" stroke="currentColor" strokeWidth="1.1" opacity="0.45" />
      <circle cx="22" cy="14" r="4.2" fill="var(--bgColor-accent-muted)" stroke="var(--fgColor-accent)" strokeWidth="1.4" />
      <circle cx="22" cy="4.5" r="2" fill="currentColor" />
      <circle cx="30.2" cy="9.2" r="2" fill="currentColor" />
      <circle cx="30.2" cy="18.8" r="2" fill="currentColor" />
      <circle cx="22" cy="23.5" r="2" fill="currentColor" />
      <circle cx="13.8" cy="18.8" r="2" fill="currentColor" />
      <circle cx="13.8" cy="9.2" r="2" fill="currentColor" />
    </svg>
  );
}

function runnerPillClass(runner: string): string {
  switch (runner) {
    case "host":
    case "host-agy":
      return "runner-pill is-host";
    case "docker":
      return "runner-pill is-docker";
    case "claude":
      return "runner-pill is-claude";
    case "codex":
      return "runner-pill is-codex";
    case "grok":
      return "runner-pill is-grok";
    case "opencode":
      return "runner-pill is-opencode";
    default:
      return "runner-pill is-local";
  }
}

export function TopologyPanel({
  mode,
  preset,
  overrides,
  dockerInstalled,
  preferredCli,
  showRunnerSelect = false,
  onModeChange,
  onPresetChange,
  onPreferredCliChange,
  onOverrideChange,
  onResetOverrides,
  onSaveOverrides,
  overridesDirty = false,
  savingOverrides = false,
}: TopologyPanelProps) {
  const hasOverrides = Object.values(overrides).some((v) => v && v !== "default");

  return (
    <div className="setup-stack">
      <div className="topology-section">
        <div className="topology-section-header">
          <h4 className="toolchain-group-title">Execution Mode</h4>
          <span className="toolchain-group-sub">
            Choose how specialists route across host runtimes, gateway providers, and Docker accounts
          </span>
        </div>
        <RadioGroup
          aria-label="Execution Mode"
          value={mode}
          onValueChange={(v) => {
            if (v) onModeChange(v as FleetMode);
          }}
          className="mode-patch-grid"
        >
          {MODE_DESCRIPTIONS.map((opt) => {
            const isRecommended = !dockerInstalled && opt.value === "main";
            return (
              <label
                className="mode-patch-card"
                key={opt.value}
                data-testid={`mode-option-${opt.value}`}
              >
                <div className="mode-patch-top">
                  <span className="mode-radio-title-row">
                    <Radio value={opt.value} className="ui-radio">
                      <RadioIndicator className="ui-radio-indicator" />
                    </Radio>
                    <span className="mode-radio-title mono">{opt.label}</span>
                  </span>
                  <ModeSchematic mode={opt.value} />
                </div>
                <span className="mode-radio-summary">{opt.summary}</span>
                {isRecommended && (
                  <div className="mode-patch-foot">
                    <span className="state-badge sev-ok">Recommended</span>
                  </div>
                )}
              </label>
            );
          })}
        </RadioGroup>
      </div>

      <section className="effort-reactor-deck" aria-label="Effort Tier Reactor Deck">
        <div className="effort-reactor-main">
          <div className="topology-preset-copy">
            <span className="kicker-pair agent-card-kicker">
              <span>REACTOR</span>
              <span className="bay-tier-tag">REASONING &amp; QUOTA PROFILE</span>
            </span>
            <h4 className="toolchain-group-title">Effort Preset</h4>
            <div className="reactor-meta-tags">
              <span className={`role-chip mono ${preset === "pro" ? "is-ok" : "is-muted"}`}>
                {preset === "pro" ? "5H SAFE QUOTA" : "BURST CAPACITY"}
              </span>
              <span className={`role-chip mono ${preset === "ultra" ? "is-accent" : "is-muted"}`}>
                {preset === "ultra" ? "DEEP REASONING TIER" : "BALANCED SPEED TIER"}
              </span>
            </div>
          </div>
          <SegmentedControl
            aria-label="Effort Preset"
            value={preset}
            onValueChange={(v) => {
              if (v === "pro" || v === "ultra") onPresetChange(v);
            }}
            className="ui-segmented"
          >
            <SegmentedControlIndicator className="ui-segmented-indicator" />
            <SegmentedControlItem
              value="pro"
              className="ui-segmented-item"
              data-testid="preset-segment-pro"
            >
              PRO / Budget (5H Safe)
            </SegmentedControlItem>
            <SegmentedControlItem
              value="ultra"
              className="ui-segmented-item"
              data-testid="preset-segment-ultra"
            >
              ULTRA / Maximum Quality
            </SegmentedControlItem>
          </SegmentedControl>
        </div>

        {showRunnerSelect && preferredCli && onPreferredCliChange && (
          <div className="effort-reactor-runner">
            <div className="setting-row-copy">
              <span className="setting-row-title">Primary CLI Runner</span>
              <span className="setting-row-desc">
                Default CLI invoked for host-side orchestration and terminal sessions
              </span>
            </div>
            <Select
              items={RUNNER_OPTIONS}
              value={preferredCli}
              onValueChange={(v) => {
                if (v) onPreferredCliChange(v);
              }}
            >
              <SelectTrigger className="form-select setting-select" aria-label="Primary CLI Runner">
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
          </div>
        )}
      </section>

      <div className="topology-section">
        <div className="topology-matrix-header">
          <div>
            <h4 className="toolchain-group-title">8-Unit Squadron Model Patchbay</h4>
            <span className="toolchain-group-sub">
              Live mapping for {mode.toUpperCase()} / {preset.toUpperCase()} — override any unit slot below
            </span>
          </div>
          <div className="topology-matrix-actions">
            <Button
              className="btn btn-compact btn-ghost"
              onClick={onResetOverrides}
              disabled={!hasOverrides}
              data-testid="reset-overrides-btn"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset Overrides</span>
            </Button>
            {onSaveOverrides && (
              <Button
                className="btn btn-compact btn-primary"
                onClick={onSaveOverrides}
                disabled={savingOverrides || !overridesDirty}
                data-testid="save-routing-btn"
              >
                <span>{savingOverrides ? "Saving…" : "Save Overrides"}</span>
              </Button>
            )}
          </div>
        </div>

        <div className="model-matrix patchbay-table" data-testid="role-model-matrix">
          <div className="model-matrix-head">
            <span>Slot</span>
            <span>Callsign</span>
            <span>Role</span>
            <span>Runner</span>
            <span>Patched Model</span>
          </div>
          {FLEET_ROLES_8.map((member, idx) => {
            const resolved = resolveRolePreview(mode, preset, member.role, overrides);
            const currentOverride = overrides[member.role] || "default";
            return (
              <div
                className="model-matrix-row"
                key={member.role}
                data-testid={`matrix-row-${member.role}`}
              >
                <span className="matrix-slot-cap tabular-nums">
                  {String(idx + 1).padStart(2, "0")}
                </span>
                <span className="model-matrix-member">{member.name}</span>
                <span className="model-matrix-role mono">{member.role}</span>
                <span className={runnerPillClass(resolved.runner)}>
                  {resolved.runner.toUpperCase()}
                </span>
                <div className="model-matrix-model-cell">
                  <Select
                    items={MODEL_OVERRIDE_OPTIONS}
                    value={currentOverride}
                    onValueChange={(v) => {
                      if (v) onOverrideChange(member.role, v);
                    }}
                  >
                    <SelectTrigger
                      className={`form-select matrix-select${
                        resolved.overridden ? " is-overridden" : ""
                      }`}
                      aria-label={`Model override for ${member.name}`}
                    >
                      <span className="form-select-value mono">
                        {resolved.model}
                      </span>
                      <ChevronDown size={12} className="select-chevron" aria-hidden="true" />
                    </SelectTrigger>
                    <SelectContent className="ui-popup select-popup" sideOffset={4}>
                      {MODEL_OVERRIDE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="select-item">
                          <SelectItemIndicator keepMounted className="select-item-indicator">
                            <Check size={12} aria-hidden="true" />
                          </SelectItemIndicator>
                          <span className="select-item-label">{opt.label}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
