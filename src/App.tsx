import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  toast,
} from "@ui-sdk/react/toast";
import { X } from "lucide-react";
import { registerFleetAgentTools } from "./agent";
import {
  fleetCancelDispatch,
  fleetClean,
  fleetDetectEnvironment,
  fleetDispatchTask,
  fleetLifecycle,
  fleetOpenTerminalAction,
  fleetSetMode,
  fleetSetPreset,
  fleetStatus,
  fleetWarmup,
  isWindowMaximized,
  listRepoDirs,
} from "./bridge";
import type { CommandPaletteMode } from "./components/CommandPalette";
import { buildCliDispatchCommand, InspectorPane } from "./components/InspectorPane";
import { ExeggcubeLogo } from "./components/ExeggcubeLogo";
import { RosterPane } from "./components/RosterPane";
import { useToolchainInstaller } from "./components/panels/setupCatalog";
import { nextFleetMode, TopBar } from "./components/TopBar";
import {
  isDispatchSuccess,
  type AppView,
  type ColorMode,
  type DispatchRequest,
  type DispatchResult,
  type EnvironmentReport,
  type FleetEntry,
  type FleetMode,
  type FleetPreset,
  type FleetSnapshot,
  type SettingsSection,
} from "./types";

const loadCommandPalette = () =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }));
const loadOnboardingWizard = () =>
  import("./components/OnboardingWizard").then((m) => ({ default: m.OnboardingWizard }));
const loadSettingsWorkspace = () =>
  import("./components/SettingsWorkspace").then((m) => ({ default: m.SettingsWorkspace }));

const CommandPalette = lazy(loadCommandPalette);
const OnboardingWizard = lazy(loadOnboardingWizard);
const SettingsWorkspace = lazy(loadSettingsWorkspace);

function WorkspaceLoader({ label }: { label: string }) {
  return (
    <div className="workspace-loading" role="status" aria-live="polite">
      <div className="workspace-loader-card">
        <ExeggcubeLogo variant="symbol" size={28} decorative />
        <span className="kicker-pair workspace-loader-tag">
          <span>EXEGGCUBE</span>
          <span className="bay-tier-tag">DECK SYNC</span>
        </span>
        <span className="workspace-loader-label">{label}</span>
        <div className="workspace-loader-bar" aria-hidden="true">
          <span className="workspace-loader-bar-fill" />
        </div>
      </div>
    </div>
  );
}

const THEME_STORAGE_KEY = "agy-fleet-theme";
const MAX_MAGPIE_RECOVERY_ATTEMPTS = 6;

interface StatusFeedback {
  message: string;
  tone: "neutral" | "ok" | "warn" | "err" | "done";
  timestamp: string;
}

function readInitialColorMode(): ColorMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage errors in restricted environments
  }
  return "dark";
}

function formatClock(date = new Date()): string {
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function revealAndFocusRow(role: string): void {
  const active = document.activeElement;
  const shouldFocus =
    active === null ||
    active === document.body ||
    (active instanceof HTMLElement && active.closest(".roster-pane") !== null);
  const rowEl = document.querySelector<HTMLElement>(`[data-role-row="${role}"]`);
  if (!rowEl) return;
  if (typeof rowEl.scrollIntoView === "function") {
    rowEl.scrollIntoView({ block: "nearest" });
  }
  if (shouldFocus) {
    rowEl.focus();
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Unexpected operation failure";
}

export function App() {
  const [colorMode, setColorMode] = useState<ColorMode>(readInitialColorMode);
  const [snapshot, setSnapshot] = useState<FleetSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState<string | null>(null);
  const [repoDirs, setRepoDirs] = useState<string[]>([]);
  const [dispatching, setDispatching] = useState<boolean>(false);
  const [dispatchResults, setDispatchResults] = useState<Record<string, DispatchResult>>({});
  const [feedback, setFeedback] = useState<StatusFeedback | null>(null);
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [paletteEverOpened, setPaletteEverOpened] = useState<boolean>(false);
  const [paletteMode, setPaletteMode] = useState<CommandPaletteMode>("commands");
  const [activeView, setActiveView] = useState<AppView>("fleet");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [envReport, setEnvReport] = useState<EnvironmentReport | null>(null);

  const mountedRef = useRef(true);
  const briefInputRef = useRef<HTMLTextAreaElement | null>(null);
  const refreshSeqRef = useRef(0);
  const refreshingRef = useRef(true);
  const lastRefreshAtRef = useRef<number>(0);
  const magpieRecoveryAttemptsRef = useRef<number>(0);
  const busyRef = useRef<string | null>(null);
  const configMutatingRef = useRef(false);
  const pendingTerminalReturnRef = useRef(false);

  const pushFeedback = useCallback(
    (message: string, tone: StatusFeedback["tone"] = "neutral") => {
      setFeedback({ message, tone, timestamp: formatClock() });
    },
    []
  );

  const installer = useToolchainInstaller(envReport, setEnvReport, pushFeedback);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.switchingTheme = "true";
    root.dataset.colorMode = colorMode;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, colorMode);
    } catch {
      // Ignore storage errors
    }
    void root.offsetHeight;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        delete root.dataset.switchingTheme;
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [colorMode]);

  useEffect(() => {
    const unregister = registerFleetAgentTools();
    return () => {
      unregister();
      toast.dismiss();
    };
  }, []);

  const orderedEntries = useMemo<FleetEntry[]>(() => {
    if (!snapshot) return [];
    const host = snapshot.entries.filter((e) => e.is_host);
    const workers = snapshot.entries.filter((e) => !e.is_host);
    return [...host, ...workers];
  }, [snapshot]);

  const navigableEntries = useMemo<FleetEntry[]>(() => {
    if (!snapshot) return [];
    const hasReadyWorkers = snapshot.entries.some(
      (e) =>
        !e.is_host &&
        (e.state_severity === "ok" || Boolean(e.magpie_ready) || Boolean(e.local_ready))
    );
    if (snapshot.summary.workers_running === 0 && !hasReadyWorkers) {
      return orderedEntries.filter((e) => e.is_host);
    }
    return orderedEntries;
  }, [snapshot, orderedEntries]);

  const selectedEntry = useMemo<FleetEntry | null>(() => {
    if (!orderedEntries.length) return null;
    if (selectedRole) {
      const exact = orderedEntries.find((e) => e.role === selectedRole);
      if (exact) return exact;
    }
    return navigableEntries[0] ?? orderedEntries[0];
  }, [orderedEntries, navigableEntries, selectedRole]);

  const selectByIndex = useCallback(
    (index: number) => {
      const target = navigableEntries[index];
      if (!target) return;
      setSelectedRole(target.role);
      revealAndFocusRow(target.role);
    },
    [navigableEntries]
  );

  const stepSelection = useCallback(
    (delta: -1 | 1) => {
      if (navigableEntries.length === 0) return;
      const curIdx = navigableEntries.findIndex((e) => e.role === selectedEntry?.role);
      const nextIdx =
        curIdx < 0
          ? 0
          : Math.max(0, Math.min(navigableEntries.length - 1, curIdx + delta));
      const nextRole = navigableEntries[nextIdx].role;
      setSelectedRole(nextRole);
      revealAndFocusRow(nextRole);
    },
    [navigableEntries, selectedEntry]
  );

  const refreshStatus = useCallback(
    async (silent = false, forceRefresh = false) => {
      const seq = ++refreshSeqRef.current;
      refreshingRef.current = true;
      setRefreshing(true);
      try {
        const next = await fleetStatus(forceRefresh);
        if (!mountedRef.current || seq !== refreshSeqRef.current) return;
        lastRefreshAtRef.current = Date.now();
        setSnapshot(next);
        setLoadError(null);
        const hasReadyWorkers = next.entries.some(
          (e) =>
            !e.is_host &&
            (e.state_severity === "ok" || Boolean(e.magpie_ready) || Boolean(e.local_ready))
        );
        const workersAvailable = next.summary.workers_running > 0 || hasReadyWorkers;
        setSelectedRole((prev) => {
          if (prev && next.entries.some((e) => e.role === prev)) {
            if (!workersAvailable) {
              return next.entries.find((e) => e.is_host)?.role ?? prev;
            }
            return prev;
          }
          if (!workersAvailable) {
            return next.entries.find((e) => e.is_host)?.role ?? next.entries[0]?.role ?? null;
          }
          return next.entries.find((e) => !e.is_host)?.role ?? next.entries[0]?.role ?? null;
        });
        if (!silent) {
          pushFeedback(
            `Probed ${next.summary.workers_running}/${next.summary.workers_total} workers`,
            next.alerts.length === 0 ? "ok" : "warn"
          );
        }
      } catch (err) {
        if (!mountedRef.current || seq !== refreshSeqRef.current) return;
        const msg = errorMessage(err);
        setLoadError(msg);
        pushFeedback(msg, "err");
      } finally {
        if (mountedRef.current && seq === refreshSeqRef.current) {
          refreshingRef.current = false;
          setRefreshing(false);
        }
      }
    },
    [pushFeedback]
  );

  useEffect(() => {
    mountedRef.current = true;
    let resizeTimer: number | null = null;
    const syncMaximized = () => {
      void isWindowMaximized().then((max) => {
        if (mountedRef.current) setIsMaximized(max);
      });
    };
    const handleResize = () => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        syncMaximized();
      }, 100);
    };

    void refreshStatus(true);
    void listRepoDirs()
      .then((dirs) => {
        if (mountedRef.current) setRepoDirs(dirs);
      })
      .catch(() => {
        // Keep default fallback cwd if repo listing fails
      });
    void fleetDetectEnvironment()
      .then((env) => {
        if (!mountedRef.current) return;
        setEnvReport(env);
        if (env.needs_onboarding) {
          setActiveView("onboarding");
        }
      })
      .catch(() => {
        // Ignore when environment detection is unavailable
      });
    const handleResumeRefresh = () => {
      if (document.hidden) return;
      magpieRecoveryAttemptsRef.current = 0;
      if (pendingTerminalReturnRef.current) {
        pendingTerminalReturnRef.current = false;
        if (busyRef.current === null && !configMutatingRef.current) {
          void refreshStatus(true, true);
        }
        return;
      }
      if (
        Date.now() - lastRefreshAtRef.current > 20_000 &&
        busyRef.current === null &&
        !configMutatingRef.current &&
        !refreshingRef.current
      ) {
        void refreshStatus(true, false);
      }
    };

    syncMaximized();
    window.addEventListener("resize", handleResize);
    window.addEventListener("focus", handleResumeRefresh);
    document.addEventListener("visibilitychange", handleResumeRefresh);

    const pollTimer = window.setInterval(() => {
      if (!document.hidden && busyRef.current === null && !configMutatingRef.current) {
        void refreshStatus(true);
      }
    }, 30_000);

    return () => {
      mountedRef.current = false;
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("focus", handleResumeRefresh);
      document.removeEventListener("visibilitychange", handleResumeRefresh);
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      window.clearInterval(pollTimer);
    };
  }, [refreshStatus]);

  useEffect(() => {
    const prefetch = () => {
      void loadOnboardingWizard().catch(() => {});
      void loadSettingsWorkspace().catch(() => {});
      void loadCommandPalette().catch(() => {});
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const idleId = win.requestIdleCallback(prefetch, { timeout: 600 });
      return () => {
        if (typeof win.cancelIdleCallback === "function") {
          win.cancelIdleCallback(idleId);
        }
      };
    }
    const timerId = window.setTimeout(prefetch, 120);
    return () => window.clearTimeout(timerId);
  }, []);

  const magpieNeedsRecovery =
    snapshot?.mode === "magpie" && snapshot?.magpie?.running !== true;

  useEffect(() => {
    if (!magpieNeedsRecovery) {
      magpieRecoveryAttemptsRef.current = 0;
      return;
    }
    const recoveryTimer = window.setInterval(() => {
      if (
        !document.hidden &&
        busyRef.current === null &&
        !configMutatingRef.current &&
        !refreshingRef.current &&
        magpieRecoveryAttemptsRef.current < MAX_MAGPIE_RECOVERY_ATTEMPTS
      ) {
        magpieRecoveryAttemptsRef.current += 1;
        void refreshStatus(true, false);
      }
    }, 8_000);
    return () => window.clearInterval(recoveryTimer);
  }, [magpieNeedsRecovery, refreshStatus]);

  const runAction = useCallback(
    async (
      label: string,
      fn: () => Promise<string>,
      toneOnOk: StatusFeedback["tone"] = "ok",
      notifyToast = true,
      refreshAfter = true
    ) => {
      if (busyRef.current !== null) return;
      busyRef.current = label;
      refreshSeqRef.current += 1;
      refreshingRef.current = false;
      setRefreshing(false);
      setBusyAction(label);
      pushFeedback(`${label}…`, "neutral");
      let succeeded = false;
      try {
        const msg = await fn();
        if (!mountedRef.current) return;
        succeeded = true;
        pushFeedback(msg, toneOnOk);
        if (notifyToast) {
          if (toneOnOk === "ok" || toneOnOk === "done") {
            toast.success(msg);
          } else {
            toast.info(msg);
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = errorMessage(err);
        pushFeedback(msg, "err");
        if (notifyToast) toast.error(msg);
      } finally {
        busyRef.current = null;
        if (mountedRef.current) setBusyAction(null);
      }
      if (succeeded && refreshAfter && mountedRef.current) {
        void refreshStatus(true, true);
      }
    },
    [pushFeedback, refreshStatus]
  );

  const currentMode = snapshot?.mode ?? null;
  const currentPreset = snapshot?.preset ?? null;

  const handleUserRefresh = useCallback(() => {
    if (refreshingRef.current) return;
    void refreshStatus(false, true);
  }, [refreshStatus]);

  const handleSetMode = useCallback(
    (mode: FleetMode) => {
      if (currentMode === mode || configMutatingRef.current) return;
      configMutatingRef.current = true;
      const previousMode = currentMode;
      refreshSeqRef.current += 1;
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              mode,
              magpie: mode === "magpie" && !prev.magpie?.running ? null : prev.magpie,
            }
          : prev
      );
      pushFeedback(`Switching mode to ${mode}…`, "neutral");
      void fleetSetMode(mode)
        .then((msg) => {
          if (!mountedRef.current) return;
          pushFeedback(msg, "ok");
          void refreshStatus(true, true);
        })
        .catch((err) => {
          if (!mountedRef.current) return;
          if (previousMode !== null) {
            setSnapshot((prev) => (prev ? { ...prev, mode: previousMode } : prev));
          }
          const msg = errorMessage(err);
          pushFeedback(msg, "err");
          toast.error(msg);
          void refreshStatus(true, true);
        })
        .finally(() => {
          configMutatingRef.current = false;
        });
    },
    [currentMode, pushFeedback, refreshStatus]
  );

  const handleCycleMode = useCallback(() => {
    if (!currentMode) return;
    const next = nextFleetMode(currentMode);
    handleSetMode(next);
  }, [currentMode, handleSetMode]);

  const handleSetPreset = useCallback(
    (next: FleetPreset) => {
      if (currentPreset === next || configMutatingRef.current) return;
      configMutatingRef.current = true;
      const previousPreset = currentPreset;
      refreshSeqRef.current += 1;
      setSnapshot((prev) => (prev ? { ...prev, preset: next } : prev));
      pushFeedback(`Switching preset to ${next.toUpperCase()}…`, "neutral");
      void fleetSetPreset(next)
        .then((msg) => {
          if (!mountedRef.current) return;
          pushFeedback(msg, "ok");
          void refreshStatus(true, true);
        })
        .catch((err) => {
          if (!mountedRef.current) return;
          if (previousPreset !== null) {
            setSnapshot((prev) => (prev ? { ...prev, preset: previousPreset } : prev));
          }
          const msg = errorMessage(err);
          pushFeedback(msg, "err");
          toast.error(msg);
          void refreshStatus(true, true);
        })
        .finally(() => {
          configMutatingRef.current = false;
        });
    },
    [currentPreset, pushFeedback, refreshStatus]
  );

  const handleTogglePreset = useCallback(() => {
    if (!currentPreset) return;
    handleSetPreset(currentPreset === "pro" ? "ultra" : "pro");
  }, [currentPreset, handleSetPreset]);

  const handleWarmTarget = useCallback(
    (target: string) => {
      void runAction(
        target === "all" ? "Warming all idle 5H windows" : `Warming ${target} 5H window`,
        async () => {
          const report = await fleetWarmup(target, false);
          const parts = [
            `${report.warmed.length} warmed`,
            report.skipped.length > 0 ? `${report.skipped.length} skipped` : null,
            report.failed.length > 0 ? `${report.failed.length} failed` : null,
          ].filter(Boolean);
          return `Warmup (${target}): ${parts.join(", ")}`;
        },
        "ok"
      );
    },
    [runAction]
  );

  const handleLifecycle = useCallback(
    (action: "up" | "restart") => {
      void runAction(
        action === "up" ? "Starting fleet containers" : "Restarting fleet containers",
        () => fleetLifecycle(action)
      );
    },
    [runAction]
  );

  const handleClean = useCallback(() => {
    void runAction("Cleaning saved conversations", () => fleetClean(10, false));
  }, [runAction]);

  const handleOpenTerminal = useCallback(
    (role: string, action: "login" | "shell") => {
      pendingTerminalReturnRef.current = true;
      pushFeedback(`Opening ${action} terminal for ${role}…`, "neutral");
      void fleetOpenTerminalAction(role, action)
        .then((msg) => {
          if (!mountedRef.current) return;
          pushFeedback(msg, "neutral");
        })
        .catch((err) => {
          pendingTerminalReturnRef.current = false;
          if (!mountedRef.current) return;
          const msg = errorMessage(err);
          pushFeedback(msg, "err");
          toast.error(msg);
        });
    },
    [pushFeedback]
  );

  const handleDispatch = useCallback(
    async (req: DispatchRequest) => {
      setDispatching(true);
      pushFeedback(`Dispatching task to ${req.worker}…`, "neutral");
      try {
        const result = await fleetDispatchTask(req);
        if (!mountedRef.current) return;
        setDispatchResults((prev) => ({ ...prev, [req.worker]: result }));
        if (!isDispatchSuccess(result)) {
          const errMsg = `Dispatch to ${req.worker} failed: ${result.error ?? result.status}`;
          pushFeedback(errMsg, "err");
          toast.error(errMsg);
        } else {
          const dur =
            result.duration_seconds !== undefined
              ? ` (${result.duration_seconds.toFixed(1)}s)`
              : "";
          const okMsg = `Dispatched ${req.worker} — completed${dur}`;
          pushFeedback(okMsg, "done");
          toast.success(okMsg);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = errorMessage(err);
        setDispatchResults((prev) => ({
          ...prev,
          [req.worker]: { status: "error", worker: req.worker, error: msg },
        }));
        pushFeedback(`Dispatch error: ${msg}`, "err");
        toast.error(`Dispatch error: ${msg}`);
      } finally {
        if (mountedRef.current) {
          setDispatching(false);
          void refreshStatus(true, true);
        }
      }
    },
    [pushFeedback, refreshStatus]
  );

  const handleCancelDispatch = useCallback(() => {
    pushFeedback("Cancelling active dispatch…", "warn");
    void fleetCancelDispatch()
      .then((res) => {
        if (!mountedRef.current) return;
        pushFeedback(res.message, res.ok ? "warn" : "err");
        toast.info(res.message);
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        const msg = errorMessage(err);
        pushFeedback(msg, "err");
        toast.error(msg);
      });
  }, [pushFeedback]);

  const handleToggleTheme = useCallback(() => {
    setColorMode((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const handleRefreshMaximizeState = useCallback(() => {
    void isWindowMaximized().then((max) => {
      if (mountedRef.current) setIsMaximized(max);
    });
  }, []);

  const handleCopySelectedCli = useCallback(() => {
    if (!selectedEntry) return;
    const cli = buildCliDispatchCommand({
      agent: selectedEntry.agent || selectedEntry.role,
      cwd: repoDirs[0] || "~/repos",
      brief: "",
    });
    void navigator.clipboard
      ?.writeText(cli)
      .then(() => {
        pushFeedback(`Copied CLI command for ${selectedEntry.name}`, "ok");
      })
      .catch(() => {
        // Clipboard API unavailable
      });
  }, [selectedEntry, repoDirs, pushFeedback]);

  const openPalette = useCallback((mode: CommandPaletteMode = "commands") => {
    setPaletteEverOpened(true);
    setPaletteMode(mode);
    setPaletteOpen(true);
  }, []);

  const handleOpenCommandPalette = useCallback(() => openPalette("commands"), [openPalette]);
  const handleOpenShortcuts = useCallback(() => openPalette("shortcuts"), [openPalette]);
  const handleWarmAll = useCallback(() => handleWarmTarget("all"), [handleWarmTarget]);
  const handleOpenLogin = useCallback(
    (role: string) => handleOpenTerminal(role, "login"),
    [handleOpenTerminal]
  );
  const handleRetryRefresh = useCallback(
    () => void refreshStatus(false, true),
    [refreshStatus]
  );

  const handleFocusBrief = useCallback(() => {
    if (!selectedEntry) return;
    if (selectedEntry.is_host) {
      pushFeedback("Select a specialist unit (2–7) to write a mission brief", "warn");
      return;
    }
    const el = briefInputRef.current;
    if (el) {
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
      el.focus();
    }
  }, [selectedEntry, pushFeedback]);

  const handleLoginSelected = useCallback(() => {
    if (selectedEntry && !selectedEntry.is_host && selectedEntry.running) {
      handleOpenTerminal(selectedEntry.role, "login");
    } else if (selectedEntry?.is_host) {
      pushFeedback("Select a specialist unit (2–7) to open a login terminal", "warn");
    }
  }, [selectedEntry, handleOpenTerminal, pushFeedback]);

  const handleStartStoppedShortcut = useCallback(() => {
    const needsStart = snapshot
      ? snapshot.entries.some(
          (e) => !e.is_host && !e.running && !e.local_ready && !e.magpie_ready
        )
      : false;
    if (needsStart) {
      handleLifecycle("up");
    } else {
      pushFeedback("Fleet units already online (press Shift+U to restart)", "ok");
    }
  }, [snapshot, handleLifecycle, pushFeedback]);

  const handleRestartShortcut = useCallback(() => {
    handleLifecycle("restart");
  }, [handleLifecycle]);

  const canExitOnboarding =
    !installer.installing &&
    (!envReport?.needs_onboarding || envReport.onboarding_completed);

  const navigateView = useCallback(
    (view: AppView) => {
      if (activeView === "onboarding" && view !== "onboarding" && !canExitOnboarding) {
        toast.info("Finish or cancel the active onboarding step first.");
        return;
      }
      setActiveView(view);
    },
    [activeView, canExitOnboarding]
  );

  const openSettingsSection = useCallback(
    (section: SettingsSection) => {
      if (activeView === "onboarding" && !canExitOnboarding) {
        toast.info("Finish or cancel initial onboarding before opening Settings.");
        return;
      }
      setSettingsSection(section);
      setActiveView("settings");
    },
    [activeView, canExitOnboarding]
  );

  useEffect(() => {
    if (activeView === "fleet") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || paletteOpen) return;
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="select-content"], [data-slot="menu-content"]'
        )
      ) {
        return;
      }
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        active.blur();
        return;
      }
      if (activeView === "settings") {
        setActiveView("fleet");
      } else if (
        activeView === "onboarding" &&
        envReport?.onboarding_completed &&
        !installer.installing
      ) {
        setActiveView("fleet");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeView, paletteOpen, envReport?.onboarding_completed, installer.installing]);

  const inFleet = activeView === "fleet";

  useShortcut(inFleet ? "j arrowdown" : null, () => stepSelection(1), {
    repeat: true,
    description: "Select next fleet member",
  });
  useShortcut(inFleet ? "k arrowup" : null, () => stepSelection(-1), {
    repeat: true,
    description: "Select previous fleet member",
  });
  useShortcut(inFleet ? "1" : null, () => selectByIndex(0), { description: "Select fleet member 1" });
  useShortcut(inFleet ? "2" : null, () => selectByIndex(1), { description: "Select fleet member 2" });
  useShortcut(inFleet ? "3" : null, () => selectByIndex(2), { description: "Select fleet member 3" });
  useShortcut(inFleet ? "4" : null, () => selectByIndex(3), { description: "Select fleet member 4" });
  useShortcut(inFleet ? "5" : null, () => selectByIndex(4), { description: "Select fleet member 5" });
  useShortcut(inFleet ? "6" : null, () => selectByIndex(5), { description: "Select fleet member 6" });
  useShortcut(inFleet ? "7" : null, () => selectByIndex(6), { description: "Select fleet member 7" });
  useShortcut(inFleet ? "m" : null, () => handleCycleMode(), { description: "Cycle routing mode" });
  useShortcut(inFleet ? "p" : null, () => handleTogglePreset(), {
    description: "Toggle PRO / ULTRA preset",
  });
  useShortcut(inFleet ? "r" : null, handleUserRefresh, {
    description: "Refresh fleet status",
  });
  useShortcut(
    inFleet ? "w" : null,
    () => {
      if (selectedEntry) handleWarmTarget(selectedEntry.role);
    },
    { description: "Warm selected member 5H window" }
  );
  useShortcut(inFleet ? "shift+w" : null, () => handleWarmTarget("all"), {
    description: "Warm all idle 5H windows",
  });
  useShortcut(inFleet ? "b" : null, handleFocusBrief, {
    description: "Focus mission brief",
  });
  useShortcut(inFleet ? "c" : null, handleCopySelectedCli, {
    description: "Copy CLI command for selected member",
  });
  useShortcut(inFleet ? "l" : null, handleLoginSelected, {
    description: "Login selected unit in terminal",
  });
  useShortcut(inFleet ? "u" : null, handleStartStoppedShortcut, {
    description: "Start stopped fleet containers",
  });
  useShortcut(inFleet ? "shift+u" : null, handleRestartShortcut, {
    description: "Restart fleet containers",
  });
  useShortcut("alt+t", handleToggleTheme, {
    allowInInput: true,
    description: "Toggle Dark / Light theme",
  });
  useShortcut(
    "mod+,",
    () => {
      if (activeView === "onboarding") return;
      setActiveView((prev) => (prev === "settings" ? "fleet" : "settings"));
    },
    { allowInInput: true, description: "Toggle settings workspace" }
  );
  useShortcut(
    "mod+k",
    () => {
      setPaletteEverOpened(true);
      setPaletteMode("commands");
      setPaletteOpen((open) => !open);
    },
    { allowInInput: true, description: "Open command palette" }
  );
  useShortcut(inFleet ? "shift+/" : null, () => openPalette("shortcuts"), {
    description: "Show keyboard shortcuts",
  });

  const activeDispatchResult = selectedEntry
    ? (dispatchResults[selectedEntry.role] ?? null)
    : null;

  const selectedSlotIndex = useMemo(() => {
    if (!selectedEntry) return undefined;
    const idx = orderedEntries.findIndex((e) => e.role === selectedEntry.role);
    return idx >= 0 ? idx + 1 : undefined;
  }, [orderedEntries, selectedEntry]);

  const handleConfigApplied = useCallback(
    async (updatedEnv: EnvironmentReport, msg: string, returnToFleet: boolean) => {
      pushFeedback(msg, "ok");
      setEnvReport(updatedEnv);
      if (returnToFleet) {
        setActiveView("fleet");
      }
      const dirs = await listRepoDirs().catch(() => null);
      if (mountedRef.current && dirs) {
        setRepoDirs(dirs);
      }
      await refreshStatus(true, true);
    },
    [pushFeedback, refreshStatus]
  );

  return (
    <div className="app-shell" data-maximized={isMaximized ? "true" : "false"}>
      <TopBar
        activeView={activeView}
        snapshot={snapshot}
        envReport={envReport}
        colorMode={colorMode}
        refreshing={refreshing}
        busyAction={busyAction}
        isInstalling={installer.installing}
        isMaximized={isMaximized}
        onNavigateView={navigateView}
        onSelectMode={handleSetMode}
        onTogglePreset={handleTogglePreset}
        onOpenCommandPalette={handleOpenCommandPalette}
        onOpenShortcuts={handleOpenShortcuts}
        onRefresh={handleUserRefresh}
        onWarmAll={handleWarmAll}
        onLifecycle={handleLifecycle}
        onClean={handleClean}
        onToggleTheme={handleToggleTheme}
        onToggleMaximizeState={handleRefreshMaximizeState}
      />

      <main className="workspace">
        {activeView === "onboarding" ? (
          <Suspense fallback={<WorkspaceLoader label="Loading setup wizard…" />}>
            <OnboardingWizard
              envReport={envReport}
              snapshot={snapshot}
              initialMode={snapshot?.mode ?? "delegate"}
              initialPreset={snapshot?.preset ?? "pro"}
              installer={installer}
              onEnvUpdated={setEnvReport}
              onCompleted={(updatedEnv, msg) =>
                handleConfigApplied(updatedEnv, msg, true)
              }
            />
          </Suspense>
        ) : activeView === "settings" ? (
          <Suspense fallback={<WorkspaceLoader label="Loading settings…" />}>
            <SettingsWorkspace
              section={settingsSection}
              onSectionChange={setSettingsSection}
              envReport={envReport}
              snapshot={snapshot}
              colorMode={colorMode}
              installer={installer}
              onColorModeChange={setColorMode}
              onSetMode={handleSetMode}
              onSetPreset={handleSetPreset}
              onEnvUpdated={setEnvReport}
              onWorkspaceSaved={(updatedEnv, msg) =>
                handleConfigApplied(updatedEnv, msg, false)
              }
              onProfilesChanged={() => refreshStatus(true, true)}
              onRunOnboarding={() => setActiveView("onboarding")}
            />
          </Suspense>
        ) : (
          <Resizable className="workspace-resizable" autoSaveId="agy-fleet-workspace">
            <ResizablePanel
              id="roster"
              defaultSize={65}
              minSize={54}
              className="workspace-panel-roster"
            >
              <RosterPane
                snapshot={snapshot}
                loadError={loadError}
                selectedRole={selectedEntry?.role ?? null}
                busyAction={busyAction}
                onSelectRole={setSelectedRole}
                onLifecycle={handleLifecycle}
                onSwitchMode={handleSetMode}
                onOpenLogin={handleOpenLogin}
                onRetry={handleRetryRefresh}
              />
            </ResizablePanel>

            <ResizableHandle
              aria-label="Resize inspector pane"
              className="workspace-resize-handle"
            />

            <ResizablePanel
              id="inspector"
              defaultSize={35}
              minSize={28}
              className="workspace-panel-inspector"
            >
              <InspectorPane
                entry={selectedEntry}
                slotIndex={selectedSlotIndex}
                briefInputRef={briefInputRef}
                mode={snapshot?.mode ?? "delegate"}
                fetchedAt={snapshot?.fetched_at ?? null}
                repoDirs={repoDirs}
                busyAction={busyAction}
                dispatching={dispatching}
                dispatchResult={activeDispatchResult}
                onWarmMember={handleWarmTarget}
                onOpenTerminal={handleOpenTerminal}
                onDispatch={handleDispatch}
                onCancelDispatch={handleCancelDispatch}
              />
            </ResizablePanel>
          </Resizable>
        )}
      </main>

      <footer className="status-strip" aria-label="Status and keyboard shortcuts">
        <div className="status-strip-left">
          <div
            className={`status-feedback tone-${feedback?.tone ?? "neutral"}`}
            role="status"
            aria-live="polite"
            data-testid="status-feedback"
          >
            {feedback ? (
              <>
                <span className="status-dot" aria-hidden="true" />
                <time className="status-time-chip">{feedback.timestamp}</time>
                <span className="status-feedback-msg">
                  {feedback.message.replace(/\s*[\u00B7\u2022\u2219\u22C5]\s*/g, " — ")}
                </span>
              </>
            ) : (
              <span>{snapshot ? "Fleet ready" : "Probing fleet…"}</span>
            )}
          </div>
          {activeView === "fleet" && selectedEntry && (
            <span className="status-unit-lock" data-testid="status-unit-lock">
              LOCK: {selectedEntry.name.toUpperCase()}
            </span>
          )}
        </div>

        <div className="shortcut-hints">
          {activeView === "fleet" && (
            <>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => stepSelection(1)}
                aria-label="Next fleet unit (J or Down Arrow)"
              >
                <kbd className="kbd-cap">↑↓</kbd>
                <span>Unit</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={handleCycleMode}
                aria-label="Cycle routing mode (M)"
              >
                <kbd className="kbd-cap">M</kbd>
                <span>Mode</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={handleTogglePreset}
                aria-label="Toggle PRO or ULTRA preset (P)"
              >
                <kbd className="kbd-cap">P</kbd>
                <span>Tier</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={handleFocusBrief}
                aria-label="Focus mission brief (B)"
              >
                <kbd className="kbd-cap">B</kbd>
                <span>Brief</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={handleUserRefresh}
                aria-label="Refresh fleet status (R)"
              >
                <kbd className="kbd-cap">R</kbd>
                <span>Scan</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => selectedEntry && handleWarmTarget(selectedEntry.role)}
                aria-label="Warm selected unit 5H window (W)"
              >
                <kbd className="kbd-cap">W</kbd>
                <span>Warm</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => openPalette("commands")}
                aria-label="Open command palette (Ctrl+K)"
              >
                <kbd className="kbd-cap">Ctrl+K</kbd>
                <span>Cmd</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => navigateView("settings")}
                aria-label="Open settings (Ctrl+,)"
              >
                <kbd className="kbd-cap">Ctrl+,</kbd>
                <span>Prefs</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => openPalette("shortcuts")}
                aria-label="Show keyboard shortcuts (?)"
                data-testid="status-shortcuts-btn"
              >
                <kbd className="kbd-cap">?</kbd>
                <span>Keys</span>
              </button>
            </>
          )}
          {activeView === "settings" && (
            <>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => navigateView("fleet")}
                aria-label="Return to Fleet workspace (Esc)"
              >
                <kbd className="kbd-cap">Esc</kbd>
                <span>Fleet</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => openPalette("commands")}
                aria-label="Open command palette (Ctrl+K)"
              >
                <kbd className="kbd-cap">Ctrl+K</kbd>
                <span>Cmd</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => openPalette("shortcuts")}
                aria-label="Show keyboard shortcuts (?)"
                data-testid="status-shortcuts-btn"
              >
                <kbd className="kbd-cap">?</kbd>
                <span>Keys</span>
              </button>
            </>
          )}
          {activeView === "onboarding" && (
            <>
              {canExitOnboarding && (
                <button
                  type="button"
                  className="hotkey-chip"
                  onClick={() => navigateView("fleet")}
                  aria-label="Return to Fleet workspace (Esc)"
                >
                  <kbd className="kbd-cap">Esc</kbd>
                  <span>Fleet</span>
                </button>
              )}
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => openPalette("commands")}
                aria-label="Open command palette (Ctrl+K)"
              >
                <kbd className="kbd-cap">Ctrl+K</kbd>
                <span>Cmd</span>
              </button>
              <button
                type="button"
                className="hotkey-chip"
                onClick={() => openPalette("shortcuts")}
                aria-label="Show keyboard shortcuts (?)"
                data-testid="status-shortcuts-btn"
              >
                <kbd className="kbd-cap">?</kbd>
                <span>Keys</span>
              </button>
            </>
          )}
        </div>
      </footer>

      {(paletteOpen || paletteEverOpened) && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            initialMode={paletteMode}
            snapshot={snapshot}
            orderedEntries={orderedEntries}
            selectedEntry={selectedEntry}
            colorMode={colorMode}
            onOpenChange={setPaletteOpen}
            onSwitchPaletteMode={setPaletteMode}
            onSelectRole={(role) => {
              setActiveView("fleet");
              setSelectedRole(role);
              revealAndFocusRow(role);
            }}
            onSelectMode={handleSetMode}
            onCycleMode={handleCycleMode}
            onTogglePreset={handleTogglePreset}
            onRefresh={handleUserRefresh}
            onWarmSelected={() => {
              if (selectedEntry) handleWarmTarget(selectedEntry.role);
            }}
            onWarmAll={() => handleWarmTarget("all")}
            onFocusBrief={handleFocusBrief}
            onLoginSelected={handleLoginSelected}
            onCopySelectedCli={handleCopySelectedCli}
            onToggleTheme={handleToggleTheme}
            onLifecycle={handleLifecycle}
            onNavigateFleet={() => navigateView("fleet")}
            onOpenSettings={openSettingsSection}
            onOpenOnboarding={() => navigateView("onboarding")}
          />
        </Suspense>
      )}

      <ToastRegion className="toast-region" side="bottom" align="start" maxVisible={2}>
        {() => (
          <Toast className="ui-toast">
            <div className="ui-toast-body">
              <ToastTitle className="ui-toast-title" />
              <ToastDescription className="ui-toast-description" />
            </div>
            <ToastClose className="ui-toast-close" aria-label="Dismiss notification">
              <X size={12} aria-hidden="true" />
            </ToastClose>
          </Toast>
        )}
      </ToastRegion>

      <div className="window-bevel-overlay" data-testid="window-bevel" aria-hidden="true" />
    </div>
  );
}

export default App;
