import { memo, useEffect, useRef, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import {
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import { Separator } from "@ui-sdk/react/separator";
import { useShortcutHint } from "@ui-sdk/react/shortcuts";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import {
  Tooltip,
  TooltipContent,
  TooltipShortcut,
  TooltipTrigger,
} from "@ui-sdk/react/tooltip";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  Flame,
  Keyboard,
  LayoutGrid,
  Minus,
  Moon,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  Square,
  Sun,
  X,
} from "lucide-react";
import {
  closeWindow,
  minimizeWindow,
  toggleMaximizeWindow,
} from "../bridge";
import { ExeggcubeLogo } from "./ExeggcubeLogo";
import type {
  AppView,
  ColorMode,
  EnvironmentReport,
  FleetMode,
  FleetPreset,
  FleetSnapshot,
} from "../types";

export const MODE_ORDER: FleetMode[] = ["delegate", "magpie", "pro-only", "main"];

const MODE_OPTIONS: Array<{ value: FleetMode; label: string; hint: string }> = [
  { value: "delegate", label: "DELEGATE", hint: "Docker workers" },
  { value: "magpie", label: "MAGPIE", hint: "Local proxy" },
  { value: "pro-only", label: "PRO-ONLY", hint: "Pro tier" },
  { value: "main", label: "MAIN-ROLES", hint: "Host main" },
];

export function modeDisplayLabel(mode: FleetMode): string {
  switch (mode) {
    case "delegate":
      return "DELEGATE";
    case "magpie":
      return "MAGPIE";
    case "pro-only":
      return "PRO-ONLY";
    case "main":
      return "MAIN-ROLES";
  }
}

export function nextFleetMode(current: FleetMode): FleetMode {
  const idx = MODE_ORDER.indexOf(current);
  return MODE_ORDER[(idx + 1) % MODE_ORDER.length];
}

interface TopBarProps {
  activeView: AppView;
  snapshot: FleetSnapshot | null;
  envReport: EnvironmentReport | null;
  colorMode: ColorMode;
  refreshing: boolean;
  busyAction: string | null;
  isInstalling: boolean;
  isMaximized: boolean;
  onNavigateView: (view: AppView) => void;
  onSelectMode: (mode: FleetMode) => void;
  onTogglePreset: () => void;
  onOpenCommandPalette: () => void;
  onOpenShortcuts?: () => void;
  onRefresh: () => void;
  onWarmAll: () => void;
  onLifecycle: (action: "up" | "restart") => void;
  onClean: () => void;
  onToggleTheme: () => void;
  onToggleMaximizeState: () => void;
}

export const TopBar = memo(function TopBar({
  activeView,
  snapshot,
  envReport,
  colorMode,
  refreshing,
  busyAction,
  isInstalling,
  isMaximized,
  onNavigateView,
  onSelectMode,
  onTogglePreset,
  onOpenCommandPalette,
  onOpenShortcuts,
  onRefresh,
  onWarmAll,
  onLifecycle,
  onClean,
  onToggleTheme,
  onToggleMaximizeState,
}: TopBarProps) {
  const mode: FleetMode = snapshot?.mode ?? "delegate";
  const preset: FleetPreset = snapshot?.preset ?? "pro";
  const workers = snapshot ? snapshot.entries.filter((e) => !e.is_host) : [];
  const workersTotal = snapshot?.summary.workers_total ?? 6;
  const readyWorkers = snapshot
    ? workers.filter((e) => e.state_severity === "ok").length
    : 0;
  const pipCount = Math.max(6, workersTotal);
  const pipStates = Array.from({ length: pipCount }, (_, i) => {
    const worker = workers[i];
    if (!worker) return "off";
    if (worker.state_severity === "ok") return "ok";
    if (worker.state_severity === "warn") return "warn";
    if (worker.state_severity === "err") return "err";
    return "off";
  });
  const alertCount = snapshot?.alerts.length ?? 0;

  let healthTone: "ok" | "warn" | "err" | "neutral" = "neutral";
  let healthText = "Probing…";

  if (snapshot) {
    const hasErr = snapshot.entries.some((e) => !e.is_host && e.state_severity === "err");
    if (alertCount === 0 && readyWorkers === workersTotal) {
      healthTone = "ok";
      healthText = `${readyWorkers}/${workersTotal} Ready`;
    } else {
      healthTone = hasErr || readyWorkers === 0 ? "err" : "warn";
      const alertSuffix =
        alertCount > 0 ? ` / ${alertCount} ${alertCount === 1 ? "Alert" : "Alerts"}` : "";
      healthText = `${readyWorkers}/${workersTotal} Ready${alertSuffix}`;
    }
  }

  const needsStart = snapshot
    ? snapshot.entries.some(
        (e) => !e.is_host && !e.running && !e.local_ready && !e.magpie_ready
      )
    : false;
  const lifecycleAction: "up" | "restart" = needsStart ? "up" : "restart";
  const isBusy = busyAction !== null;
  const [radarSpinning, setRadarSpinning] = useState(refreshing);
  const radarRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (refreshing) {
      setRadarSpinning(true);
      return;
    }
    if (!radarSpinning) return;
    if ((radarRef.current?.getAnimations?.().length ?? 0) === 0) {
      setRadarSpinning(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setRadarSpinning(false);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [refreshing, radarSpinning]);

  const cmdHint = useShortcutHint("mod+k");
  const settingsHint = useShortcutHint("mod+,");

  const handleMaximizeClick = () => {
    void toggleMaximizeWindow().then(onToggleMaximizeState);
  };

  const magpieState: "online" | "offline" | "probing" =
    snapshot?.magpie == null
      ? "probing"
      : snapshot.magpie.running
        ? "online"
        : "offline";

  if (activeView === "onboarding") {
    return (
      <header className="topbar topbar-onboarding" aria-label="Setup status bar">
        <div className="topbar-left">
          <span className="topbar-brand-mark" data-testid="topbar-brand-logo" aria-hidden="true">
            <ExeggcubeLogo variant="symbol" size={18} small decorative />
          </span>
          <span className="onboarding-bar-label">
            <span className="status-dot dot-accent" aria-hidden="true" />
            <span>First-run setup</span>
          </span>
          {envReport && (
            <span className="role-chip" data-testid="env-platform-pill">
              {envReport.os} / {envReport.arch}
            </span>
          )}
        </div>

        <div className="topbar-drag-region" data-tauri-drag-region="" />

        <div className="topbar-right">
          {envReport?.onboarding_completed && !isInstalling && (
            <Button
              className="pill-btn pill-ghost"
              onClick={() => onNavigateView("fleet")}
              aria-label="Return to Fleet"
              data-testid="return-to-fleet-btn"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>Return to Fleet</span>
              <kbd className="pill-kbd" aria-hidden="true">
                Esc
              </kbd>
            </Button>
          )}

          <Toolbar aria-label="Window appearance" className="topbar-actions">
            <Tooltip delay={300}>
              <TooltipTrigger
                render={
                  <ToolbarButton
                    className="icon-btn"
                    onClick={onToggleTheme}
                    aria-label={
                      colorMode === "dark"
                        ? "Switch to Primer Light theme"
                        : "Switch to Primer Dark theme"
                    }
                    data-testid="theme-toggle"
                  />
                }
              >
                {colorMode === "dark" ? (
                  <Sun size={16} aria-hidden="true" />
                ) : (
                  <Moon size={16} aria-hidden="true" />
                )}
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                <span>
                  {colorMode === "dark"
                    ? "Switch to Primer Light theme"
                    : "Switch to Primer Dark theme"}
                </span>
              </TooltipContent>
            </Tooltip>
          </Toolbar>

          <Separator orientation="vertical" decorative className="topbar-divider" />

          <div className="window-controls">
            <Button
              className="win-btn"
              onClick={() => void minimizeWindow()}
              aria-label="Minimize window"
            >
              <Minus size={15} aria-hidden="true" />
            </Button>
            <Button
              className="win-btn"
              onClick={handleMaximizeClick}
              aria-label={isMaximized ? "Restore window" : "Maximize window"}
            >
              {isMaximized ? (
                <Copy size={13} aria-hidden="true" />
              ) : (
                <Square size={13} aria-hidden="true" />
              )}
            </Button>
            <Button
              className="win-btn win-btn-close"
              onClick={() => void closeWindow()}
              aria-label="Close window"
              data-agent-confirm="Closes the desktop window"
            >
              <X size={15} aria-hidden="true" />
            </Button>
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="topbar" aria-label="Fleet status bar">
      <div className="topbar-left">
        <span className="topbar-brand-mark" data-testid="topbar-brand-logo" aria-hidden="true">
          <ExeggcubeLogo variant="symbol" size={18} small decorative />
        </span>
        <span
          className={`health-pill tone-${healthTone}`}
          role="status"
          aria-live="polite"
          data-testid="health-pill"
        >
          <span className="status-dot" aria-hidden="true" />
          <span>{healthText}</span>
          <span className="health-pips" aria-hidden="true">
            {pipStates.map((st, idx) => (
              <span key={idx} className={`health-pip is-${st}`} />
            ))}
          </span>
        </span>

        {activeView === "fleet" ? (
          <>
            <Menu>
              <MenuTrigger
                className={`pill-btn mode-pill mode-${mode}`}
                disabled={!snapshot || isBusy}
                aria-label={`Routing mode ${modeDisplayLabel(mode)}`}
                data-testid="mode-switcher"
              >
                <span>{modeDisplayLabel(mode)}</span>
                <ChevronDown size={12} className="pill-chevron" aria-hidden="true" />
                <kbd className="pill-kbd" aria-hidden="true">
                  m
                </kbd>
              </MenuTrigger>
              <MenuContent
                className="ui-popup menu-popup"
                side="bottom"
                align="start"
                sideOffset={6}
              >
                <MenuRadioGroup
                  name="routing-mode"
                  value={mode}
                  onValueChange={(val) => {
                    if (val) onSelectMode(val as FleetMode);
                  }}
                >
                  <MenuGroupLabel className="menu-group-label">Routing Mode</MenuGroupLabel>
                  {MODE_OPTIONS.map((opt) => (
                    <MenuRadioItem
                      key={opt.value}
                      value={opt.value}
                      closeOnSelect
                      className="menu-item"
                    >
                      <MenuItemIndicator keepMounted className="menu-item-indicator">
                        <Check size={12} aria-hidden="true" />
                      </MenuItemIndicator>
                      <span className="menu-item-label">{opt.label}</span>
                      <span className="menu-item-hint">{opt.hint}</span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuContent>
            </Menu>

            <Tooltip shortcut="p" delay={300}>
              <TooltipTrigger
                render={
                  <Switch
                    className="preset-switch"
                    checked={preset === "ultra"}
                    onCheckedChange={() => {
                      if (!snapshot || isBusy) return;
                      onTogglePreset();
                    }}
                    aria-disabled={!snapshot || isBusy ? "true" : undefined}
                    data-disabled={!snapshot || isBusy ? "" : undefined}
                    aria-label={
                      preset === "ultra"
                        ? "ULTRA quality preset active — toggle PRO budget"
                        : "PRO budget preset active — toggle ULTRA quality"
                    }
                    data-testid="preset-toggle"
                  />
                }
              >
                <span className="preset-switch-track" aria-hidden="true">
                  <SwitchThumb className="preset-switch-thumb" />
                </span>
                <span className="preset-switch-label">{preset.toUpperCase()}</span>
                <kbd className="pill-kbd" aria-hidden="true">
                  p
                </kbd>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                <span>
                  {preset === "ultra"
                    ? "ULTRA quality engaged — switch to PRO budget"
                    : "PRO budget active — switch to ULTRA quality"}
                </span>
                <TooltipShortcut className="tooltip-kbd" />
              </TooltipContent>
            </Tooltip>

            <div className="telemetry-chip" data-testid="telemetry-chip">
              <svg
                ref={radarRef}
                className={`telemetry-radar${radarSpinning ? " is-active" : ""}`}
                onAnimationIteration={() => {
                  if (!refreshing) setRadarSpinning(false);
                }}
                width="11"
                height="11"
                viewBox="0 0 12 12"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="6"
                  cy="6"
                  r="4.5"
                  stroke="currentColor"
                  strokeOpacity="0.45"
                  strokeWidth="1"
                />
                <circle cx="6" cy="6" r="1.4" fill="currentColor" />
                <path
                  d="M6 6L9.5 2.5"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  className="telemetry-radar-sweep"
                />
              </svg>
              <span>
                bagtas:{" "}
                <span className="telemetry-val">{snapshot?.explorer_short ?? "—"}</span>
              </span>
              {mode === "magpie" && (
                <span
                  className={`telemetry-magpie is-${magpieState}`}
                  data-testid="magpie-status"
                >
                  <span className="status-dot" aria-hidden="true" />
                  <span>magpie: {magpieState === "probing" ? "probing…" : magpieState}</span>
                </span>
              )}
            </div>
          </>
        ) : (
          envReport && (
            <span className="role-chip" data-testid="env-platform-pill">
              {envReport.os} / {envReport.arch}
            </span>
          )
        )}
      </div>

      <div className="topbar-drag-region" data-tauri-drag-region="" />

      <div className="topbar-right">
        <nav className="nav-switcher" aria-label="Workspace view">
          <Button
            className={`nav-switcher-btn${activeView === "fleet" ? " is-active" : ""}`}
            onClick={() => onNavigateView("fleet")}
            aria-current={activeView === "fleet" ? "page" : undefined}
            data-testid="nav-fleet-btn"
          >
            <LayoutGrid size={13} aria-hidden="true" />
            <span>Fleet</span>
          </Button>
          <Tooltip shortcut="mod+," delay={300}>
            <TooltipTrigger
              render={
                <Button
                  className={`nav-switcher-btn${activeView === "settings" ? " is-active" : ""}`}
                  onClick={() => onNavigateView("settings")}
                  aria-current={activeView === "settings" ? "page" : undefined}
                  aria-label="Settings"
                  data-testid="setup-wizard-trigger"
                />
              }
            >
              <span className="nav-switcher-inner" data-testid="nav-settings-btn">
                <Settings size={13} aria-hidden="true" />
                <span>Settings</span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
              <span>Settings &amp; Agent Studio</span>
              <kbd className="tooltip-kbd">{settingsHint.text}</kbd>
            </TooltipContent>
          </Tooltip>
        </nav>

        <Tooltip shortcut="mod+k" delay={300}>
          <TooltipTrigger
            render={
              <Button
                className="pill-btn pill-ghost cmd-pill"
                onClick={onOpenCommandPalette}
                aria-label="Open command palette"
                data-testid="command-palette-trigger"
              />
            }
          >
            <Search size={13} aria-hidden="true" />
            <kbd className="pill-kbd" aria-hidden="true">
              {cmdHint.text}
            </kbd>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
            <span>Command palette</span>
            <TooltipShortcut className="tooltip-kbd" />
          </TooltipContent>
        </Tooltip>

        <Toolbar aria-label="Fleet controls" className="topbar-actions">
          {activeView === "fleet" && (
            <>
              <Tooltip shortcut="r" delay={300}>
                <TooltipTrigger
                  render={
                    <ToolbarButton
                      className="icon-btn"
                      onClick={onRefresh}
                      disabled={refreshing}
                      focusableWhenDisabled
                      aria-label="Refresh fleet status"
                    />
                  }
                >
                  <RefreshCw
                    size={16}
                    className={refreshing ? "is-spinning" : undefined}
                    aria-hidden="true"
                  />
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                  <span>Refresh fleet status</span>
                  <TooltipShortcut className="tooltip-kbd" />
                </TooltipContent>
              </Tooltip>

              <Tooltip shortcut="shift+w" delay={300}>
                <TooltipTrigger
                  render={
                    <ToolbarButton
                      className="icon-btn"
                      onClick={onWarmAll}
                      disabled={!snapshot || isBusy}
                      focusableWhenDisabled
                      aria-label="Warm all idle 5H windows"
                    />
                  }
                >
                  <Flame size={16} aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                  <span>Warm all idle 5H windows</span>
                  <TooltipShortcut className="tooltip-kbd" />
                </TooltipContent>
              </Tooltip>

              <Tooltip delay={300}>
                <TooltipTrigger
                  render={
                    <ToolbarButton
                      className="icon-btn"
                      onClick={() => onLifecycle(lifecycleAction)}
                      disabled={isBusy}
                      focusableWhenDisabled
                      aria-label={
                        needsStart ? "Start fleet containers" : "Restart fleet containers"
                      }
                      data-agent-confirm={
                        needsStart ? undefined : "Restarts all fleet Docker containers"
                      }
                    />
                  }
                >
                  {needsStart ? (
                    <Play size={16} aria-hidden="true" />
                  ) : (
                    <RotateCw size={16} aria-hidden="true" />
                  )}
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                  <span>
                    {needsStart ? "Start fleet containers" : "Restart fleet containers"}
                  </span>
                </TooltipContent>
              </Tooltip>

              <Tooltip delay={300}>
                <TooltipTrigger
                  render={
                    <ToolbarButton
                      className="icon-btn"
                      onClick={onClean}
                      disabled={isBusy}
                      focusableWhenDisabled
                      aria-label="Clean old conversations"
                      data-agent-confirm="Prunes old saved agent conversations"
                    />
                  }
                >
                  <Eraser size={16} aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                  <span>Clean old conversations</span>
                </TooltipContent>
              </Tooltip>
            </>
          )}

          {onOpenShortcuts && (
            <Tooltip shortcut="shift+/" delay={300}>
              <TooltipTrigger
                render={
                  <ToolbarButton
                    className="icon-btn"
                    onClick={onOpenShortcuts}
                    aria-label="Keyboard shortcuts"
                    data-testid="shortcuts-trigger"
                  />
                }
              >
                <Keyboard size={15} aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
                <span>Keyboard shortcuts</span>
                <TooltipShortcut className="tooltip-kbd" />
              </TooltipContent>
            </Tooltip>
          )}

          <Tooltip delay={300}>
            <TooltipTrigger
              render={
                <ToolbarButton
                  className="icon-btn"
                  onClick={onToggleTheme}
                  aria-label={
                    colorMode === "dark"
                      ? "Switch to Primer Light theme"
                      : "Switch to Primer Dark theme"
                  }
                  data-testid="theme-toggle"
                />
              }
            >
              {colorMode === "dark" ? (
                <Sun size={16} aria-hidden="true" />
              ) : (
                <Moon size={16} aria-hidden="true" />
              )}
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6} className="ui-popup tooltip-popup">
              <span>
                {colorMode === "dark"
                  ? "Switch to Primer Light theme"
                  : "Switch to Primer Dark theme"}
              </span>
            </TooltipContent>
          </Tooltip>
        </Toolbar>

        <Separator orientation="vertical" decorative className="topbar-divider" />

        <div className="window-controls">
          <Button
            className="win-btn"
            onClick={() => void minimizeWindow()}
            aria-label="Minimize window"
          >
            <Minus size={15} aria-hidden="true" />
          </Button>
          <Button
            className="win-btn"
            onClick={handleMaximizeClick}
            aria-label={isMaximized ? "Restore window" : "Maximize window"}
          >
            {isMaximized ? (
              <Copy size={13} aria-hidden="true" />
            ) : (
              <Square size={13} aria-hidden="true" />
            )}
          </Button>
          <Button
            className="win-btn win-btn-close"
            onClick={() => void closeWindow()}
            aria-label="Close window"
            data-agent-confirm="Closes the Exeggcube desktop window"
          >
            <X size={15} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </header>
  );
});
