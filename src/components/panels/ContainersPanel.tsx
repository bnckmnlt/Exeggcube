import { useMemo, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { toast } from "@ui-sdk/react/toast";
import { Box, Check, ChevronDown, ExternalLink, LogIn } from "lucide-react";
import { fleetOpenTerminalAction, fleetProvisionContainers } from "../../bridge";
import type {
  ContainerRoleStatus,
  EnvironmentReport,
  FleetMode,
  FleetSnapshot,
} from "../../types";
import { CONTAINER_CLI_OPTIONS, DOCKER_ROLE_LIST } from "./setupCatalog";

interface ContainersPanelProps {
  env: EnvironmentReport | null;
  snapshot: FleetSnapshot | null;
  mode: FleetMode;
  reposRoot: string;
  selectedClis: string[];
  browserQa: boolean;
  onSelectedClisChange: (clis: string[]) => void;
  onBrowserQaChange: (enabled: boolean) => void;
  onEnvUpdated: (next: EnvironmentReport) => void;
  onSwitchMode?: (mode: FleetMode) => void;
  onGoToToolchain?: () => void;
  onAfterProvision?: () => Promise<void> | void;
}

export function ContainersPanel({
  env,
  snapshot,
  mode,
  reposRoot,
  selectedClis,
  browserQa,
  onSelectedClisChange,
  onBrowserQaChange,
  onEnvUpdated,
  onSwitchMode,
  onGoToToolchain,
  onAfterProvision,
}: ContainersPanelProps) {
  const [provisioning, setProvisioning] = useState(false);
  const [provisionLog, setProvisionLog] = useState("");
  const [composePath, setComposePath] = useState<string | null>(null);
  const [containerStatuses, setContainerStatuses] = useState<ContainerRoleStatus[]>([]);
  const [roleClis, setRoleClis] = useState<Record<string, string>>({});

  const dockerInstalled = useMemo(
    () => env?.tools.some((t) => t.name === "docker" && t.installed) ?? false,
    [env]
  );

  const provisionedCliOptions = useMemo(() => {
    const active = selectedClis.length > 0 ? selectedClis : ["agy"];
    return CONTAINER_CLI_OPTIONS.filter((opt) => active.includes(opt.value));
  }, [selectedClis]);

  const toggleCli = (cli: string, checked: boolean) => {
    if (checked) {
      if (!selectedClis.includes(cli)) {
        onSelectedClisChange([...selectedClis, cli]);
      }
      return;
    }
    const next = selectedClis.filter((c) => c !== cli);
    onSelectedClisChange(next.length > 0 ? next : [cli]);
  };

  const handleProvision = async (spawnNow: boolean, preferTerminal = false) => {
    setProvisioning(true);
    try {
      const res = await fleetProvisionContainers({
        clis: selectedClis.length > 0 ? selectedClis : ["agy"],
        agent_browser: browserQa,
        repos_root: reposRoot.trim() || env?.repos_root || "",
        spawn_now: spawnNow,
        ...(preferTerminal ? { prefer_terminal: true } : {}),
      });
      onEnvUpdated(res.env);
      setComposePath(res.compose_path);
      setContainerStatuses(res.containers);
      setProvisionLog(res.log);
      if (res.ok) {
        const msg = res.launched_in_terminal
          ? "Opened terminal to build fleet containers"
          : spawnNow
            ? "Built and spawned agent containers"
            : `Generated ${res.compose_path}`;
        toast.success(msg);
        await onAfterProvision?.();
      } else {
        toast.error("Container provisioning reported an issue — inspect log");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setProvisionLog(msg);
      toast.error(`Container provisioning failed: ${msg}`);
    } finally {
      setProvisioning(false);
    }
  };

  const handleRoleSignIn = (role: string) => {
    const fallbackCli = provisionedCliOptions[0]?.value ?? "agy";
    const chosenCli = roleClis[role] && selectedClis.includes(roleClis[role])
      ? roleClis[role]
      : fallbackCli;
    void fleetOpenTerminalAction(role, "login", chosenCli, true)
      .then((msg) => {
        toast.info(msg);
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : String(err));
      });
  };

  return (
    <div className="setup-stack">
      {!dockerInstalled && (
        <div className="context-banner tone-warn" data-testid="docker-missing-banner">
          <div className="context-banner-copy">
            <strong>Docker is not installed yet.</strong>{" "}
            Install Docker Engine or Docker Desktop from Toolchain to spawn isolated worker containers.
          </div>
          {onGoToToolchain && (
            <Button className="btn btn-compact btn-secondary" onClick={onGoToToolchain}>
              Open Toolchain
            </Button>
          )}
        </div>
      )}

      {dockerInstalled && env?.docker_daemon_running === false && (
        <div className="context-banner tone-warn">
          <div className="context-banner-copy">
            <strong>Docker daemon is not running.</strong>{" "}
            Start Docker Desktop or the Docker service, then build or spawn containers below.
          </div>
        </div>
      )}

      {mode === "main" && (
        <div className="context-banner tone-neutral" data-testid="main-mode-docker-notice">
          <div className="context-banner-copy">
            <strong>MAIN-ROLES</strong> runs every specialist on your host account — containers are optional, or switch to{" "}
            <span className="mono">DELEGATE</span> / <span className="mono">PRO-ONLY</span> to isolate usage across accounts.
          </div>
          {onSwitchMode && (
            <Button
              className="btn btn-compact btn-secondary"
              onClick={() => onSwitchMode("delegate")}
            >
              Switch to DELEGATE
            </Button>
          )}
        </div>
      )}

      <section className="container-foundry-deck">
        <div className="toolchain-group-header">
          <span className="kicker-pair agent-card-kicker">
            <span>FOUNDRY</span>
            <span className="bay-tier-tag">IMAGE PAYLOAD CARTRIDGES</span>
          </span>
          <h4 className="toolchain-group-title">Container Image CLIs</h4>
          <span className="toolchain-group-sub">
            Select which AI CLIs are baked into each isolated worker container
          </span>
        </div>

        <div className="container-cli-grid">
          {CONTAINER_CLI_OPTIONS.map((opt) => {
            const checked = selectedClis.includes(opt.value);
            return (
              <label
                key={opt.value}
                className={`container-cli-option${checked ? " is-checked" : ""}`}
                data-testid={`container-cli-option-${opt.value}`}
              >
                <div className="container-cli-top">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(c) => toggleCli(opt.value, c === true)}
                    disabled={provisioning}
                    className="ui-checkbox"
                  >
                    <CheckboxIndicator className="ui-checkbox-indicator">
                      <Check size={11} aria-hidden="true" />
                    </CheckboxIndicator>
                  </Checkbox>
                  <span className="container-cli-name mono">{opt.label}</span>
                </div>
                <span className="container-cli-detail">{opt.detail}</span>
              </label>
            );
          })}
        </div>

        <div className="container-addon-bar">
          <div className="setting-row-copy">
            <span className="setting-row-title">agent-browser (Chromium QA)</span>
            <span className="setting-row-desc">
              Pre-install headless Chromium tooling so Tala can run live browser checks in container
            </span>
          </div>
          <Switch
            checked={browserQa}
            onCheckedChange={(c) => onBrowserQaChange(c === true)}
            aria-label="agent-browser (Chromium QA)"
            className="ui-switch"
          >
            <SwitchThumb className="ui-switch-thumb" />
          </Switch>
        </div>

        {(composePath || env?.managed_fleet_dir) && (
          <div className="compose-workspace-bar">
            <span className="agent-card-kicker">COMPOSE WORKSPACE</span>
            <code className="fleet-path-meta mono">
              {composePath ?? env?.managed_fleet_dir}
            </code>
          </div>
        )}

        <div className="containers-action-bar">
          <Button
            className="btn btn-md btn-primary"
            onClick={() => void handleProvision(true, false)}
            disabled={provisioning || !dockerInstalled}
            data-testid="build-spawn-containers-btn"
          >
            <Box size={13} aria-hidden="true" />
            <span>
              {provisioning ? "Provisioning…" : "Build & Spawn Agent Containers"}
            </span>
          </Button>
          <Button
            className="btn btn-md btn-secondary"
            onClick={() => void handleProvision(true, true)}
            disabled={provisioning || !dockerInstalled}
            data-testid="build-terminal-containers-btn"
          >
            <ExternalLink size={13} aria-hidden="true" />
            <span>Build in Terminal</span>
          </Button>
          <Button
            className="btn btn-md btn-secondary"
            onClick={() => void handleProvision(false, false)}
            disabled={provisioning}
            data-testid="generate-compose-btn"
          >
            <span>Generate Compose Files Only</span>
          </Button>
        </div>

        {provisionLog && (
          <pre className="install-log-pre mono" data-testid="provision-log-output">
            {provisionLog}
          </pre>
        )}
      </section>

      <section className="containers-signin-section">
        <div className="toolchain-group-header">
          <span className="kicker-pair agent-card-kicker">
            <span>CHASSIS</span>
            <span className="bay-tier-tag">6-BAY SERVER BLADE RACK</span>
          </span>
          <h4 className="toolchain-group-title">6-Role Multi-Account Sign-In</h4>
          <span className="toolchain-group-sub">
            Sign each isolated blade into its own account to spread 5H and weekly quotas
          </span>
        </div>

        <div className="blade-rack-list" data-testid="container-signin-table">
          {DOCKER_ROLE_LIST.map((member, idx) => {
            const snapEntry = snapshot?.entries.find((e) => e.role === member.role);
            const provEntry = containerStatuses.find((c) => c.role === member.role);
            const isRunning = provEntry?.running ?? snapEntry?.running ?? false;
            const accountLabel = snapEntry?.email || "Not signed in";
            const isReadWrite =
              member.role === "frontend" ||
              member.role === "backend" ||
              member.role === "tester";
            const fallbackCli = provisionedCliOptions[0]?.value ?? "agy";
            const selectedCli =
              roleClis[member.role] && selectedClis.includes(roleClis[member.role])
                ? roleClis[member.role]
                : fallbackCli;

            return (
              <div
                className={`blade-row${isRunning ? " is-online" : ""}`}
                key={member.role}
                data-testid={`signin-row-${member.role}`}
              >
                <div className="blade-identity">
                  <span className="blade-bay-tag mono tabular-nums">
                    BAY {String(idx + 1).padStart(2, "0")}
                  </span>
                  <div className="blade-member-copy">
                    <div className="blade-member-top">
                      <strong className="blade-member-name">{member.name}</strong>
                      <span
                        className={`blade-mount-chip mono ${isReadWrite ? "is-rw" : "is-ro"}`}
                      >
                        {isReadWrite ? ":RW" : ":RO"}
                      </span>
                    </div>
                    <span className="signin-role mono">{member.role}</span>
                  </div>
                </div>

                <span className={`blade-host-pill mono${isRunning ? " is-online" : ""}`}>
                  <span
                    className={`blade-led ${isRunning ? "is-ok" : "is-standby"}`}
                    aria-hidden="true"
                  />
                  <span>{member.container}</span>
                  <span className="blade-state-word">{isRunning ? "ONLINE" : "OFFLINE"}</span>
                </span>

                <span className="blade-account-well mono" title={accountLabel}>
                  {accountLabel}
                </span>

                <Select
                  items={provisionedCliOptions}
                  value={selectedCli}
                  onValueChange={(v) => {
                    if (v) setRoleClis((prev) => ({ ...prev, [member.role]: v }));
                  }}
                >
                  <SelectTrigger
                    className="form-select signin-cli-select"
                    aria-label={`CLI for ${member.name} sign-in`}
                  >
                    <SelectValue className="form-select-value mono" />
                    <ChevronDown size={11} className="select-chevron" aria-hidden="true" />
                  </SelectTrigger>
                  <SelectContent className="ui-popup select-popup" sideOffset={4}>
                    {provisionedCliOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="select-item">
                        <SelectItemIndicator keepMounted className="select-item-indicator">
                          <Check size={12} aria-hidden="true" />
                        </SelectItemIndicator>
                        <span className="select-item-label mono">{opt.label}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button
                  className="btn btn-compact btn-secondary signin-action-btn"
                  onClick={() => handleRoleSignIn(member.role)}
                  data-testid={`signin-btn-${member.role}`}
                  aria-label={`Sign in account for ${member.name}`}
                >
                  <LogIn size={12} aria-hidden="true" />
                  <span>Sign In Account</span>
                </Button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
