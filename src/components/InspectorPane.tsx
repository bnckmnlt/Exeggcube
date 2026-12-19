import {
  memo,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Meter, MeterIndicator, MeterTrack } from "@ui-sdk/react/meter";
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Separator } from "@ui-sdk/react/separator";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import {
  Box,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Cpu,
  Flame,
  KeyRound,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  X,
} from "lucide-react";
import {
  isDispatchSuccess,
  type DispatchRequest,
  type DispatchResult,
  type FleetEntry,
  type FleetMode,
  type QuotaWindow,
} from "../types";

const CUSTOM_CWD_VALUE = "__custom__";

interface InspectorPaneProps {
  entry: FleetEntry | null;
  slotIndex?: number;
  briefInputRef?: RefObject<HTMLTextAreaElement | null>;
  mode: FleetMode;
  fetchedAt: string | null;
  repoDirs: string[];
  busyAction: string | null;
  dispatching: boolean;
  dispatchResult: DispatchResult | null;
  onWarmMember: (role: string) => void;
  onOpenTerminal: (role: string, action: "login" | "shell") => void;
  onDispatch: (req: DispatchRequest) => Promise<void>;
  onCancelDispatch: () => void;
}

export function secondQuotaLabel(magpieProvider?: string): string {
  const normalized = (magpieProvider ?? "").trim().toLowerCase();
  if (!normalized) return "Claude / GPT";
  if (normalized.includes("aws") || normalized === "q" || normalized.includes("amazon")) {
    return "AWS-Q";
  }
  if (normalized.includes("codex") || normalized.includes("openai")) {
    return "Codex";
  }
  if (normalized.includes("grok") || normalized.includes("xai")) {
    return "Grok";
  }
  return "Claude / GPT";
}

export function buildCliDispatchCommand(options: {
  agent: string;
  cwd: string;
  brief: string;
  forceDocker?: boolean;
  conversation?: string | null;
}): string {
  const dockerFlag = options.forceDocker ? "--docker " : "";
  const convFlag = options.conversation ? `--conversation ${options.conversation} ` : "";
  const briefText = options.brief.trim() || "<brief>";
  const normalizedCwd =
    options.cwd === "~"
      ? "$HOME"
      : options.cwd.startsWith("~/")
        ? `$HOME/${options.cwd.slice(2)}`
        : options.cwd;
  return `agy-fleet run ${dockerFlag}${convFlag}${options.agent} --cwd ${JSON.stringify(normalizedCwd)} ${JSON.stringify(briefText)}`;
}

function windowTone(pct: number | null): "ok" | "warn" | "err" | "none" {
  if (pct === null || !Number.isFinite(pct)) return "none";
  if (pct >= 50) return "ok";
  if (pct >= 15) return "warn";
  return "err";
}

function formatUpdatedTime(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function QuotaBar({
  group,
  label,
  quota,
}: {
  group: string;
  label: string;
  quota: QuotaWindow;
}) {
  const tone = windowTone(quota.pct);
  const clamped =
    quota.pct === null || !Number.isFinite(quota.pct)
      ? 0
      : Math.max(0, Math.min(100, quota.pct));
  const resetParts = (quota.reset_formatted || quota.reset || "")
    .split(/\s*(?:[\u00B7\u2022\u2219\u22C5]|\|)\s*/)
    .filter(Boolean);
  const hasReset = resetParts.length > 0 && resetParts[0] !== "—";

  return (
    <Meter
      value={tone === "none" ? 0 : clamped}
      min={0}
      max={100}
      className="quota-bar-block"
      aria-label={`${group} ${label} quota`}
    >
      <div className="quota-bar-header">
        <span className="quota-window-name">{label}</span>
        <span className="quota-window-stats">
          <span className="quota-reset">
            {hasReset ? (
              <>
                <span className="quota-reset-when">Resets {resetParts[0]}</span>
                {resetParts.length >= 2 && (
                  <span className="quota-eta-tag">{resetParts.slice(1).join(" / ")}</span>
                )}
              </>
            ) : (
              <span>—</span>
            )}
          </span>
          <span className="quota-pct">
            {quota.pct === null ? "—" : `${Math.round(quota.pct)}%`}
          </span>
        </span>
      </div>
      <MeterTrack className="quota-track-lg">
        <MeterIndicator
          className={`quota-fill tone-${tone}`}
          style={
            {
              "--quota-clip": `${100 - Math.round(tone === "none" ? 0 : clamped)}%`,
            } as CSSProperties
          }
        />
      </MeterTrack>
    </Meter>
  );
}

function reactorStatus(a: number | null, b: number | null): {
  label: string;
  tone: "ok" | "warn" | "err" | "none";
} {
  const vals = [a, b].filter((v): v is number => v !== null && Number.isFinite(v));
  if (vals.length === 0) return { label: "IDLE", tone: "none" };
  const minVal = Math.min(...vals);
  if (minVal >= 50) return { label: "NOMINAL", tone: "ok" };
  if (minVal >= 15) return { label: "WARN", tone: "warn" };
  return { label: "LOW", tone: "err" };
}

export const InspectorPane = memo(function InspectorPane({
  entry,
  slotIndex,
  briefInputRef,
  mode,
  fetchedAt,
  repoDirs,
  busyAction,
  dispatching,
  dispatchResult,
  onWarmMember,
  onOpenTerminal,
  onDispatch,
  onCancelDispatch,
}: InspectorPaneProps) {
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);
  const [copiedOutput, setCopiedOutput] = useState(false);
  const [selectedRepo, setSelectedRepo] = useState<string>(() => repoDirs[0] ?? "~/repos");
  const [customCwdMode, setCustomCwdMode] = useState(false);
  const [customCwd, setCustomCwd] = useState<string>(() => repoDirs[0] ?? "~/repos");
  const [brief, setBrief] = useState("");
  const [forceDocker, setForceDocker] = useState(false);
  const [activeConversation, setActiveConversation] = useState<string | null>(null);

  useEffect(() => {
    if (repoDirs.length > 0 && !customCwdMode && !repoDirs.includes(selectedRepo)) {
      setSelectedRepo(repoDirs[0]);
    }
  }, [repoDirs, selectedRepo, customCwdMode]);

  useEffect(() => {
    if (mode !== "magpie") {
      setForceDocker(false);
    }
  }, [mode]);

  useEffect(() => {
    setActiveConversation(null);
  }, [entry?.role]);

  const cwdOptions = useMemo(() => {
    const items = repoDirs.map((dir) => ({ value: dir, label: dir }));
    items.push({ value: CUSTOM_CWD_VALUE, label: "Custom path…" });
    return items;
  }, [repoDirs]);

  const selectValue =
    customCwdMode || repoDirs.length === 0
      ? CUSTOM_CWD_VALUE
      : repoDirs.includes(selectedRepo)
        ? selectedRepo
        : repoDirs[0];

  const effectiveCwd = (customCwdMode || repoDirs.length === 0 ? customCwd : selectValue).trim();

  if (!entry) {
    return (
      <aside className="inspector-pane" aria-label="Member inspector">
        <div className="inspector-bay-header" aria-hidden="true">
          <div className="bay-meta-left">
            <span className="kicker-pair">
              <span className="bay-sector-tag">DECK</span>
              <span className="bay-tier-tag">UNIT --</span>
            </span>
          </div>
          <span className="skeleton-bar" style={{ width: "54px", height: "16px" }} />
        </div>
        <div className="inspector-content">
          <div className="inspector-section">
            <div className="skeleton-bar" style={{ width: "160px", height: "16px" }} />
            <div className="skeleton-bar" style={{ width: "220px" }} />
            <div className="skeleton-bar" style={{ width: "140px" }} />
          </div>
          <Separator decorative className="inspector-separator" />
          <div className="inspector-section">
            <div className="skeleton-bar" style={{ width: "100%", height: "48px" }} />
          </div>
          <Separator decorative className="inspector-separator" />
          <div className="inspector-section">
            <div className="skeleton-bar" style={{ width: "100%", height: "64px" }} />
          </div>
        </div>
      </aside>
    );
  }

  const isBusy = busyAction !== null;
  const secondLabel = secondQuotaLabel(entry.magpie_provider);
  const showFallback =
    Boolean(entry.docker_model) && entry.docker_model !== entry.model;
  const showGuidance =
    Boolean(entry.error) ||
    (Boolean(entry.guidance) && entry.guidance_severity !== "ok");
  const guidanceText = entry.error || entry.guidance;
  const guidanceSev = entry.error
    ? "err"
    : entry.guidance_severity === "err"
      ? "err"
      : "warn";

  const accountLabel = (
    entry.magpie_provider
      ? `${entry.magpie_provider} / ${entry.magpie_user || entry.email || "connected"}`
      : (entry.email ?? "Not signed in")
  ).replace(/\s*[\u00B7\u2022\u2219\u22C5]\s*/g, " / ");
  const accountCopyValue = entry.magpie_provider
    ? entry.magpie_user || entry.email || ""
    : entry.email || "";
  const containerValue =
    !entry.is_host && entry.runner && entry.runner !== "docker"
      ? entry.magpie_provider
        ? `magpie (${entry.magpie_provider})`
        : "host (main)"
      : entry.container || "host";
  const keyringOk = Boolean(entry.magpie_ready || entry.local_ready || entry.keyring_ok);
  const rawMount = (entry.mount_mode || "").trim().toLowerCase();
  const mountLabel = entry.is_host
    ? "HOST"
    : rawMount === "rw" || rawMount.includes("read-write")
      ? "RW"
      : rawMount === "ro" || rawMount.includes("read-only")
        ? "RO"
        : rawMount
          ? rawMount.toUpperCase()
          : "RO";
  const unitSlotLabel = `UNIT ${String(slotIndex ?? (entry.is_host ? 1 : 2)).padStart(2, "0")}`;
  const geminiReactor = reactorStatus(entry.quotas.gemini_5h.pct, entry.quotas.gemini_weekly.pct);
  const secondReactor = reactorStatus(entry.quotas.other_5h.pct, entry.quotas.other_weekly.pct);

  const canDispatch =
    !entry.is_host && !dispatching && brief.trim().length > 0 && effectiveCwd.length > 0;

  const handleCopyEmail = async () => {
    if (!accountCopyValue) return;
    try {
      await navigator.clipboard.writeText(accountCopyValue);
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleCopyCli = async () => {
    const cli = buildCliDispatchCommand({
      agent: entry.agent || entry.role,
      cwd: effectiveCwd || repoDirs[0] || "~/repos",
      brief,
      forceDocker: mode === "magpie" && forceDocker,
      conversation: activeConversation,
    });
    try {
      await navigator.clipboard.writeText(cli);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleCopyOutput = async () => {
    if (!dispatchResult) return;
    const text =
      !isDispatchSuccess(dispatchResult)
        ? dispatchResult.error || dispatchResult.response || ""
        : dispatchResult.response || "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedOutput(true);
      window.setTimeout(() => setCopiedOutput(false), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  const submitDispatch = async () => {
    if (!canDispatch) return;
    const req: DispatchRequest = {
      worker: entry.role,
      cwd: effectiveCwd,
      brief: brief.trim(),
      force: true,
      force_docker: mode === "magpie" ? forceDocker : undefined,
      ...(activeConversation ? { conversation: activeConversation } : {}),
    };
    await onDispatch(req);
  };

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitDispatch();
  };

  const handleBriefKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submitDispatch();
    }
  };

  const dispatchFailed =
    dispatchResult !== null && !isDispatchSuccess(dispatchResult);

  return (
    <aside className="inspector-pane" aria-label="Member inspector">
      <div className="inspector-bay-header">
        <div className="bay-meta-left">
          <span className="kicker-pair">
            <span className="bay-sector-tag">DECK</span>
            <span className="bay-tier-tag">{unitSlotLabel}</span>
          </span>
          <span className={`mount-pill is-${mountLabel.toLowerCase()}`}>{mountLabel}</span>
        </div>
        <span className={`state-badge sev-${entry.state_severity}`}>{entry.state_label}</span>
      </div>
      <ScrollArea className="pane-scroll-area" type="hover">
        <ScrollAreaViewport
          className="inspector-scroll-viewport"
          role="region"
          aria-label="Member details"
        >
          <ScrollAreaContent className="inspector-content">
            <section className="inspector-section">
              <div className="dossier-card">
                <div className="inspector-title-row">
                  <div className="inspector-title-group">
                    <h2 className="inspector-title" data-testid="inspector-title">
                      {entry.name}
                    </h2>
                    <span className="role-chip">{entry.is_host ? "host" : entry.role}</span>
                  </div>
                </div>

                <div className="dossier-comms-bar">
                  <span
                    className={`dossier-comms-dot ${
                      accountCopyValue ? (keyringOk ? "is-ok" : "is-warn") : "is-off"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="email-value" title={accountLabel}>
                    {accountLabel}
                  </span>
                  {accountCopyValue && (
                    <Button
                      className="cmd-copy-btn btn-ghost"
                      onClick={() => void handleCopyEmail()}
                      aria-label="Copy account email"
                    >
                      {copiedEmail ? (
                        <Check size={12} aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                    </Button>
                  )}
                </div>

                <div className="model-detail-row dossier-model-bar">
                  <Cpu size={13} className="dossier-micro-icon" aria-hidden="true" />
                  <span className="model-pill" data-testid="inspector-model">
                    {entry.model || "—"}
                  </span>
                  {showFallback && (
                    <span className="fallback-tag" data-testid="inspector-docker-fallback">
                      docker: {entry.docker_model}
                    </span>
                  )}
                </div>
              </div>
            </section>

            <Separator decorative className="inspector-separator" />

            <section className="inspector-section">
              <div className="section-heading-row">
                <h3 className="section-heading">Runtime</h3>
                <span className="section-telemetry-tag" aria-hidden="true">
                  TELEMETRY
                </span>
              </div>
              <div className="meta-grid">
                <div className="meta-item">
                  <span className="meta-label">
                    <Box size={11} aria-hidden="true" />
                    <span>Container</span>
                  </span>
                  <span className="meta-value" title={containerValue}>
                    {containerValue}
                  </span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">
                    <Cpu size={11} aria-hidden="true" />
                    <span>Runner</span>
                  </span>
                  <span className="meta-value">
                    {entry.runner || (entry.is_host ? "host" : "docker")}
                  </span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">
                    {keyringOk ? (
                      <ShieldCheck size={11} aria-hidden="true" />
                    ) : (
                      <KeyRound size={11} aria-hidden="true" />
                    )}
                    <span>Keyring</span>
                  </span>
                  <span className={`meta-value ${keyringOk ? "is-ok" : "is-err"}`}>
                    <span className="meta-status-dot" aria-hidden="true" />
                    <span>{keyringOk ? "ok" : "error"}</span>
                  </span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">
                    <Clock size={11} aria-hidden="true" />
                    <span>Updated</span>
                  </span>
                  <span className="meta-value">{formatUpdatedTime(fetchedAt)}</span>
                </div>
              </div>

              {showGuidance && (
                <div
                  className={`guidance-banner sev-${guidanceSev}`}
                  role="status"
                  data-testid="inspector-guidance"
                >
                  {guidanceText}
                </div>
              )}
            </section>

            <Separator decorative className="inspector-separator" />

            <section className="inspector-section">
              <div className="section-heading-row">
                <h3 className="section-heading">Quotas &amp; Resets</h3>
                <span className="section-telemetry-tag" aria-hidden="true">
                  POWER CELLS
                </span>
              </div>
              <div className="quota-grid">
                <div className="quota-group">
                  <div className="quota-group-header">
                    <span className="quota-group-label quota-group-title">Gemini</span>
                    <span className={`reactor-status-tag tone-${geminiReactor.tone}`} aria-hidden="true">
                      {geminiReactor.label}
                    </span>
                  </div>
                  <QuotaBar group="Gemini" label="5H" quota={entry.quotas.gemini_5h} />
                  <QuotaBar group="Gemini" label="Weekly" quota={entry.quotas.gemini_weekly} />
                </div>

                <div className="quota-group">
                  <div className="quota-group-header">
                    <span
                      className="quota-group-label quota-group-title"
                      data-testid="second-quota-label"
                    >
                      {secondLabel}
                    </span>
                    <span className={`reactor-status-tag tone-${secondReactor.tone}`} aria-hidden="true">
                      {secondReactor.label}
                    </span>
                  </div>
                  <QuotaBar group={secondLabel} label="5H" quota={entry.quotas.other_5h} />
                  <QuotaBar group={secondLabel} label="Weekly" quota={entry.quotas.other_weekly} />
                </div>
              </div>
            </section>

            <Separator decorative className="inspector-separator" />

            <section className="inspector-section">
              <div className="section-heading-row">
                <h3 className="section-heading">Actions</h3>
                <span className="section-telemetry-tag" aria-hidden="true">
                  OPS DECK
                </span>
              </div>
              <div className="ops-action-grid">
                <Button
                  className="btn btn-secondary ops-deck-btn ops-deck-btn-primary"
                  onClick={() => onWarmMember(entry.role)}
                  disabled={isBusy || (!entry.running && !entry.is_host)}
                >
                  <span className="ops-deck-btn-main">
                    <Flame size={14} aria-hidden="true" />
                    <span>Warm 5H</span>
                  </span>
                  <kbd className="btn-kbd" aria-hidden="true">
                    W
                  </kbd>
                </Button>

                <div className="ops-action-subgrid">
                  <Button
                    className="btn btn-secondary ops-deck-btn"
                    onClick={() => onOpenTerminal(entry.role, "login")}
                    disabled={isBusy || entry.is_host || !entry.running}
                    data-agent-confirm="Opens an interactive host terminal"
                  >
                    <span className="ops-deck-btn-main">
                      <KeyRound size={14} aria-hidden="true" />
                      <span>Login in Terminal</span>
                    </span>
                    <kbd className="btn-kbd" aria-hidden="true">
                      L
                    </kbd>
                  </Button>

                  <Button
                    className="btn btn-secondary ops-deck-btn"
                    onClick={() => onOpenTerminal(entry.role, "shell")}
                    disabled={isBusy || entry.is_host || !entry.running}
                    data-agent-confirm="Opens an interactive host terminal"
                  >
                    <span className="ops-deck-btn-main">
                      <Terminal size={14} aria-hidden="true" />
                      <span>Shell in Terminal</span>
                    </span>
                  </Button>
                </div>
              </div>
            </section>

            <Separator decorative className="inspector-separator" />

            <section className="inspector-section">
              <div className="section-heading-row">
                <h3 className="section-heading">Dispatch Task</h3>
                <Button
                  className="btn btn-compact btn-secondary"
                  onClick={() => void handleCopyCli()}
                  aria-label="Copy CLI dispatch command"
                  data-testid="copy-cli-btn"
                >
                  {copiedCli ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  <span>Copy CLI</span>
                  <kbd className="btn-kbd" aria-hidden="true">
                    C
                  </kbd>
                </Button>
              </div>

              <div className="dispatch-console-card">
                <form className="dispatch-form" onSubmit={handleFormSubmit}>
                <Field className="form-field">
                  <FieldLabel className="field-label">Working Directory</FieldLabel>
                  <Select
                    items={cwdOptions}
                    value={selectValue}
                    modal={false}
                    onValueChange={(next) => {
                      if (!next) return;
                      if (next === CUSTOM_CWD_VALUE) {
                        setCustomCwdMode(true);
                      } else {
                        setCustomCwdMode(false);
                        setSelectedRepo(next);
                        setCustomCwd(next);
                      }
                    }}
                    disabled={dispatching}
                  >
                    <SelectTrigger className="form-select">
                      <SelectValue className="form-select-value" />
                      <ChevronDown size={13} className="select-chevron" aria-hidden="true" />
                    </SelectTrigger>
                    <SelectContent className="ui-popup select-popup" sideOffset={4}>
                      {cwdOptions.map((opt) => (
                        <SelectItem
                          key={opt.value}
                          value={opt.value}
                          className="select-item"
                        >
                          <SelectItemIndicator keepMounted className="select-item-indicator">
                            <Check size={12} aria-hidden="true" />
                          </SelectItemIndicator>
                          <span className="select-item-label">{opt.label}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                {(customCwdMode || repoDirs.length === 0) && (
                  <Field className="form-field">
                    <FieldLabel className="field-label">Custom Path</FieldLabel>
                    <Input
                      value={customCwd}
                      onValueChange={setCustomCwd}
                      className="form-input"
                      placeholder="~/repos/my-app"
                      disabled={dispatching}
                    />
                  </Field>
                )}

                {activeConversation && (
                  <div className="session-pill-row" data-testid="active-session-pill">
                    <span className="session-pill">
                      <MessageSquare size={12} aria-hidden="true" />
                      <span>Session: conv:{activeConversation.slice(0, 8)}</span>
                    </span>
                    <Button
                      className="cmd-copy-btn btn-ghost"
                      onClick={() => setActiveConversation(null)}
                      aria-label="Clear active conversation session"
                    >
                      <X size={12} aria-hidden="true" />
                    </Button>
                  </div>
                )}

                <Field className="form-field">
                  <div className="field-label-row">
                    <FieldLabel className="field-label">Brief</FieldLabel>
                    <span className="field-kbd-hint" aria-hidden="true">
                      Press <kbd className="kbd-cap">B</kbd> to focus
                    </span>
                  </div>
                  <Textarea
                    ref={briefInputRef}
                    autoResize
                    value={brief}
                    onValueChange={setBrief}
                    onKeyDown={handleBriefKeyDown}
                    className="form-textarea"
                    rows={3}
                    placeholder={
                      entry.is_host
                        ? "Select a worker (keys 2–7) to dispatch a task…"
                        : `Task brief for ${entry.name} (${entry.role})…`
                    }
                    disabled={dispatching || entry.is_host}
                  />
                </Field>

                {mode === "magpie" && !entry.is_host && (
                  <Field className="checkbox-row">
                    <Checkbox
                      checked={forceDocker}
                      onCheckedChange={(c) => setForceDocker(c === true)}
                      disabled={dispatching}
                      className="ui-checkbox"
                    >
                      <CheckboxIndicator className="ui-checkbox-indicator">
                        <Check size={11} aria-hidden="true" />
                      </CheckboxIndicator>
                    </Checkbox>
                    <FieldLabel className="checkbox-label">Force Docker (--docker)</FieldLabel>
                  </Field>
                )}

                {entry.is_host && (
                  <p className="dispatch-note">
                    Host account does not accept worker dispatches. Select a worker row (2–7).
                  </p>
                )}

                <div className="dispatch-footer">
                  {dispatching ? (
                    <Button
                      className="btn btn-md btn-danger"
                      onClick={onCancelDispatch}
                      aria-label="Cancel active task dispatch"
                      data-agent-confirm="Terminates the active agent task"
                      data-testid="dispatch-cancel"
                    >
                      <Square size={12} aria-hidden="true" />
                      <span>Cancel</span>
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      className="btn btn-md btn-primary"
                      disabled={!canDispatch}
                      data-agent-confirm="Dispatches a task to the selected agent worker"
                      data-testid="dispatch-submit"
                    >
                      <Play size={13} aria-hidden="true" />
                      <span>Dispatch Task</span>
                    </Button>
                  )}
                  <span className="dispatch-hint">
                    {dispatching ? (
                      <span className="dispatch-pulse-wrap">
                        <span className="dispatch-pulse-dot" aria-hidden="true" />
                        <span>Running…</span>
                      </span>
                    ) : (
                      <span className="dispatch-kbd-combo" aria-hidden="true">
                        <kbd className="kbd-cap">Ctrl</kbd>
                        <span className="kbd-sep">+</span>
                        <kbd className="kbd-cap">↵</kbd>
                      </span>
                    )}
                  </span>
                </div>
              </form>
              </div>

              {dispatchResult && (
                <div className="output-well" aria-live="polite" data-testid="dispatch-output">
                  <div className="output-meta">
                    <span className={`output-status ${dispatchFailed ? "is-err" : "is-done"}`}>
                      {dispatchResult.status}
                    </span>
                    {dispatchResult.duration_seconds !== undefined && (
                      <span>{dispatchResult.duration_seconds.toFixed(2)}s</span>
                    )}
                    {dispatchResult.model && <span>{dispatchResult.model}</span>}
                    {dispatchResult.runner && <span>({dispatchResult.runner})</span>}
                    {dispatchResult.conversation_id && (
                      <Button
                        className={`conv-pill-btn btn-ghost ${
                          activeConversation === dispatchResult.conversation_id ? "is-active" : ""
                        }`}
                        onClick={() => {
                          setActiveConversation(dispatchResult.conversation_id!);
                          toast.info(
                            `Continuing session conv:${dispatchResult.conversation_id!.slice(0, 8)}`
                          );
                        }}
                        aria-label="Continue conversation in next dispatch"
                        data-testid="continue-conv-btn"
                      >
                        conv:{dispatchResult.conversation_id.slice(0, 8)}
                      </Button>
                    )}
                    <div className="output-meta-actions">
                      <Button
                        className="cmd-copy-btn btn-ghost"
                        onClick={() => void handleCopyOutput()}
                        aria-label="Copy dispatch output"
                      >
                        {copiedOutput ? (
                          <Check size={12} aria-hidden="true" />
                        ) : (
                          <Copy size={12} aria-hidden="true" />
                        )}
                      </Button>
                      {dispatchFailed && !entry.is_host && (
                        <Button
                          className="btn btn-retry btn-secondary"
                          onClick={() => void submitDispatch()}
                          disabled={!canDispatch}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          <span>Retry</span>
                        </Button>
                      )}
                    </div>
                  </div>
                  <ScrollArea className="output-scroll-area" type="hover">
                    <ScrollAreaViewport
                      className="output-scroll-viewport"
                      role="region"
                      aria-label="Dispatch output"
                    >
                      <ScrollAreaContent>
                        <pre className={`output-pre ${dispatchFailed ? "is-err" : ""}`}>
                          {dispatchFailed
                            ? dispatchResult.error ||
                              dispatchResult.response ||
                              "Dispatch failed without error output."
                            : dispatchResult.response || "Task completed with empty response."}
                        </pre>
                      </ScrollAreaContent>
                    </ScrollAreaViewport>
                    <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
                      <ScrollAreaThumb className="scroll-thumb" />
                    </ScrollAreaScrollbar>
                  </ScrollArea>
                </div>
              )}
            </section>
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
          <ScrollAreaThumb className="scroll-thumb" />
        </ScrollAreaScrollbar>
      </ScrollArea>
    </aside>
  );
});
