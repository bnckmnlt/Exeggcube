import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
} from "@ui-sdk/react/progress";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Check, ChevronDown, Copy, Download, RefreshCw, Square, Terminal } from "lucide-react";
import type { CliToolStatus, EnvironmentReport } from "../../types";
import {
  defaultShellTab,
  getMissingEssentials,
  getShellCommand,
  inferCategory,
  inferLabel,
  inferOptional,
  type ShellKind,
  type ToolchainInstallerController,
} from "./setupCatalog";

interface ToolchainPanelProps {
  env: EnvironmentReport | null;
  installer: ToolchainInstallerController;
}

export function ToolchainPanel({ env, installer }: ToolchainPanelProps) {
  const [shellTab, setShellTab] = useState<ShellKind>(() => defaultShellTab(env));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);

  const prevOsRef = useRef(env?.os);
  useEffect(() => {
    if (env?.os && env.os !== prevOsRef.current) {
      prevOsRef.current = env.os;
      setShellTab(defaultShellTab(env));
    }
  }, [env]);

  useEffect(() => {
    if (installer.installing && !logOpen) {
      setLogOpen(true);
    }
  }, [installer.installing, logOpen]);

  const grouped = useMemo(() => {
    const tools = env?.tools ?? [];
    return {
      runtime: tools.filter((t) => inferCategory(t) === "runtime"),
      cli: tools.filter((t) => inferCategory(t) === "cli"),
      skill: tools.filter((t) => inferCategory(t) === "skill"),
    };
  }, [env]);

  const readyToolsCount = useMemo(
    () => (env?.tools ?? []).filter((t) => t.installed).length,
    [env]
  );
  const totalTools = env?.tools ?? [];
  const missingEssentials = useMemo(() => getMissingEssentials(env), [env]);
  const progressPct =
    installer.totalCount > 0
      ? Math.round((installer.completedCount / installer.totalCount) * 100)
      : 0;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const toolStatusMeta = (tool: CliToolStatus) => {
    const isOptional = inferOptional(tool);
    const failedMsg = installer.failedTools[tool.name];
    const isActive = installer.installing && installer.currentTool === tool.name;
    const shellCmd = getShellCommand(tool, shellTab);
    const statusText = isActive
      ? "Installing…"
      : tool.installed
        ? "Ready"
        : failedMsg
          ? "Failed"
          : isOptional
            ? "Optional"
            : "Missing";
    const badgeTone = isActive
      ? "sev-neutral"
      : tool.installed
        ? "sev-ok"
        : failedMsg
          ? "sev-err"
          : isOptional
            ? "sev-neutral"
            : "sev-warn";
    const ledTone = isActive
      ? "is-active"
      : tool.installed
        ? "is-ok"
        : failedMsg
          ? "is-err"
          : isOptional
            ? "is-optional"
            : "is-warn";
    return { isOptional, failedMsg, isActive, shellCmd, statusText, badgeTone, ledTone };
  };

  const promptSigil = shellTab === "powershell" ? "PS>" : shellTab === "cmd" ? "C:\\>" : "$";
  const ledSlots = totalTools.length > 0 ? totalTools : [];

  const renderToolActions = (tool: CliToolStatus, failedMsg: string | undefined, shellCmd: string) => (
    <div className="toolchain-card-actions">
      {!tool.installed && (
        <>
          <Button
            className="btn btn-compact btn-secondary"
            onClick={() => void installer.installSingle(tool.name, false)}
            disabled={installer.installing || tool.can_auto_install === false}
            data-testid={`install-tool-btn-${tool.name}`}
            aria-label={`Install ${tool.name}`}
          >
            <Download size={12} aria-hidden="true" />
            <span>{failedMsg ? "Retry" : "Install"}</span>
          </Button>
          <Button
            className="btn btn-compact btn-ghost"
            onClick={() => void installer.installSingle(tool.name, true)}
            disabled={installer.installing}
            aria-label={`Install ${tool.name} in terminal`}
            title="Install in Terminal"
          >
            <Terminal size={12} aria-hidden="true" />
          </Button>
        </>
      )}
      <Button
        className="btn btn-compact btn-ghost"
        onClick={() => void copyText(tool.name, shellCmd)}
        aria-label={`Copy ${shellTab} install command for ${tool.name}`}
      >
        {copiedKey === tool.name ? (
          <Check size={12} aria-hidden="true" />
        ) : (
          <Copy size={12} aria-hidden="true" />
        )}
        <span>{tool.installed ? "Copy cmd" : "Copy install"}</span>
      </Button>
    </div>
  );

  return (
    <div className="setup-stack">
      <section className="preflight-hud-card" aria-label="Toolchain readiness summary">
        <div className="preflight-hud-top">
          <div className="preflight-hud-telemetry">
            <span className="kicker-pair agent-card-kicker">
              <span>PREFLIGHT</span>
              <span className="bay-tier-tag">READINESS BUS</span>
            </span>
            <div className="preflight-hud-metrics">
              <div className="led-readiness-strip" aria-hidden="true">
                {ledSlots.map((tool) => {
                  const { ledTone } = toolStatusMeta(tool);
                  return <span key={tool.name} className={`led-pip ${ledTone}`} title={tool.name} />;
                })}
                {Array.from({ length: Math.max(0, 9 - ledSlots.length) }).map((_, i) => (
                  <span key={`empty-${i}`} className="led-pip is-standby" />
                ))}
              </div>
              <span className="preflight-counter mono tabular-nums">
                {readyToolsCount} / {totalTools.length} READY
              </span>
              {env?.package_manager && (
                <span className="role-chip is-muted mono">{env.package_manager}</span>
              )}
            </div>
          </div>

          <div className="preflight-hud-actions">
            <Button
              className="btn btn-md btn-primary"
              onClick={() => void installer.installMissingEssentials()}
              disabled={installer.installing || missingEssentials.length === 0}
              data-testid="install-missing-btn"
            >
              <Download size={13} aria-hidden="true" />
              <span>
                {missingEssentials.length === 0
                  ? "All Essentials Ready"
                  : `Install Missing Essentials (${missingEssentials.length})`}
              </span>
            </Button>
            {installer.installing && (
              <Button
                className="btn btn-md btn-ghost"
                onClick={() => void installer.cancel()}
                data-testid="cancel-install-btn"
              >
                <Square size={12} aria-hidden="true" />
                <span>Cancel</span>
              </Button>
            )}
            <Button
              className="btn btn-secondary"
              onClick={() => void installer.redetect()}
              disabled={installer.detecting || installer.installing}
              data-testid="redetect-tools-btn"
            >
              <RefreshCw
                size={13}
                className={installer.detecting ? "is-spinning" : undefined}
                aria-hidden="true"
              />
              <span>Re-detect</span>
            </Button>
          </div>
        </div>

        {installer.installing && (
          <div className="install-progress-well" data-testid="install-progress">
            <Progress value={progressPct} max={100} className="ui-progress">
              <div className="ui-progress-header">
                <ProgressLabel className="ui-progress-label">
                  {Math.min(installer.completedCount + 1, installer.totalCount)}/
                  {installer.totalCount} — Installing {installer.currentTool ?? "…"}
                </ProgressLabel>
                <ProgressValue className="ui-progress-value tabular-nums" />
              </div>
              <ProgressTrack className="ui-progress-track">
                <ProgressIndicator className="ui-progress-indicator" />
              </ProgressTrack>
            </Progress>
          </div>
        )}
      </section>

      <div className="preflight-groups" data-testid="cli-preflight-grid">
        {grouped.runtime.length > 0 && (
          <section className="toolchain-group">
            <div className="toolchain-group-header">
              <h4 className="toolchain-group-title">Core Runtimes</h4>
              <span className="toolchain-group-sub">
                Host binaries for builds, containers, and local repositories
              </span>
            </div>
            <div className="runtime-module-grid">
              {grouped.runtime.map((tool) => {
                const { failedMsg, shellCmd, statusText, badgeTone, ledTone } = toolStatusMeta(tool);
                return (
                  <article
                    className={`runtime-module-card ${tool.installed ? "is-ready" : ""}`}
                    key={tool.name}
                    data-testid={`tool-row-${tool.name}`}
                  >
                    <div className="runtime-module-head">
                      <span className="runtime-module-id">
                        <span className={`blade-led ${ledTone}`} aria-hidden="true" />
                        <span className="toolchain-bin-badge mono">{tool.name}</span>
                      </span>
                      <span className={`state-badge ${badgeTone}`}>{statusText}</span>
                    </div>
                    <div className="runtime-module-body">
                      <span className="runtime-module-label">{inferLabel(tool)}</span>
                      {tool.version && (
                        <span className="toolchain-version tabular-nums">{tool.version}</span>
                      )}
                    </div>
                    <div
                      className="toolchain-path-well mono"
                      title={tool.path ?? shellCmd}
                    >
                      {tool.installed
                        ? tool.path || "Available on PATH"
                        : failedMsg || shellCmd}
                    </div>
                    {renderToolActions(tool, failedMsg, shellCmd)}
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {grouped.cli.length > 0 && (
          <section className="toolchain-group">
            <div className="toolchain-group-header">
              <h4 className="toolchain-group-title">AI Coding CLIs &amp; Gateways</h4>
              <span className="toolchain-group-sub">
                Specialist runners and optional multi-provider gateway binaries
              </span>
            </div>
            <div className="cli-cartridge-grid">
              {grouped.cli.map((tool) => {
                const { isOptional, failedMsg, shellCmd, statusText, badgeTone, ledTone } = toolStatusMeta(tool);
                return (
                  <article
                    className={`cli-cartridge-card ${tool.installed ? "is-ready" : ""}`}
                    key={tool.name}
                    data-testid={`tool-row-${tool.name}`}
                  >
                    <div className="cli-cartridge-head">
                      <div className="cli-cartridge-title">
                        <span className={`blade-led ${ledTone}`} aria-hidden="true" />
                        <span className="toolchain-tool-name">{tool.name}</span>
                        <span className="toolchain-tool-label">{inferLabel(tool)}</span>
                      </div>
                      <div className="cli-cartridge-badges">
                        <span className={`role-chip mono ${isOptional ? "is-muted" : ""}`}>
                          {isOptional ? "OPTIONAL" : "CORE"}
                        </span>
                        <span className={`state-badge ${badgeTone}`}>{statusText}</span>
                      </div>
                    </div>
                    <div
                      className="toolchain-path-well mono"
                      title={tool.path ?? shellCmd}
                    >
                      {tool.installed
                        ? tool.path || "Available on PATH"
                        : failedMsg || shellCmd}
                    </div>
                    <div className="cli-cartridge-foot">
                      <span className="toolchain-version tabular-nums">
                        {tool.version || (isOptional ? "Optional module" : "Required CLI")}
                      </span>
                      {renderToolActions(tool, failedMsg, shellCmd)}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {grouped.skill.length > 0 && (
          <section className="toolchain-group">
            <div className="toolchain-group-header">
              <h4 className="toolchain-group-title">Core Skills &amp; Anti-Slop UI System</h4>
              <span className="toolchain-group-sub">
                Bundled engineering guardrails, craft rules, and tool-choice packs
              </span>
            </div>
            {grouped.skill.map((tool) => {
              const { failedMsg, shellCmd, statusText, badgeTone, ledTone } = toolStatusMeta(tool);
              return (
                <article
                  className="vault-cartridge-card"
                  key={tool.name}
                  data-testid={`tool-row-${tool.name}`}
                >
                  <div className="vault-cartridge-main">
                    <div className="cli-cartridge-head">
                      <div className="cli-cartridge-title">
                        <span className={`blade-led ${ledTone}`} aria-hidden="true" />
                        <span className="toolchain-tool-name">{tool.name}</span>
                        <span className="toolchain-tool-label">{inferLabel(tool)}</span>
                        {env?.skills_count ? (
                          <span className="toolchain-version tabular-nums">
                            {env.skills_count} packs
                          </span>
                        ) : null}
                      </div>
                      <span className={`state-badge ${badgeTone}`}>{statusText}</span>
                    </div>
                    <div
                      className="vault-pack-chips"
                      role="group"
                      aria-label="Included skill packs"
                    >
                      <span className="sync-path-chip">ui-system</span>
                      <span className="sync-path-chip">ponytail</span>
                      <span className="sync-path-chip">tool-choice</span>
                    </div>
                    <div
                      className="toolchain-path-well mono"
                      title={tool.path ?? shellCmd}
                    >
                      {tool.installed
                        ? tool.path || "Seeded in agent skills directory"
                        : failedMsg || shellCmd}
                    </div>
                  </div>
                  {renderToolActions(tool, failedMsg, shellCmd)}
                </article>
              );
            })}
          </section>
        )}
      </div>

      <section className="terminal-foundry-card" aria-label="Zero-Git Shell Foundry">
        <div className="terminal-chrome-bar">
          <div className="terminal-chrome-title">
            <span className="terminal-prompt-glyph mono" aria-hidden="true">&gt;_</span>
            <span className="agent-card-kicker">ZERO-GIT SHELL FOUNDRY</span>
          </div>
          <SegmentedControl
            aria-label="Shell command syntax"
            value={shellTab}
            onValueChange={(v) => {
              if (v === "powershell" || v === "cmd" || v === "bash") {
                setShellTab(v);
              }
            }}
            className="ui-segmented ui-segmented-compact"
          >
            <SegmentedControlIndicator className="ui-segmented-indicator" />
            <SegmentedControlItem
              value="powershell"
              className="ui-segmented-item"
              data-testid="shell-tab-powershell"
            >
              PowerShell
            </SegmentedControlItem>
            <SegmentedControlItem
              value="cmd"
              className="ui-segmented-item"
              data-testid="shell-tab-cmd"
            >
              Windows CMD
            </SegmentedControlItem>
            <SegmentedControlItem
              value="bash"
              className="ui-segmented-item"
              data-testid="shell-tab-bash"
            >
              Linux Bash
            </SegmentedControlItem>
          </SegmentedControl>
        </div>

        <div className="shell-cmd-list" data-testid="shell-cmd-list">
          {(env?.tools ?? []).map((tool) => {
            const cmd = getShellCommand(tool, shellTab);
            const copyKey = `shell:${tool.name}`;
            return (
              <div className="shell-cmd-row" key={tool.name}>
                <span className="shell-cmd-tool mono">{tool.name}</span>
                <div className="shell-cmd-line">
                  <span className="shell-prompt-sigil mono" aria-hidden="true">
                    {promptSigil}
                  </span>
                  <code className="shell-cmd-code mono" title={cmd}>
                    {cmd}
                  </code>
                </div>
                <Button
                  className="btn btn-compact btn-ghost"
                  onClick={() => void copyText(copyKey, cmd)}
                  aria-label={`Copy ${tool.name} ${shellTab} command`}
                >
                  {copiedKey === copyKey ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                </Button>
              </div>
            );
          })}
        </div>

        <Collapsible
          open={logOpen}
          onOpenChange={setLogOpen}
          className="terminal-log-drawer"
        >
          <div className="collapsible-header-row terminal-log-bar">
            <CollapsibleTrigger className="ui-collapsible-trigger" data-testid="install-log-toggle">
              <ChevronDown size={13} className="collapsible-chevron" aria-hidden="true" />
              <span>Install Log</span>
              {installer.log && (
                <span className="role-chip is-muted tabular-nums">
                  {installer.log.split("\n").length} lines
                </span>
              )}
            </CollapsibleTrigger>
            {installer.log && (
              <Button
                className="btn btn-compact btn-ghost"
                onClick={() => void copyText("__log__", installer.log)}
                aria-label="Copy install log"
              >
                {copiedKey === "__log__" ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                <span>Copy log</span>
              </Button>
            )}
          </div>
          <CollapsiblePanel className="ui-collapsible-panel">
            <pre className="install-log-pre terminal-log-pre mono" data-testid="install-log-output">
              {installer.log || "No install activity yet. Click Install to run commands here."}
            </pre>
          </CollapsiblePanel>
        </Collapsible>
      </section>
    </div>
  );
}
