import { Fragment, useEffect, useMemo, useRef } from "react";
import { Button } from "@ui-sdk/react/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@ui-sdk/react/command";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  Bot,
  Box,
  Copy,
  Flame,
  GitBranch,
  Keyboard,
  KeyRound,
  Layers,
  LayoutGrid,
  MessageSquareText,
  Moon,
  Play,
  RefreshCw,
  Rocket,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sun,
  Terminal,
  User,
  Wrench,
  X,
} from "lucide-react";
import type {
  ColorMode,
  FleetEntry,
  FleetMode,
  FleetSnapshot,
  SettingsSection,
} from "../types";

export type CommandPaletteMode = "commands" | "shortcuts";

interface CommandPaletteProps {
  open: boolean;
  initialMode: CommandPaletteMode;
  snapshot: FleetSnapshot | null;
  orderedEntries: FleetEntry[];
  selectedEntry: FleetEntry | null;
  colorMode: ColorMode;
  onOpenChange: (open: boolean) => void;
  onSwitchPaletteMode?: (mode: CommandPaletteMode) => void;
  onSelectRole: (role: string) => void;
  onSelectMode: (mode: FleetMode) => void;
  onCycleMode: () => void;
  onTogglePreset: () => void;
  onRefresh: () => void;
  onWarmSelected: () => void;
  onWarmAll: () => void;
  onFocusBrief?: () => void;
  onLoginSelected?: () => void;
  onCopySelectedCli: () => void;
  onToggleTheme: () => void;
  onLifecycle: (action: "up" | "restart") => void;
  onNavigateFleet: () => void;
  onOpenSettings: (section: SettingsSection) => void;
  onOpenOnboarding: () => void;
}

const MODE_COMMANDS: Array<{ mode: FleetMode; label: string; keywords: string[] }> = [
  { mode: "delegate", label: "Set mode: DELEGATE", keywords: ["mode", "delegate", "docker"] },
  { mode: "magpie", label: "Set mode: MAGPIE", keywords: ["mode", "magpie", "proxy"] },
  { mode: "pro-only", label: "Set mode: PRO-ONLY", keywords: ["mode", "pro", "pro-only"] },
  { mode: "main", label: "Set mode: MAIN-ROLES", keywords: ["mode", "main", "host"] },
];

const KEYMAP_SECTIONS: Array<{
  title: string;
  items: Array<{ label: string; combo: string }>;
}> = [
  {
    title: "Squadron Navigation",
    items: [
      { label: "Next unit", combo: "j / ↓" },
      { label: "Previous unit", combo: "k / ↑" },
      { label: "Select unit slot", combo: "1–7" },
    ],
  },
  {
    title: "Topology & Fleet Ops",
    items: [
      { label: "Cycle routing mode", combo: "M" },
      { label: "Toggle PRO / ULTRA", combo: "P" },
      { label: "Refresh fleet status", combo: "R" },
      { label: "Start stopped fleet", combo: "U" },
      { label: "Restart fleet", combo: "Shift+U" },
    ],
  },
  {
    title: "Unit Deck & Dispatch",
    items: [
      { label: "Focus mission brief", combo: "B" },
      { label: "Warm selected 5H", combo: "W" },
      { label: "Warm all idle 5H", combo: "Shift+W" },
      { label: "Login in Terminal", combo: "L" },
      { label: "Copy CLI command", combo: "C" },
      { label: "Execute brief", combo: "Ctrl+↵" },
    ],
  },
  {
    title: "Workspace & Overlays",
    items: [
      { label: "Command palette", combo: "Ctrl+K" },
      { label: "Toggle settings", combo: "Ctrl+," },
      { label: "Toggle Dark / Light", combo: "Alt+T" },
      { label: "Keyboard shortcuts", combo: "?" },
      { label: "Close overlay / Fleet", combo: "Esc" },
    ],
  },
];

function KeycapCombo({ combo, decorative = false }: { combo: string; decorative?: boolean }) {
  const altParts = combo.split(" / ");
  return (
    <span className="keycap-combo" aria-hidden={decorative ? "true" : undefined}>
      {altParts.map((part, altIdx) => {
        const chordParts = part.split("+");
        return (
          <Fragment key={part}>
            {altIdx > 0 && <span className="kbd-sep">/</span>}
            {chordParts.map((key, chordIdx) => (
              <Fragment key={`${part}-${key}-${chordIdx}`}>
                {chordIdx > 0 && <span className="kbd-sep">+</span>}
                <kbd className="kbd-cap">{key}</kbd>
              </Fragment>
            ))}
          </Fragment>
        );
      })}
    </span>
  );
}

export function CommandPalette({
  open,
  initialMode,
  snapshot,
  orderedEntries,
  selectedEntry,
  colorMode,
  onOpenChange,
  onSwitchPaletteMode,
  onSelectRole,
  onSelectMode,
  onCycleMode,
  onTogglePreset,
  onRefresh,
  onWarmSelected,
  onWarmAll,
  onFocusBrief,
  onLoginSelected,
  onCopySelectedCli,
  onToggleTheme,
  onLifecycle,
  onNavigateFleet,
  onOpenSettings,
  onOpenOnboarding,
}: CommandPaletteProps) {
  const openSeqRef = useRef(0);
  const prevOpenRef = useRef(false);
  const commandInputRef = useRef<HTMLInputElement | null>(null);
  if (open && !prevOpenRef.current) {
    openSeqRef.current += 1;
  }
  prevOpenRef.current = open;

  useEffect(() => {
    if (!open || initialMode !== "commands") return;
    const raf = window.requestAnimationFrame(() => {
      commandInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, initialMode]);

  const readyWorkers = snapshot
    ? snapshot.entries.filter((e) => !e.is_host && e.state_severity === "ok").length
    : 0;
  const workersTotal = snapshot?.summary.workers_total ?? 6;

  const memoizedEntries = useMemo(
    () =>
      orderedEntries.map((entry, idx) => ({
        entry,
        idx,
        value: `member:${entry.role}`,
        label: entry.is_host ? "main (host)" : `${entry.name} / ${entry.role}`,
        keywords: [entry.role, entry.name, entry.agent, String(idx + 1)],
      })),
    [orderedEntries]
  );

  const handleAction = (value: string) => {
    if (value === "open-shortcuts") {
      onSwitchPaletteMode?.("shortcuts");
      return;
    }

    onOpenChange(false);

    window.requestAnimationFrame(() => {
      if (value.startsWith("member:")) {
        const role = value.slice("member:".length);
        onSelectRole(role);
        return;
      }

      if (value.startsWith("mode:")) {
        const mode = value.slice("mode:".length) as FleetMode;
        onSelectMode(mode);
        return;
      }

      if (value.startsWith("settings:")) {
        const sec = value.slice("settings:".length) as SettingsSection;
        onOpenSettings(sec);
        return;
      }

      switch (value) {
        case "nav:fleet":
          onNavigateFleet();
          break;
        case "nav:onboarding":
          onOpenOnboarding();
          break;
        case "cycle-mode":
          onCycleMode();
          break;
        case "toggle-preset":
          onTogglePreset();
          break;
        case "refresh":
          onRefresh();
          break;
        case "warm-selected":
          onWarmSelected();
          break;
        case "warm-all":
          onWarmAll();
          break;
        case "focus-brief":
          onFocusBrief?.();
          break;
        case "login-selected":
          onLoginSelected?.();
          break;
        case "copy-cli":
          onCopySelectedCli();
          break;
        case "toggle-theme":
          onToggleTheme();
          break;
        case "fleet-up":
          onLifecycle("up");
          break;
        case "fleet-restart":
          onLifecycle("restart");
          break;
        default:
          break;
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal="trap-focus">
      <DialogBackdrop className="dialog-backdrop" />
      <DialogContent
        className={`command-dialog${initialMode === "shortcuts" ? " command-dialog-wide" : ""}`}
        data-testid="command-palette"
      >
        <DialogTitle className="sr-only">
          {initialMode === "shortcuts" ? "Keyboard shortcuts" : "Command palette"}
        </DialogTitle>
        {initialMode === "shortcuts" ? (
          <div className="command-root" data-testid="shortcuts-reference">
            <div className="shortcuts-header">
              <span className="shortcuts-title shortcuts-dialog-title">
                <Keyboard size={15} aria-hidden="true" />
                <span>Keyboard Shortcuts</span>
              </span>
              <div className="shortcuts-header-actions">
                <Button
                  className="btn btn-compact btn-ghost"
                  onClick={() => onSwitchPaletteMode?.("commands")}
                  aria-label="Switch to command palette"
                >
                  <Search size={12} aria-hidden="true" />
                  <span>Commands</span>
                  <kbd className="kbd-cap" aria-hidden="true">
                    Ctrl+K
                  </kbd>
                </Button>
                <Button
                  className="cmd-copy-btn btn-ghost"
                  onClick={() => onOpenChange(false)}
                  aria-label="Close keyboard shortcuts"
                >
                  <X size={15} aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div className="shortcuts-grid">
              {KEYMAP_SECTIONS.map((section) => (
                <section key={section.title} className="shortcuts-card" aria-label={section.title}>
                  <h3 className="shortcuts-card-title">{section.title}</h3>
                  <div className="shortcuts-card-list" role="list">
                    {section.items.map((item) => (
                      <div key={`${section.title}-${item.label}`} className="shortcuts-row" role="listitem">
                        <span className="command-item-label">{item.label}</span>
                        <KeycapCombo combo={item.combo} />
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>

            <div className="command-footer">
              <span className="command-footer-note">Press any shortcut in Fleet view</span>
              <span className="command-footer-hint" aria-hidden="true">
                <KeycapCombo combo="Esc" decorative />
                <span>to close</span>
              </span>
            </div>
          </div>
        ) : (
          <Command
            key={`cmd-${openSeqRef.current}`}
            defaultQuery=""
            onAction={handleAction}
            className="command-root"
          >
            <div className="command-hud-strip" aria-hidden="true">
              <span className="command-hud-item">
                LOCKED: <span className="command-hud-val">{selectedEntry?.name ?? "—"}</span>
              </span>
              <span className="command-hud-sep" aria-hidden="true" />
              <span className="command-hud-item">
                MODE:{" "}
                <span className="command-hud-val">
                  {(snapshot?.mode ?? "delegate").toUpperCase()}
                </span>
              </span>
              <span className="command-hud-sep" aria-hidden="true" />
              <span className="command-hud-item">
                TIER:{" "}
                <span className="command-hud-val">
                  {(snapshot?.preset ?? "pro").toUpperCase()}
                </span>
              </span>
              <span className="command-hud-sep" aria-hidden="true" />
              <span className="command-hud-item tabular-nums">
                READY:{" "}
                <span className="command-hud-val">
                  {readyWorkers}/{workersTotal}
                </span>
              </span>
            </div>

            <div className="command-input-row">
              <Search size={15} className="command-search-icon" aria-hidden="true" />
              <CommandInput
                ref={commandInputRef}
                aria-label="Search fleet commands"
                placeholder="Jump to member, switch mode, warm 5H, copy CLI…"
                className="command-input"
              />
            </div>

            <CommandEmpty className="command-empty">No matching fleet commands.</CommandEmpty>

            <CommandList className="command-list">
              {memoizedEntries.length > 0 && (
                <CommandGroup className="command-group">
                  <CommandGroupLabel className="command-group-label">Members</CommandGroupLabel>
                  {memoizedEntries.map(({ entry, idx, value, label, keywords }) => (
                    <CommandItem
                      key={entry.role}
                      value={value}
                      label={label}
                      keywords={keywords}
                      className="command-item"
                    >
                      <CommandItemIcon className="command-item-icon">
                        <User size={13} aria-hidden="true" />
                      </CommandItemIcon>
                      <span className="command-item-label">{label}</span>
                      <span className="command-item-meta">{entry.state_label}</span>
                      {idx < 7 && (
                        <CommandShortcut shortcut={String(idx + 1)} className="command-shortcut" />
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}

              <CommandSeparator className="command-separator" />

              <CommandGroup className="command-group">
                <CommandGroupLabel className="command-group-label">
                  Routing Mode &amp; Preset
                </CommandGroupLabel>
                {MODE_COMMANDS.map((item) => (
                  <CommandItem
                    key={item.mode}
                    value={`mode:${item.mode}`}
                    label={item.label}
                    keywords={item.keywords}
                    disabled={!snapshot}
                    className="command-item"
                  >
                    <CommandItemIcon className="command-item-icon">
                      <Layers size={13} aria-hidden="true" />
                    </CommandItemIcon>
                    <span className="command-item-label">{item.label}</span>
                    {snapshot?.mode === item.mode && (
                      <span className="command-item-meta">active</span>
                    )}
                  </CommandItem>
                ))}
                <CommandItem
                  value="cycle-mode"
                  label="Command: Cycle routing mode"
                  keywords={["mode", "cycle", "switch"]}
                  disabled={!snapshot}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <SlidersHorizontal size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Command: Cycle routing mode</span>
                  <CommandShortcut shortcut="m" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="toggle-preset"
                  label="Command: Toggle preset PRO / ULTRA"
                  keywords={["preset", "pro", "ultra", "toggle"]}
                  disabled={!snapshot}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <SlidersHorizontal size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Command: Toggle preset PRO / ULTRA</span>
                  <CommandShortcut shortcut="p" className="command-shortcut" />
                </CommandItem>
              </CommandGroup>

              <CommandSeparator className="command-separator" />

              <CommandGroup className="command-group">
                <CommandGroupLabel className="command-group-label">
                  Navigation &amp; Settings
                </CommandGroupLabel>
                <CommandItem
                  value="nav:fleet"
                  label="Go to Fleet Workspace"
                  keywords={["fleet", "home", "roster", "workspace", "main"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <LayoutGrid size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Go to Fleet Workspace</span>
                </CommandItem>
                <CommandItem
                  value="settings:general"
                  label="Settings: General & Workspace"
                  keywords={["settings", "preferences", "workspace", "repos", "wsl", "theme"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <SlidersHorizontal size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Settings: General &amp; Workspace</span>
                  <CommandShortcut shortcut="mod+," className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="settings:toolchain"
                  label="Settings: Toolchain & Skills"
                  keywords={["settings", "toolchain", "install", "cli", "node", "docker", "skills", "powershell", "bash"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Wrench size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Settings: Toolchain &amp; Skills</span>
                </CommandItem>
                <CommandItem
                  value="settings:routing"
                  label="Settings: Routing & Role Models"
                  keywords={["settings", "routing", "models", "override", "mode", "preset"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <GitBranch size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Settings: Routing &amp; Role Models</span>
                </CommandItem>
                <CommandItem
                  value="settings:docker"
                  label="Settings: Docker & Multi-Account"
                  keywords={["settings", "docker", "containers", "spawn", "compose", "account", "login"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Box size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Settings: Docker &amp; Multi-Account</span>
                </CommandItem>
                <CommandItem
                  value="settings:studio"
                  label="Settings: Agent Studio"
                  keywords={["settings", "agents", "studio", "instructions", "roles", "persona", "custom"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Bot size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Settings: Agent Studio</span>
                </CommandItem>
                <CommandItem
                  value="nav:onboarding"
                  label="Run Onboarding Splash Wizard…"
                  keywords={["onboarding", "wizard", "splash", "first-run", "setup"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Rocket size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Run Onboarding Splash Wizard…</span>
                </CommandItem>
              </CommandGroup>

              <CommandSeparator className="command-separator" />

              <CommandGroup className="command-group">
                <CommandGroupLabel className="command-group-label">
                  Fleet &amp; Developer Operations
                </CommandGroupLabel>
                <CommandItem
                  value="refresh"
                  label="Command: Refresh fleet status"
                  keywords={["refresh", "fleet", "probe", "reload", "status"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <RefreshCw size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Command: Refresh fleet status</span>
                  <CommandShortcut shortcut="r" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="warm-selected"
                  label="Command: Warm selected member 5H"
                  keywords={["warm", "5h", "quota", selectedEntry?.name ?? ""]}
                  disabled={!selectedEntry}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Flame size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">
                    Command: Warm selected member 5H{selectedEntry ? ` (${selectedEntry.name})` : ""}
                  </span>
                  <CommandShortcut shortcut="w" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="warm-all"
                  label="Command: Warm all idle 5H windows"
                  keywords={["warm", "all", "idle", "5h", "quota"]}
                  disabled={!snapshot}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Flame size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Command: Warm all idle 5H windows</span>
                  <CommandShortcut shortcut="shift+w" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="focus-brief"
                  label="Focus Mission Brief"
                  keywords={["brief", "dispatch", "task", "write", "focus"]}
                  disabled={!selectedEntry}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <MessageSquareText size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Focus Mission Brief</span>
                  <CommandShortcut shortcut="b" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="login-selected"
                  label="Login Selected Unit in Terminal"
                  keywords={["login", "auth", "terminal", "sign in", selectedEntry?.name ?? ""]}
                  disabled={!selectedEntry || selectedEntry.is_host || !selectedEntry.running}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <KeyRound size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">
                    Login Selected Unit in Terminal{selectedEntry && !selectedEntry.is_host ? ` (${selectedEntry.name})` : ""}
                  </span>
                  <CommandShortcut shortcut="l" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="copy-cli"
                  label="Command: Copy CLI run command for selected member"
                  keywords={["copy", "cli", "command", "run", "terminal"]}
                  disabled={!selectedEntry}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Copy size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">
                    Command: Copy CLI run command for selected member
                  </span>
                  <CommandShortcut shortcut="c" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="toggle-theme"
                  label="Toggle Dark / Light Theme"
                  keywords={["theme", "dark", "light", "primer", "color"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    {colorMode === "dark" ? (
                      <Sun size={13} aria-hidden="true" />
                    ) : (
                      <Moon size={13} aria-hidden="true" />
                    )}
                  </CommandItemIcon>
                  <span className="command-item-label">Toggle Dark / Light Theme</span>
                  <CommandShortcut shortcut="alt+t" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="open-shortcuts"
                  label="View Keyboard Shortcuts Reference"
                  keywords={["keyboard", "shortcuts", "keys", "keymap", "help"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Keyboard size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">View Keyboard Shortcuts Reference</span>
                  <kbd className="command-shortcut" aria-hidden="true">
                    ?
                  </kbd>
                </CommandItem>
                <CommandItem
                  value="fleet-up"
                  label="Command: Start fleet containers (agy-fleet up)"
                  keywords={["start", "up", "docker", "containers", "fleet"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <Play size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">
                    Command: Start fleet containers (agy-fleet up)
                  </span>
                  <CommandShortcut shortcut="u" className="command-shortcut" />
                </CommandItem>
                <CommandItem
                  value="fleet-restart"
                  label="Command: Restart fleet containers"
                  keywords={["restart", "docker", "containers", "fleet"]}
                  className="command-item"
                >
                  <CommandItemIcon className="command-item-icon">
                    <RotateCw size={13} aria-hidden="true" />
                  </CommandItemIcon>
                  <span className="command-item-label">Command: Restart fleet containers</span>
                  <CommandShortcut shortcut="shift+u" className="command-shortcut" />
                </CommandItem>
              </CommandGroup>
            </CommandList>

            <div className="command-footer">
              <div className="command-footer-legend" aria-hidden="true">
                <span className="command-footer-hint">
                  <KeycapCombo combo="↑ / ↓" decorative />
                  <span>Navigate</span>
                </span>
                <span className="command-hud-sep" aria-hidden="true" />
                <span className="command-footer-hint">
                  <KeycapCombo combo="↵" decorative />
                  <span>Execute</span>
                </span>
                <span className="command-hud-sep" aria-hidden="true" />
                <span className="command-footer-hint">
                  <KeycapCombo combo="Esc" decorative />
                  <span>Close</span>
                </span>
              </div>
              <Button
                className="btn btn-compact btn-ghost command-footer-btn"
                onClick={() => onSwitchPaletteMode?.("shortcuts")}
                aria-label="Show keyboard shortcuts reference"
              >
                <Terminal size={12} aria-hidden="true" />
                <kbd className="kbd-cap" aria-hidden="true">
                  ?
                </kbd>
                <span>Keymap</span>
              </Button>
            </div>
          </Command>
        )}
      </DialogContent>
    </Dialog>
  );
}
