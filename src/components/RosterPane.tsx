import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@ui-sdk/react/button";
import { Listbox, ListboxItem, ListboxSeparator } from "@ui-sdk/react/listbox";
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import { AlertTriangle, Check, Copy, Play } from "lucide-react";
import { secondQuotaLabel } from "./InspectorPane";
import { modeDisplayLabel } from "./TopBar";
import type { FleetEntry, FleetMode, FleetSnapshot, QuotaWindow } from "../types";

type RosterFilter = "all" | "ready" | "attention";

interface RosterPaneProps {
  snapshot: FleetSnapshot | null;
  loadError: string | null;
  selectedRole: string | null;
  busyAction: string | null;
  onSelectRole: (role: string) => void;
  onLifecycle: (action: "up" | "restart") => void;
  onSwitchMode: (mode: FleetMode) => void;
  onOpenLogin: (role: string) => void;
  onRetry: () => void;
}

interface AlertRemediation {
  label: string;
  command: string;
  confirm?: string;
  run: () => void;
}

const WORKER_ROLES = ["designer", "frontend", "backend", "tester", "qa", "reviewer"] as const;
const SKELETON_ROWS = [1, 2, 3, 4, 5, 6] as const;

function quotaTone(a: number | null, b: number | null): {
  pct: number;
  tone: "ok" | "warn" | "err" | "none";
} {
  const vals = [a, b].filter((v): v is number => v !== null && Number.isFinite(v));
  if (vals.length === 0) return { pct: 0, tone: "none" };
  const minVal = Math.max(0, Math.min(100, Math.min(...vals)));
  if (minVal >= 50) return { pct: minVal, tone: "ok" };
  if (minVal >= 15) return { pct: minVal, tone: "warn" };
  return { pct: minVal, tone: "err" };
}

function formatQuotaPair(a: number | null, b: number | null): string {
  if (a === null && b === null) return "—";
  const left = a === null ? "—" : `${Math.round(a)}%`;
  const right = b === null ? "—" : `${Math.round(b)}%`;
  return `${left} / ${right}`;
}

function findMentionedWorkerRole(message: string, entries: FleetEntry[]): string | null {
  const lower = message.toLowerCase();
  for (const role of WORKER_ROLES) {
    if (new RegExp(`\\b${role}\\b`, "i").test(lower)) {
      return role;
    }
  }
  for (const entry of entries) {
    if (!entry.is_host && entry.name && lower.includes(entry.name.toLowerCase())) {
      return entry.role;
    }
  }
  return null;
}

function resolveRemediation(
  message: string,
  entries: FleetEntry[],
  handlers: {
    onLifecycle: (action: "up" | "restart") => void;
    onSwitchMode: (mode: FleetMode) => void;
    onOpenLogin: (role: string) => void;
  }
): AlertRemediation {
  const lower = message.toLowerCase();
  const role = findMentionedWorkerRole(message, entries);

  if (lower.includes("stopped") || lower.includes("not running") || lower.includes("0/6")) {
    return {
      label: "Start Fleet",
      command: "agy-fleet up",
      run: () => handlers.onLifecycle("up"),
    };
  }
  if (lower.includes("magpie") || lower.includes("proxy") || lower.includes("offline")) {
    return {
      label: "Switch Mode",
      command: "agy-fleet mode delegate",
      run: () => handlers.onSwitchMode("delegate"),
    };
  }
  if (
    lower.includes("no-auth") ||
    lower.includes("unauth") ||
    lower.includes("login") ||
    lower.includes("dup") ||
    lower.includes("duplicate")
  ) {
    const targetRole =
      role ??
      entries.find((e) => !e.is_host && (!e.authed || e.duplicate_with.length > 0))?.role ??
      "qa";
    return {
      label: `Login ${targetRole}`,
      command: `agy-fleet login ${targetRole}`,
      confirm: "Opens an interactive host terminal",
      run: () => handlers.onOpenLogin(targetRole),
    };
  }
  if (lower.includes("kr-err") || lower.includes("keyring") || lower.includes("timeout")) {
    return {
      label: "Restart Fleet",
      command: "agy-fleet restart",
      confirm: "Restarts all fleet Docker containers",
      run: () => handlers.onLifecycle("restart"),
    };
  }
  return {
    label: "Restart Fleet",
    command: "agy-fleet restart",
    confirm: "Restarts all fleet Docker containers",
    run: () => handlers.onLifecycle("restart"),
  };
}

const sanitizeDots = (text: string): string => text.replace(/\s*[\u00B7\u2022\u2219\u22C5]\s*/g, " / ");

const QuotaCell = memo(function QuotaCell({
  memberName,
  group,
  fiveH,
  weekly,
}: {
  memberName: string;
  group: string;
  fiveH: QuotaWindow;
  weekly: QuotaWindow;
}) {
  const { pct, tone } = quotaTone(fiveH.pct, weekly.pct);
  const label = formatQuotaPair(fiveH.pct, weekly.pct);
  const fiveHReset = sanitizeDots(fiveH.reset_formatted || fiveH.reset || "—");
  const weeklyReset = sanitizeDots(weekly.reset_formatted || weekly.reset || "—");
  const scale =
    tone === "none" || !Number.isFinite(pct) ? 0 : Math.min(1, Math.max(0, pct / 100));
  const clipRight = `${Math.round((1 - scale) * 100)}%`;

  return (
    <div
      className="quota-cell"
      title={`${memberName} ${group} — 5H: ${fiveHReset} | Weekly: ${weeklyReset}`}
    >
      <span className={`quota-nums tabular-nums ${tone === "none" ? "is-empty" : ""}`}>
        {label}
      </span>
      <div className="quota-track" aria-hidden="true">
        <div
          className={`quota-fill tone-${tone}`}
          style={
            {
              "--quota-clip": clipRight,
            } as CSSProperties
          }
        />
      </div>
    </div>
  );
});

const EMPTY_QUOTA: QuotaWindow = { pct: null, reset: "", reset_formatted: "—" };

const RosterRow = memo(function RosterRow({
  entry,
  slotIndex,
}: {
  entry: FleetEntry;
  slotIndex: number;
}) {
  const providerGroup = secondQuotaLabel(entry.magpie_provider);
  const displayName = entry.is_host ? "main (host)" : `${entry.name} / ${entry.role}`;
  const hideGeminiQuota = !entry.is_host && (entry.magpie_ready ?? Boolean(entry.magpie_provider));
  const accountTitle = entry.magpie_provider
    ? `${entry.magpie_provider}: ${entry.magpie_user || "connected"}${
        entry.email ? ` (Docker fallback: ${entry.email})` : ""
      }`
    : (entry.email ?? "Not signed in");
  const runnerTag = (
    entry.is_host
      ? "host"
      : entry.local_ready
        ? "local"
        : entry.runner || "docker"
  ).toUpperCase();

  return (
    <ListboxItem
      value={entry.role}
      label={displayName}
      className="roster-row"
      data-role-row={entry.role}
      data-testid={`roster-row-${entry.role}`}
    >
      <div className="member-cell">
        <div className="member-identity">
          <kbd className="unit-slot-kbd" aria-hidden="true">
            {slotIndex}
          </kbd>
          <span className="row-active-dot" aria-hidden="true" />
          <span className="member-name">{entry.name}</span>
          <span className="member-role-tag">
            {entry.is_host ? "host" : entry.role}
          </span>
        </div>
        {entry.magpie_provider ? (
          <span className="email-cell email-cell-provider" title={accountTitle}>
            <span className="provider-inline-tag">{entry.magpie_provider}</span>
            <span className="email-cell-sep" aria-hidden="true">
              {" / "}
            </span>
            <span className="email-cell-value">{entry.magpie_user || entry.email || "—"}</span>
          </span>
        ) : (
          <span className="email-cell" title={accountTitle}>
            {entry.email || "—"}
          </span>
        )}
      </div>

      <div className="runtime-cell">
        <div className="runtime-top-row">
          <span className={`state-badge sev-${entry.state_severity}`}>{entry.state_label}</span>
          <span className="runner-micro-tag" aria-hidden="true">
            {runnerTag}
          </span>
        </div>
        <span className="model-cell" title={entry.model}>
          {entry.model_short || entry.model || "—"}
        </span>
      </div>

      <QuotaCell
        memberName={entry.name}
        group="Gemini"
        fiveH={hideGeminiQuota ? EMPTY_QUOTA : entry.quotas.gemini_5h}
        weekly={hideGeminiQuota ? EMPTY_QUOTA : entry.quotas.gemini_weekly}
      />
      <QuotaCell
        memberName={entry.name}
        group={providerGroup}
        fiveH={entry.quotas.other_5h}
        weekly={entry.quotas.other_weekly}
      />
    </ListboxItem>
  );
});

function SkeletonRows() {
  return (
    <div className="roster-listbox" aria-hidden="true">
      <div className="roster-row skeleton-row" data-testid="skeleton-row">
        <div className="member-cell">
          <div className="skeleton-bar" style={{ width: "110px", height: "14px" }} />
          <div className="skeleton-bar" style={{ width: "78%" }} />
        </div>
        <div className="runtime-cell">
          <div className="skeleton-bar" style={{ width: "60px", height: "18px" }} />
          <div className="skeleton-bar" style={{ width: "84px" }} />
        </div>
        <div className="quota-cell">
          <div className="skeleton-bar" style={{ width: "72px" }} />
          <div className="skeleton-bar" style={{ width: "100%", height: "6px" }} />
        </div>
        <div className="quota-cell">
          <div className="skeleton-bar" style={{ width: "72px" }} />
          <div className="skeleton-bar" style={{ width: "100%", height: "6px" }} />
        </div>
      </div>
      <div className="roster-separator" />
      {SKELETON_ROWS.map((n) => (
        <div key={`skeleton-${n}`} className="roster-row skeleton-row" data-testid="skeleton-row">
          <div className="member-cell">
            <div
              className="skeleton-bar"
              style={{ width: `${116 + ((n - 1) % 3) * 18}px`, height: "14px" }}
            />
            <div className="skeleton-bar" style={{ width: `${66 + ((n - 1) % 3) * 8}%` }} />
          </div>
          <div className="runtime-cell">
            <div className="skeleton-bar" style={{ width: "64px", height: "18px" }} />
            <div className="skeleton-bar" style={{ width: "88px" }} />
          </div>
          <div className="quota-cell">
            <div className="skeleton-bar" style={{ width: "72px" }} />
            <div className="skeleton-bar" style={{ width: "100%", height: "6px" }} />
          </div>
          <div className="quota-cell">
            <div className="skeleton-bar" style={{ width: "72px" }} />
            <div className="skeleton-bar" style={{ width: "100%", height: "6px" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export const RosterPane = memo(function RosterPane({
  snapshot,
  loadError,
  selectedRole,
  busyAction,
  onSelectRole,
  onLifecycle,
  onSwitchMode,
  onOpenLogin,
  onRetry,
}: RosterPaneProps) {
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [filter, setFilter] = useState<RosterFilter>("all");
  const prevSelectedRoleRef = useRef<string | null>(selectedRole);
  const isBusy = busyAction !== null;

  useEffect(() => {
    setFilter("all");
  }, [snapshot?.mode]);

  useEffect(() => {
    const prev = prevSelectedRoleRef.current;
    prevSelectedRoleRef.current = selectedRole;
    if (prev === selectedRole || !selectedRole || filter === "all" || !snapshot) return;
    const target = snapshot.entries.find((e) => !e.is_host && e.role === selectedRole);
    if (!target) return;
    const matches =
      filter === "ready" ? target.state_severity === "ok" : target.state_severity !== "ok";
    if (!matches) {
      setFilter("all");
    }
  }, [selectedRole, filter, snapshot]);

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      window.setTimeout(() => {
        setCopiedCmd((cur) => (cur === cmd ? null : cur));
      }, 1500);
    } catch {
      // Clipboard API unavailable in headless context
    }
  };

  const hostEntry = snapshot?.entries.find((e) => e.is_host) ?? null;
  const workerEntries = snapshot?.entries.filter((e) => !e.is_host) ?? [];
  const workersRunning = snapshot?.summary.workers_running ?? 0;
  const workersTotal = snapshot?.summary.workers_total ?? 6;
  const hasReadyWorkers = workerEntries.some(
    (e) => e.state_severity === "ok" || Boolean(e.magpie_ready) || Boolean(e.local_ready)
  );
  const showEmptyWorkers = snapshot !== null && workersRunning === 0 && !hasReadyWorkers;

  const readyCount = workerEntries.filter((e) => e.state_severity === "ok").length;
  const attentionCount = workerEntries.filter((e) => e.state_severity !== "ok").length;
  const indexedWorkers = workerEntries.map((entry, idx) => ({ entry, slotIndex: idx + 2 }));
  const filteredWorkers =
    filter === "ready"
      ? indexedWorkers.filter(({ entry }) => entry.state_severity === "ok")
      : filter === "attention"
        ? indexedWorkers.filter(({ entry }) => entry.state_severity !== "ok")
        : indexedWorkers;
  const sectorLabel = modeDisplayLabel(snapshot?.mode ?? "delegate");
  const presetLabel = (snapshot?.preset ?? "pro").toUpperCase();

  return (
    <section className="roster-pane" aria-label="Fleet member roster">
      <div className="roster-bay-header">
        <div className="bay-meta-left">
          <span className="kicker-pair">
            <span className="bay-sector-tag">SECTOR</span>
            <span className="bay-tier-tag">{sectorLabel}</span>
          </span>
          <span className="bay-tier-tag">{presetLabel}</span>
          <span className="bay-count-tag tabular-nums">
            {snapshot ? `${hostEntry ? "1 host / " : ""}${workerEntries.length} units` : "probing…"}
          </span>
        </div>

        <div className="roster-filter-group" role="group" aria-label="Filter roster status">
          <Button
            className={`roster-filter-btn${filter === "all" ? " is-active" : ""}`}
            onClick={() => setFilter("all")}
            aria-label="Filter roster: All"
            aria-pressed={filter === "all"}
            data-testid="roster-filter-all"
          >
            <span className="roster-filter-inner">
              <span>All</span>
              <span className="filter-count tabular-nums">{workerEntries.length}</span>
            </span>
          </Button>
          <Button
            className={`roster-filter-btn${filter === "ready" ? " is-active" : ""}`}
            onClick={() => setFilter("ready")}
            aria-label="Filter roster: Ready"
            aria-pressed={filter === "ready"}
            data-testid="roster-filter-ready"
          >
            <span className="roster-filter-inner">
              <span>Ready</span>
              <span className="filter-count tabular-nums">{readyCount}</span>
            </span>
          </Button>
          <Button
            className={`roster-filter-btn${filter === "attention" ? " is-active" : ""}`}
            onClick={() => setFilter("attention")}
            aria-label="Filter roster: Attention"
            aria-pressed={filter === "attention"}
            data-testid="roster-filter-attention"
          >
            <span className="roster-filter-inner">
              <span>Attention</span>
              <span className="filter-count tabular-nums">{attentionCount}</span>
            </span>
          </Button>
        </div>
      </div>

      <ScrollArea className="pane-scroll-area" type="hover">
        <ScrollAreaViewport
          className="roster-scroll-viewport"
          role="region"
          aria-label="Fleet roster"
        >
          <ScrollAreaContent className="roster-scroll-content">
            {loadError && (
              <div className="alert-strip" role="alert" data-testid="load-error-strip">
                <div className="alert-row">
                  <div className="alert-main">
                    <AlertTriangle size={15} className="alert-icon" aria-hidden="true" />
                    <span className="alert-text selectable">{loadError}</span>
                  </div>
                  <div className="alert-actions">
                    <Button className="btn btn-secondary" onClick={onRetry} disabled={isBusy}>
                      Retry
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {snapshot && snapshot.alerts.length > 0 && (
              <div className="alert-strip" role="alert" data-testid="alert-strip">
                {snapshot.alerts.map((alertMsg) => {
                  const remediation = resolveRemediation(alertMsg, snapshot.entries, {
                    onLifecycle,
                    onSwitchMode,
                    onOpenLogin,
                  });
                  const isCopied = copiedCmd === remediation.command;
                  return (
                    <div className="alert-row" key={alertMsg}>
                      <div className="alert-main">
                        <AlertTriangle size={15} className="alert-icon" aria-hidden="true" />
                        <span className="alert-text selectable">{alertMsg}</span>
                      </div>
                      <div className="alert-actions">
                        <span className="alert-cmd">
                          <span>{remediation.command}</span>
                          <Button
                            className="cmd-copy-btn btn-ghost"
                            onClick={() => void copyCommand(remediation.command)}
                            aria-label={`Copy command ${remediation.command}`}
                          >
                            {isCopied ? (
                              <Check size={12} aria-hidden="true" />
                            ) : (
                              <Copy size={12} aria-hidden="true" />
                            )}
                          </Button>
                        </span>
                        <Button
                          className="btn btn-secondary"
                          onClick={remediation.run}
                          disabled={isBusy}
                          data-agent-confirm={remediation.confirm}
                        >
                          {remediation.label}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="roster-table">
              <div className="roster-header" role="presentation">
                <span>Member</span>
                <span>Runtime</span>
                <span>Gemini (5H / W)</span>
                <span>Provider (5H / W)</span>
              </div>

              {snapshot === null && !loadError && <SkeletonRows />}

              {snapshot !== null && (
                <>
                  <Listbox
                    aria-label="Fleet members"
                    value={selectedRole}
                    onValueChange={(val) => {
                      if (typeof val === "string") onSelectRole(val);
                    }}
                    activation="automatic"
                    className="roster-listbox"
                  >
                    {hostEntry && <RosterRow entry={hostEntry} slotIndex={1} />}

                    {hostEntry && !showEmptyWorkers && filteredWorkers.length > 0 && (
                      <ListboxSeparator className="roster-separator" />
                    )}

                    {!showEmptyWorkers &&
                      filteredWorkers.map(({ entry, slotIndex }) => (
                        <RosterRow key={entry.role} entry={entry} slotIndex={slotIndex} />
                      ))}
                  </Listbox>

                  {!showEmptyWorkers && workerEntries.length > 0 && filteredWorkers.length === 0 && (
                    <>
                      <div className="roster-separator" role="presentation" />
                      <div className="roster-filter-empty" data-testid="roster-filter-empty">
                        <span>No units match this filter</span>
                        <Button
                          className="btn btn-compact btn-ghost"
                          onClick={() => setFilter("all")}
                          aria-label="Show all fleet units"
                        >
                          Show all
                        </Button>
                      </div>
                    </>
                  )}

                  {showEmptyWorkers && (
                    <>
                      <div className="roster-separator" role="presentation" />
                      <div className="empty-callout" data-testid="empty-fleet-callout">
                        <p className="empty-title">
                          0/{workersTotal} worker containers running
                        </p>
                        <p className="empty-subtitle">
                          Start the Docker worker fleet to monitor quotas and dispatch tasks.
                        </p>
                        <Button
                          className="btn btn-md btn-success"
                          onClick={() => onLifecycle("up")}
                          disabled={isBusy}
                        >
                          <Play size={14} aria-hidden="true" />
                          <span>Start Fleet (agy-fleet up)</span>
                        </Button>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
          <ScrollAreaThumb className="scroll-thumb" />
        </ScrollAreaScrollbar>
        <ScrollAreaScrollbar orientation="horizontal" className="scroll-bar scroll-bar-x">
          <ScrollAreaThumb className="scroll-thumb" />
        </ScrollAreaScrollbar>
      </ScrollArea>
    </section>
  );
});
