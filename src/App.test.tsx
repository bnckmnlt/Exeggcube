import "@testing-library/jest-dom/vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { fleetLifecycle, fleetSetMode, fleetSetPreset, resetPreviewState } from "./bridge";
import { secondQuotaLabel } from "./components/InspectorPane";
import type {
  AgentProfile,
  DispatchRequest,
  EnvironmentReport,
  FleetEntry,
  FleetSnapshot,
  InstallToolRequest,
  OnboardingSetupRequest,
  ProvisionContainersRequest,
} from "./types";

let approveAgentConfirm = false;
const testAgent = createAgent({
  allow: (step) => !step.confirm || approveAgentConfirm,
});

function makeMockEntry(overrides: Partial<FleetEntry> & Pick<FleetEntry, "role" | "name">): FleetEntry {
  return {
    agent: overrides.role,
    label: overrides.is_host ? "main (host)" : `${overrides.name} / ${overrides.role}`,
    state_label: "ready",
    state_severity: "ok",
    guidance: "",
    guidance_severity: "ok",
    is_host: false,
    container: overrides.is_host ? "host" : `agy-${overrides.role}`,
    mount_mode: overrides.is_host ? "host" : "rw",
    running: true,
    keyring_ok: true,
    authed: true,
    email: `${overrides.role}@example.com`,
    model: "gemini-helium-high",
    model_short: "helium-high",
    runner: overrides.is_host ? "host" : "docker",
    quotas: {
      gemini_5h: { pct: 95, reset: "Today 16:00", reset_formatted: "Today 16:00 | 3h" },
      gemini_weekly: { pct: 90, reset: "Mon 09:00", reset_formatted: "Mon 09:00 | 2d" },
      other_5h: { pct: 85, reset: "Today 15:45", reset_formatted: "Today 15:45 | 2h" },
      other_weekly: { pct: 80, reset: "Tue 09:00", reset_formatted: "Tue 09:00 | 3d" },
    },
    duplicate_with: [],
    error: null,
    ...overrides,
  };
}

function makeMockMagpieSnapshot(): FleetSnapshot {
  return {
    preset: "pro",
    mode: "magpie",
    explorer_tier: "pro",
    explorer_model: "magpie/aws-quick/fast",
    explorer_short: "oc:aq-fast",
    fetched_at: "2026-12-19T01:30:00Z",
    magpie: {
      running: true,
      url: "http://127.0.0.1:8317",
      providers: { "aws-quick": {}, openai: {}, xai: {} },
    },
    summary: { workers_total: 6, workers_running: 6, workers_authed: 6 },
    duplicates: [],
    alerts: [],
    entries: [
      makeMockEntry({ role: "main", name: "main", is_host: true }),
      makeMockEntry({
        role: "designer",
        name: "Isagani",
        model: "claude:aws-quick/balanced[1m]",
        model_short: "cc:aq-bal",
        docker_model: "gemini-helium-high",
        runner: "claude",
        magpie_provider: "aws-quick",
      }),
      makeMockEntry({
        role: "frontend",
        name: "Angkatan",
        model: "gemini-4-neon-medium",
        model_short: "neon-med",
        runner: "docker",
      }),
      makeMockEntry({
        role: "backend",
        name: "Ricardo",
        model: "codex:gpt-6-luna-high",
        model_short: "cx:luna-hi",
        docker_model: "gemini-helium-high",
        runner: "codex",
        magpie_provider: "openai",
      }),
      makeMockEntry({
        role: "tester",
        name: "Danilo",
        model: "codex:gpt-6-luna-high",
        model_short: "cx:luna-hi",
        runner: "codex",
        magpie_provider: "codex",
      }),
      makeMockEntry({
        role: "qa",
        name: "Tala",
        model: "gemini-helium-low",
        model_short: "helium-low",
        runner: "docker",
      }),
      makeMockEntry({
        role: "reviewer",
        name: "Magat",
        model: "grok:grok-4.7-med",
        model_short: "gk:grok-4.7",
        docker_model: "gemini-helium-high",
        runner: "grok",
        magpie_provider: "xai",
      }),
    ],
  };
}

describe("agy-fleet-desktop UI", () => {
  beforeEach(() => {
    approveAgentConfirm = false;
    resetPreviewState();
    window.localStorage.clear();
    document.documentElement.dataset.colorMode = "dark";
  });

  afterEach(() => {
    clearMocks();
    const w = window as unknown as Record<string, unknown>;
    delete w.__TAURI_INTERNALS__;
    delete w.__TAURI_EVENT_PLUGIN_INTERNALS__;
    cleanup();
  });

  it("renders titleless TopBar, 6/6 Ready health pill, and cycles mode/preset/theme", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();
    const header = screen.getByRole("banner");
    expect(header.textContent).not.toMatch(/agy-fleet/i);
    expect(screen.getByTestId("telemetry-chip")).toHaveTextContent("bagtas: helium-low");
    expect(screen.getByTestId("roster-row-designer")).toHaveTextContent("helium-high");
    expect(screen.getByTestId("roster-row-frontend")).toHaveTextContent("neon-med");

    // Cycle mode via `m` -> MAGPIE (PRO)
    await user.keyboard("m");
    await waitFor(() => {
      expect(screen.getByTestId("mode-switcher")).toHaveTextContent("MAGPIE");
    });
    expect(screen.getByTestId("telemetry-chip")).toHaveTextContent("bagtas: oc:aq-fast");
    expect(screen.getByTestId("magpie-status")).toHaveTextContent("magpie: online");
    expect(screen.getByTestId("second-quota-label")).toHaveTextContent("AWS-Q");
    expect(screen.getByTestId("inspector-docker-fallback")).toHaveTextContent("docker: gemini-helium-high");
    expect(screen.getByTestId("roster-row-frontend")).toHaveTextContent("neon-med");

    // Toggle preset via `p` -> MAGPIE (ULTRA)
    expect(screen.getByTestId("preset-toggle")).toHaveRole("switch");
    expect(screen.getByTestId("preset-toggle")).toHaveAttribute("aria-checked", "false");
    await user.keyboard("p");
    await waitFor(() => {
      expect(screen.getByTestId("preset-toggle")).toHaveTextContent("ULTRA");
      expect(screen.getByTestId("preset-toggle")).toHaveAttribute("aria-checked", "true");
    });
    await waitFor(() => {
      expect(screen.getByTestId("inspector-docker-fallback")).toHaveTextContent("docker: gemini-helium-xhigh");
    });
    expect(screen.getByTestId("telemetry-chip")).toHaveTextContent("bagtas: oc:aq-fast");
    expect(screen.getByTestId("roster-row-frontend")).toHaveTextContent("neon-high");

    // Cycle mode via `m` -> PRO-ONLY (ULTRA)
    await user.keyboard("m");
    await waitFor(() => {
      expect(screen.getByTestId("mode-switcher")).toHaveTextContent("PRO-ONLY");
    });
    await waitFor(() => {
      expect(screen.getByTestId("telemetry-chip")).toHaveTextContent("bagtas: helium-med");
    });
    expect(screen.getByTestId("roster-row-designer")).toHaveTextContent("helium-xhigh");
    expect(screen.getByTestId("roster-row-backend")).toHaveTextContent("helium-high");
    expect(screen.getByTestId("roster-row-frontend")).toHaveTextContent("neon-high");
    expect(screen.getByTestId("roster-row-reviewer")).toHaveTextContent("helium-xhigh");

    // Toggle Primer Dark <-> Light
    await user.click(screen.getByTestId("theme-toggle"));
    expect(document.documentElement.dataset.colorMode).toBe("light");
    expect(window.localStorage.getItem("agy-fleet-theme")).toBe("light");
  });

  it("navigates members with keyboard shortcuts and skips shortcuts inside textarea", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    // Select main (1) -> host disables Login/Shell
    await user.keyboard("1");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("main");
    expect(screen.getByRole("button", { name: /Login in Terminal/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Shell in Terminal/i })).toBeDisabled();

    // Select Ricardo (4) via number shortcut, then move down via `j` to Danilo (5)
    await user.keyboard("4");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Ricardo");
    await user.keyboard("j");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Danilo");

    // Typing `m` inside brief textarea must NOT cycle mode
    const briefInput = screen.getByLabelText("Brief");
    await user.click(briefInput);
    await user.keyboard("m");
    expect(screen.getByTestId("mode-switcher")).toHaveTextContent("DELEGATE");
    expect(briefInput).toHaveValue("m");
  });

  it("dispatches a task and renders the output well", async () => {
    render(<App />);
    await screen.findByText("6/6 Ready");

    const briefInput = screen.getByLabelText("Brief");
    fireEvent.input(briefInput, { target: { value: "Verify Primer dark tokens" } });
    fireEvent.click(screen.getByTestId("dispatch-submit"));

    const output = await screen.findByTestId("dispatch-output");
    expect(output).toHaveTextContent("ok");
    expect(output).toHaveTextContent("Verify Primer dark tokens");
  });

  it("renders empty callout and alert remediation strip when 0/6 workers are running", async () => {
    await fleetLifecycle("down");
    render(<App />);

    expect(await screen.findByTestId("empty-fleet-callout")).toHaveTextContent(
      "0/6 worker containers running"
    );
    expect(screen.getByTestId("roster-row-main")).toBeInTheDocument();
    expect(screen.getByTestId("alert-strip")).toHaveTextContent("STOPPED");

    // Recover via primary Start Fleet CTA
    fireEvent.click(screen.getByRole("button", { name: /Start Fleet \(agy-fleet up\)/i }));
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();
    expect(screen.queryByTestId("alert-strip")).not.toBeInTheDocument();
  });

  it("enforces titleless TopBar invariant with drag region, status pills, and window controls", async () => {
    render(<App />);
    await screen.findByText("6/6 Ready");

    const header = screen.getByRole("banner");
    expect(header.textContent).not.toMatch(/agy[-\s]?fleet/i);
    expect(header.querySelector("[data-tauri-drag-region]")).toBeInTheDocument();
    expect(screen.getByTestId("health-pill")).toHaveTextContent("6/6 Ready");
    expect(screen.getByTestId("mode-switcher")).toHaveTextContent("DELEGATE");
    expect(screen.getByTestId("preset-toggle")).toHaveTextContent("PRO");
    expect(screen.getByRole("button", { name: "Minimize window" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Maximize window" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close window" })).toBeInTheDocument();
  });

  it("toggles Primer Dark/Light theme and restores persisted theme from localStorage", async () => {
    window.localStorage.setItem("agy-fleet-theme", "light");
    render(<App />);
    await screen.findByText("6/6 Ready");

    expect(document.documentElement.getAttribute("data-color-mode")).toBe("light");

    const themeBtn = screen.getByTestId("theme-toggle");
    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute("data-color-mode")).toBe("dark");
    expect(window.localStorage.getItem("agy-fleet-theme")).toBe("dark");

    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute("data-color-mode")).toBe("light");
    expect(window.localStorage.getItem("agy-fleet-theme")).toBe("light");
  });

  it("supports j/k and digit shortcuts while suppressing shortcuts in editable inputs", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    // Digit shortcuts `2` and `3`, plus `j` / `k` clamping
    await user.keyboard("2");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Isagani");
    expect(screen.getByTestId("roster-row-designer")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("3");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Angkatan");
    expect(screen.getByTestId("roster-row-frontend")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("k");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Isagani");

    await user.keyboard("1");
    await user.keyboard("k");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("main");

    await user.keyboard("7");
    await user.keyboard("j");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Magat");

    // Typing j, k, m, p, 2 inside Brief textarea must not change selection, mode, or preset
    const briefInput = screen.getByLabelText("Brief");
    await user.click(briefInput);
    await user.keyboard("jkmp2");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Magat");
    expect(screen.getByTestId("mode-switcher")).toHaveTextContent("DELEGATE");
    expect(screen.getByTestId("preset-toggle")).toHaveTextContent("PRO");
    expect(briefInput).toHaveValue("jkmp2");

    // Typing j, m, p inside Custom Path input must also be suppressed
    await user.click(screen.getByRole("combobox", { name: "Working Directory" }));
    await user.click(await screen.findByRole("option", { name: "Custom path…" }));
    const cwdInput = screen.getByLabelText("Custom Path");
    await user.click(cwdInput);
    await user.keyboard("jmp");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Magat");
    expect(screen.getByTestId("mode-switcher")).toHaveTextContent("DELEGATE");
    expect(screen.getByTestId("preset-toggle")).toHaveTextContent("PRO");
  });

  it("maps Magpie provider names to dynamic quota labels and dispatches via Tauri IPC", async () => {
    expect(secondQuotaLabel("aws-quick")).toBe("AWS-Q");
    expect(secondQuotaLabel("aws-q")).toBe("AWS-Q");
    expect(secondQuotaLabel("openai")).toBe("Codex");
    expect(secondQuotaLabel("codex")).toBe("Codex");
    expect(secondQuotaLabel("xai")).toBe("Grok");
    expect(secondQuotaLabel("grok")).toBe("Grok");
    expect(secondQuotaLabel(undefined)).toBe("Claude / GPT");

    const user = userEvent.setup();
    const dispatchCalls: DispatchRequest[] = [];
    const mockSnapshot = makeMockMagpieSnapshot();

    mockIPC((cmd, args) => {
      if (cmd === "fleet_status") return mockSnapshot;
      if (cmd === "list_repo_dirs") return ["/home/operator/repos/agy-fleet-desktop"];
      if (cmd === "plugin:window|is_maximized") return false;
      if (cmd === "fleet_dispatch_task") {
        const req = (args as { req: DispatchRequest }).req;
        dispatchCalls.push(req);
        if (req.brief === "FAIL_ME") {
          return { status: "error", worker: req.worker, error: "Container stopped" };
        }
        if (req.brief === "HANG_ME") {
          return new Promise((resolve) => {
            setTimeout(
              () => resolve({ status: "CANCELLED", worker: req.worker, error: "Dispatch cancelled by user." }),
              250,
            );
          });
        }
        return {
          status: "SUCCESS",
          worker: req.worker,
          mode: "magpie",
          runner: "claude",
          model: "claude:aws-quick/balanced",
          conversation_id: "abcdef12-3456-7890-abcd-ef1234567890",
          duration_seconds: 1.25,
          response: "IPC dispatch succeeded",
        };
      }
      if (cmd === "fleet_cancel_dispatch") {
        return { ok: true, message: "Cancelled active dispatch." };
      }
      return null;
    });

    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();

    // Isagani (aws-quick -> AWS-Q)
    await user.keyboard("2");
    expect(screen.getByTestId("second-quota-label")).toHaveTextContent("AWS-Q");
    expect(
      screen.getByTestId("roster-row-designer").querySelector(".email-cell")?.textContent
    ).toContain("aws-quick");
    expect(
      screen.getByTestId("roster-row-tester").querySelector(".email-cell")?.textContent
    ).toContain("codex");

    // Ricardo (openai -> Codex)
    await user.keyboard("4");
    expect(screen.getByTestId("second-quota-label")).toHaveTextContent("Codex");

    // Magat (xai -> Grok)
    await user.keyboard("7");
    expect(screen.getByTestId("second-quota-label")).toHaveTextContent("Grok");

    // Angkatan (Docker / no magpie_provider -> Claude / GPT)
    await user.keyboard("3");
    expect(screen.getByTestId("second-quota-label")).toHaveTextContent("Claude / GPT");

    // Dispatch on Isagani (aws-quick)
    await user.keyboard("2");
    const briefInput = screen.getByLabelText("Brief");
    fireEvent.input(briefInput, { target: { value: "Audit topbar spacing" } });
    fireEvent.click(screen.getByTestId("dispatch-submit"));

    const output = await screen.findByTestId("dispatch-output");
    expect(output).toHaveTextContent("SUCCESS");
    expect(output).toHaveTextContent("1.25s");
    expect(output).toHaveTextContent("conv:abcdef12");
    expect(output).toHaveTextContent("IPC dispatch succeeded");
    expect(dispatchCalls).toEqual([
      {
        worker: "designer",
        cwd: "/home/operator/repos/agy-fleet-desktop",
        brief: "Audit topbar spacing",
        force_docker: false,
        force: true,
      },
    ]);

    // In-flight dispatch renders Cancel button and triggers fleet_cancel_dispatch
    fireEvent.input(briefInput, { target: { value: "HANG_ME" } });
    fireEvent.click(screen.getByTestId("dispatch-submit"));
    const cancelBtn = await screen.findByTestId("dispatch-cancel");
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(screen.queryByTestId("dispatch-cancel")).not.toBeInTheDocument();
    });

    // Dispatch error surfaces error text and Retry button
    fireEvent.input(briefInput, { target: { value: "FAIL_ME" } });
    fireEvent.click(screen.getByTestId("dispatch-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("dispatch-output")).toHaveTextContent("Container stopped");
    });
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("exposes labeled ui-sdk agent snapshot, acts on roster/Brief, and enforces data-agent-confirm", async () => {
    render(<App />);
    await screen.findByText("6/6 Ready");

    const components = testAgent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== "more" && entry.component !== "closed");

    expect(components.length).toBeGreaterThan(0);
    for (const entry of components) {
      expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
    }

    const labels = components.map((entry) => entry.label);
    for (const expectedLabel of [
      "Fleet members",
      "Working Directory",
      "Brief",
      "Open command palette",
      "Close window",
    ]) {
      expect(labels, `${expectedLabel} is missing from the snapshot`).toContain(expectedLabel);
    }

    const actResult = await testAgent.act({
      steps: [
        { ref: "Fleet members", action: "setValue", args: ["backend"] },
        { ref: "Brief", action: "setValue", args: ["Agent brief check"] },
      ],
    });
    expect(actResult.ok, actResult.error?.message).toBe(true);
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Ricardo");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Brief").value).toBe("Agent brief check");

    const confirmStep = {
      steps: [{ ref: "Close window", action: "press" }],
    };
    approveAgentConfirm = false;
    const refused = await testAgent.act(confirmStep);
    expect(refused.ok).toBe(false);

    approveAgentConfirm = true;
    const approved = await testAgent.act(confirmStep);
    expect(approved.ok, approved.error?.message).toBe(true);
  });

  it("opens Command Palette via Ctrl+K, runs filtered command, and switches mode via Mode menu", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    await user.keyboard("{Control>}k{/Control}");
    const searchInput = await screen.findByPlaceholderText(/Jump to member/i);
    expect(searchInput).toHaveAccessibleName("Search fleet commands");
    expect(screen.getByTestId("command-palette")).toBeInTheDocument();

    await user.type(searchInput, "Magat");
    const magatOption = await screen.findByText("Magat / reviewer");
    await user.click(magatOption);

    await waitFor(() => {
      expect(screen.getByTestId("inspector-title")).toHaveTextContent("Magat");
      expect(screen.queryByPlaceholderText(/Jump to member/i)).not.toBeInTheDocument();
    });

    // Open Mode menu (@ui-sdk/react/menu) and pick MAGPIE radio item
    await user.click(screen.getByTestId("mode-switcher"));
    const magpieItem = await screen.findByRole("menuitemradio", { name: /MAGPIE/i });
    await user.click(magpieItem);

    await waitFor(() => {
      expect(screen.getByTestId("mode-switcher")).toHaveTextContent("MAGPIE");
    });
  });

  it("renders 3D window bevel, copies CLI command, and continues multi-turn conversation", async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const dispatchCalls: DispatchRequest[] = [];
    const mockSnapshot = makeMockMagpieSnapshot();

    mockIPC((cmd, args) => {
      if (cmd === "fleet_status") return mockSnapshot;
      if (cmd === "list_repo_dirs") return ["/home/operator/repos/agy-fleet-desktop"];
      if (cmd === "plugin:window|is_maximized") return false;
      if (cmd === "fleet_dispatch_task") {
        const req = (args as { req: DispatchRequest }).req;
        dispatchCalls.push(req);
        return {
          status: "SUCCESS",
          worker: req.worker,
          mode: "magpie",
          runner: "claude",
          model: "claude:aws-quick/balanced",
          conversation_id: "abcdef12-3456-7890-abcd-ef1234567890",
          duration_seconds: 0.95,
          response: `Turn ${dispatchCalls.length} done`,
        };
      }
      return null;
    });

    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();

    const appShell = document.querySelector(".app-shell");
    expect(appShell).toHaveAttribute("data-maximized", "false");
    const bevel = screen.getByTestId("window-bevel");
    expect(appShell).toContainElement(bevel);

    const briefInput = screen.getByLabelText("Brief");
    fireEvent.input(briefInput, { target: { value: "Inspect bevel" } });
    await user.click(screen.getByTestId("copy-cli-btn"));

    expect(writeTextSpy).toHaveBeenCalledWith(
      'agy-fleet run designer --cwd "/home/operator/repos/agy-fleet-desktop" "Inspect bevel"'
    );

    await user.click(screen.getByTestId("dispatch-submit"));
    const continueBtn = await screen.findByTestId("continue-conv-btn");
    await user.click(continueBtn);

    expect(screen.getByTestId("active-session-pill")).toHaveTextContent("Session: conv:abcdef12");

    fireEvent.input(briefInput, { target: { value: "Follow up turn 2" } });
    await user.click(screen.getByTestId("dispatch-submit"));

    await waitFor(() => {
      expect(dispatchCalls).toHaveLength(2);
    });
    expect(dispatchCalls[1]).toMatchObject({
      worker: "designer",
      brief: "Follow up turn 2",
      conversation: "abcdef12-3456-7890-abcd-ef1234567890",
    });

    writeTextSpy.mockRestore();
  });

  it("renders 4-column stacked Roster with full emails and Geist Mono heading classes", async () => {
    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();

    const header = document.querySelector(".roster-header");
    expect(header).toBeInTheDocument();
    const headerColumns = Array.from(header!.querySelectorAll("span")).map((el) => el.textContent);
    expect(headerColumns).toEqual([
      "Member",
      "Runtime",
      "Gemini (5H / W)",
      "Provider (5H / W)",
    ]);

    const expectedRows: Array<{ role: string; name: string; roleText: string; email: string }> = [
      { role: "main", name: "main", roleText: "host", email: "operator.host@example.com" },
      { role: "designer", name: "Isagani", roleText: "designer", email: "isagani.designer@example.com" },
      { role: "frontend", name: "Angkatan", roleText: "frontend", email: "angkatan.frontend@example.com" },
      { role: "backend", name: "Ricardo", roleText: "backend", email: "ricardo.backend@example.com" },
      { role: "tester", name: "Danilo", roleText: "tester", email: "danilo.tester@example.com" },
      { role: "qa", name: "Tala", roleText: "qa", email: "tala.qa@example.com" },
      { role: "reviewer", name: "Magat", roleText: "reviewer", email: "magat.reviewer@example.com" },
    ];

    for (const expected of expectedRows) {
      const row = screen.getByTestId(`roster-row-${expected.role}`);
      expect(row).toHaveTextContent(expected.name);
      expect(row).toHaveTextContent(expected.roleText);
      expect(row).toHaveTextContent(expected.email);
      expect(row.querySelector(".email-cell")?.textContent).toBe(expected.email);
    }

    const inspectorTitle = screen.getByTestId("inspector-title");
    expect(inspectorTitle).toHaveClass("inspector-title");
    expect(inspectorTitle.tagName).toBe("H2");

    const sectionHeadings = Array.from(document.querySelectorAll("h3.section-heading")).map(
      (el) => el.textContent
    );
    expect(sectionHeadings).toEqual(["Runtime", "Quotas & Resets", "Actions", "Dispatch Task"]);

    const quotaTitles = Array.from(document.querySelectorAll(".quota-group-title")).map(
      (el) => el.textContent
    );
    expect(quotaTitles).toEqual(["Gemini", "Claude / GPT"]);

    // Verify `?` opens keyboard shortcuts reference and `Escape` closes it
    const user = userEvent.setup();
    await user.keyboard("{Shift>}/{/Shift}");
    expect(await screen.findByTestId("shortcuts-reference")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("shortcuts-reference")).not.toBeInTheDocument();
    });
  });

  it("keeps .command-empty gated off when matches exist and reopens Command Palette without inert lock", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    await user.keyboard("{Control>}k{/Control}");
    const searchInput = await screen.findByPlaceholderText(/Jump to member/i);
    const emptyEl = document.querySelector(".command-empty");
    expect(emptyEl).toBeInTheDocument();
    expect(emptyEl).not.toHaveAttribute("data-empty");
    expect(document.querySelector(".app-shell")).not.toHaveAttribute("inert");

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Jump to member/i)).not.toBeInTheDocument();
    });

    // Reopen cleanly and verify search input works immediately
    await user.click(screen.getByTestId("command-palette-trigger"));
    const reopenedInput = await screen.findByPlaceholderText(/Jump to member/i);
    await user.type(reopenedInput, "nonexistent-command-xyz");
    await waitFor(() => {
      expect(document.querySelector(".command-empty")).toHaveAttribute("data-empty");
    });

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(reopenedInput).toHaveValue("");
      expect(document.querySelector(".command-empty")).not.toHaveAttribute("data-empty");
    });

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Jump to member/i)).not.toBeInTheDocument();
    });
    expect(searchInput).not.toBe(reopenedInput);
  });

  it("opens Settings Workspace, inspects Toolchain, edits Agent Studio role, resets, and creates a custom role", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    await user.click(screen.getByTestId("setup-wizard-trigger"));
    expect(await screen.findByTestId("settings-workspace")).toBeInTheDocument();
    expect(screen.getByTestId("env-platform-pill")).toHaveTextContent("linux");

    // Check Toolchain & Skills tab
    await user.click(screen.getByTestId("settings-tab-toolchain"));
    expect(await screen.findByTestId("cli-preflight-grid")).toHaveTextContent("agy");
    expect(screen.getByTestId("cli-preflight-grid")).toHaveTextContent("skills");

    // Switch to Agent Studio tab
    await user.click(screen.getByTestId("setup-tab-agents"));
    const instructionsInput = await screen.findByTestId("agent-instructions-input");
    expect(instructionsInput).toHaveValue(
      "Design crisp, high-signal developer interfaces. Reuse incumbent project tokens, keep spacing on the 4/8pt grid, verify contrast and 4 states (loading, empty, error, success), and write concise visual specs."
    );

    // Model Tier select defaults Isagani to Gemini Helium (XHigh) and exposes Helium / Neon / Carbon options with zero hydrogen/flash strings
    const modelTrigger = screen.getByRole("combobox", { name: "Model Tier" });
    expect(modelTrigger).toHaveTextContent(/Gemini Helium \(XHigh\)/i);
    await user.click(modelTrigger);
    const modelOptions = await screen.findAllByRole("option");
    const optionTexts = modelOptions.map((o) => o.textContent ?? "");
    expect(optionTexts.join(" ")).toMatch(/Gemini Helium/i);
    expect(optionTexts.join(" ")).toMatch(/Gemini Neon/i);
    expect(optionTexts.join(" ")).toMatch(/Gemini Carbon/i);
    expect(optionTexts.join(" ")).not.toMatch(/hydrogen|\bflash\b/i);
    await user.keyboard("{Escape}");

    // Edit Isagani instructions and save
    fireEvent.input(instructionsInput, {
      target: { value: "Custom designer instructions for Primer tokens." },
    });
    await user.click(screen.getByTestId("save-agent-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("agent-role-item-isagani")).toHaveTextContent("Customized");
    });

    // Reset Isagani back to preset defaults
    await user.click(screen.getByTestId("reset-agent-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("agent-role-item-isagani")).toHaveTextContent("Preset");
    });
    expect(screen.getByTestId("agent-instructions-input")).toHaveValue(
      "Design crisp, high-signal developer interfaces. Reuse incumbent project tokens, keep spacing on the 4/8pt grid, verify contrast and 4 states (loading, empty, error, success), and write concise visual specs."
    );

    // Create a custom tailored role
    await user.click(screen.getByTestId("new-agent-role-btn"));
    fireEvent.input(screen.getByTestId("agent-name-input"), { target: { value: "Kalasag" } });
    fireEvent.input(screen.getByTestId("agent-slug-input"), { target: { value: "security-auditor" } });
    fireEvent.input(screen.getByTestId("agent-description-input"), {
      target: { value: "Security & threat model reviewer" },
    });
    fireEvent.input(screen.getByTestId("agent-instructions-input"), {
      target: { value: "Audit trust boundaries and auth checks." },
    });
    await user.click(screen.getByTestId("save-agent-btn"));

    const customItem = await screen.findByTestId("agent-role-item-security-auditor");
    expect(customItem).toHaveTextContent("Kalasag");
    expect(customItem).toHaveTextContent("Custom");

    // Return to Fleet via nav button and verify custom role appears in roster
    await user.click(screen.getByTestId("nav-fleet-btn"));
    expect(await screen.findByTestId("roster-row-security-auditor")).toHaveTextContent("Kalasag");
  });

  it("auto-opens OnboardingWizard on needs_onboarding (Windows) with WSL2, PowerShell/CMD commands, and Express launch", async () => {
    const user = userEvent.setup();
    const completeCalls: OnboardingSetupRequest[] = [];
    const installCalls: InstallToolRequest[] = [];

    const initialEnv: EnvironmentReport = {
      os: "windows",
      arch: "x86_64",
      package_manager: "winget",
      wsl_available: true,
      windows_use_wsl: true,
      repos_root: "C:\\Users\\dev\\repos",
      repos_root_exists: false,
      fleet_cli_installed: false,
      fleet_cli_path: null,
      preferred_cli: "agy",
      tools: [
        {
          name: "node",
          label: "Node.js LTS",
          installed: false,
          path: null,
          category: "runtime",
          optional: false,
          can_auto_install: true,
          install_hint: "winget install -e --id OpenJS.NodeJS.LTS",
          install_commands: {
            powershell: "winget install -e --id OpenJS.NodeJS.LTS",
            cmd: "winget install -e --id OpenJS.NodeJS.LTS",
            bash: "curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs",
          },
        },
        {
          name: "agy",
          label: "Antigravity CLI",
          installed: true,
          path: "C:\\bin\\agy.exe",
          category: "cli",
          optional: false,
          install_hint: "irm https://antigravity.google/cli/install.ps1 | iex",
          install_commands: {
            powershell: "irm https://antigravity.google/cli/install.ps1 | iex",
            cmd: 'powershell -ExecutionPolicy Bypass -Command "irm https://antigravity.google/cli/install.ps1 | iex"',
            bash: "curl -fsSL https://antigravity.google/cli/install.sh | sh",
          },
        },
        {
          name: "docker",
          label: "Docker Desktop",
          installed: false,
          path: null,
          category: "runtime",
          optional: false,
          can_auto_install: true,
          install_hint: "winget install -e --id Docker.DockerDesktop",
          install_commands: {
            powershell: "winget install -e --id Docker.DockerDesktop",
            cmd: "winget install -e --id Docker.DockerDesktop",
            bash: "curl -fsSL https://get.docker.com | sh",
          },
        },
      ],
      skills_installed: false,
      skills_count: 0,
      agents_dir: "C:\\Users\\dev\\.gemini\\config\\agents",
      agents_configured_count: 0,
      claude_agents_synced: false,
      codex_agents_synced: false,
      onboarding_completed: false,
      needs_onboarding: true,
    };

    let currentEnv = { ...initialEnv, tools: initialEnv.tools.map((t) => ({ ...t })) };
    const mockSnapshot: FleetSnapshot = { ...makeMockMagpieSnapshot(), mode: "delegate" };

    mockIPC((cmd, args) => {
      if (cmd === "fleet_status") return mockSnapshot;
      if (cmd === "list_repo_dirs") return ["C:\\Users\\dev\\repos"];
      if (cmd === "plugin:window|is_maximized") return false;
      if (cmd === "fleet_detect_environment") return currentEnv;
      if (cmd === "fleet_list_agent_profiles") {
        return [
          {
            slug: "isagani",
            name: "Isagani",
            role: "UI/UX Designer",
            description: "Isagani — UI/UX Designer.",
            model: "gemini-helium-xhigh",
            tools: ["read_file", "edit_file"],
            instructions: "You are Isagani.",
            is_builtin: true,
            installed: false,
            customized: false,
          },
        ] satisfies AgentProfile[];
      }
      if (cmd === "fleet_install_tool") {
        const req = (args as { req: InstallToolRequest }).req;
        installCalls.push(req);
        currentEnv = {
          ...currentEnv,
          tools: currentEnv.tools.map((t) =>
            t.name === req.tool ? { ...t, installed: true, path: `C:\\bin\\${req.tool}.exe` } : t
          ),
        };
        return {
          tool: req.tool,
          ok: true,
          launched_in_terminal: false,
          command_run: `winget install ${req.tool}`,
          log: `Installed ${req.tool}`,
          env: currentEnv,
        };
      }
      if (cmd === "fleet_complete_onboarding") {
        const req = (args as { req: OnboardingSetupRequest }).req;
        completeCalls.push(req);
        currentEnv = {
          ...currentEnv,
          repos_root: req.repos_root,
          repos_root_exists: true,
          preferred_cli: req.preferred_cli,
          windows_use_wsl: req.windows_use_wsl,
          claude_agents_synced: req.sync_cross_cli,
          codex_agents_synced: req.sync_cross_cli,
          onboarding_completed: true,
          needs_onboarding: false,
          agents_configured_count: req.selected_slugs.length,
        };
        return currentEnv;
      }
      return null;
    });

    render(<App />);

    // Auto-opens full-window OnboardingWizard when needs_onboarding is true
    expect(await screen.findByTestId("onboarding-wizard")).toBeInTheDocument();
    expect(screen.getByTestId("env-platform-pill")).toHaveTextContent("windows / x86_64");
    expect(screen.getByRole("switch", { name: "Use WSL2 for Docker fleet" })).toBeInTheDocument();
    expect(screen.queryByTestId("return-to-fleet-btn")).not.toBeInTheDocument();

    // Jump to Toolchain step, verify default PowerShell syntax & switcher + 1-click install
    await user.click(screen.getByTestId("onboarding-step-toolchain"));
    expect(await screen.findByTestId("shell-tab-powershell")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("shell-cmd-list")).toHaveTextContent("irm https://antigravity.google/cli/install.ps1 | iex");

    await user.click(screen.getByTestId("shell-tab-cmd"));
    expect(screen.getByTestId("shell-cmd-list")).toHaveTextContent("powershell -ExecutionPolicy Bypass -Command");

    await user.click(screen.getByTestId("shell-tab-bash"));
    expect(screen.getByTestId("shell-cmd-list")).toHaveTextContent("curl -fsSL https://antigravity.google/cli/install.sh | sh");

    await user.click(screen.getByTestId("install-tool-btn-node"));
    await waitFor(() => {
      expect(installCalls).toEqual([{ tool: "node", prefer_terminal: false }]);
    });
    expect(screen.getByTestId("tool-row-node")).toHaveTextContent("Ready");

    // Advance to Launchpad and complete onboarding -> verify { req } IPC contract
    await user.click(screen.getByTestId("onboarding-step-launch"));
    await user.click(screen.getByTestId("complete-onboarding-btn"));

    await waitFor(() => {
      expect(completeCalls).toHaveLength(1);
    });
    expect(completeCalls[0]).toMatchObject({
      repos_root: "C:\\Users\\dev\\repos",
      create_repos_dir: true,
      mode: "main",
      preset: "pro",
      preferred_cli: "agy",
      windows_use_wsl: true,
      sync_cross_cli: false,
      selected_slugs: ["isagani"],
      track: "express",
    });
    await waitFor(() => {
      expect(screen.queryByTestId("onboarding-wizard")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("status-feedback")).toHaveTextContent("Setup applied");
    expect(screen.getByTestId("status-feedback")).not.toHaveTextContent("undefined");
  });

  it("provisions multi-CLI Docker containers and triggers per-role sign-in via Tauri IPC", async () => {
    const user = userEvent.setup();
    const provisionCalls: ProvisionContainersRequest[] = [];
    const terminalCalls: Array<Record<string, unknown>> = [];
    const mockSnapshot = makeMockMagpieSnapshot();

    const baseEnv: EnvironmentReport = {
      os: "linux",
      arch: "x86_64",
      wsl_available: false,
      windows_use_wsl: false,
      repos_root: "/home/operator/repos",
      repos_root_exists: true,
      fleet_cli_installed: true,
      fleet_cli_path: "/usr/local/bin/agy-fleet",
      preferred_cli: "agy",
      tools: [
        { name: "docker", installed: true, path: "/usr/bin/docker", category: "runtime", install_hint: "" },
        { name: "agy", installed: true, path: "/usr/local/bin/agy", category: "cli", install_hint: "" },
      ],
      docker_daemon_running: true,
      container_clis: ["agy", "claude"],
      container_browser_qa: true,
      managed_fleet_dir: "/home/operator/.agy-fleet/containers",
      managed_fleet_ready: false,
      agents_dir: "/home/operator/.gemini/config/agents",
      agents_configured_count: 7,
      claude_agents_synced: true,
      codex_agents_synced: true,
      onboarding_completed: true,
      needs_onboarding: false,
    };

    mockIPC((cmd, args) => {
      if (cmd === "fleet_status") return mockSnapshot;
      if (cmd === "list_repo_dirs") return ["/home/operator/repos"];
      if (cmd === "plugin:window|is_maximized") return false;
      if (cmd === "fleet_detect_environment") return baseEnv;
      if (cmd === "fleet_provision_containers") {
        const req = (args as { req: ProvisionContainersRequest }).req;
        provisionCalls.push(req);
        return {
          ok: true,
          launched_in_terminal: false,
          fleet_dir: "/home/operator/.agy-fleet/containers",
          compose_path: "/home/operator/.agy-fleet/containers/docker-compose.yml",
          clis: req.clis,
          containers: [
            { role: "designer", name: "Isagani", container: "agy-designer", running: true },
            { role: "frontend", name: "Angkatan", container: "agy-frontend", running: true },
            { role: "backend", name: "Ricardo", container: "agy-backend", running: true },
            { role: "tester", name: "Danilo", container: "agy-tester", running: true },
            { role: "qa", name: "Tala", container: "agy-qa", running: true },
            { role: "reviewer", name: "Magat", container: "agy-reviewer", running: true },
          ],
          log: "Spawned 6/6 worker containers.",
          env: { ...baseEnv, managed_fleet_ready: true, container_clis: req.clis },
        };
      }
      if (cmd === "fleet_open_terminal_action") {
        terminalCalls.push(args as Record<string, unknown>);
        return "Opened login terminal.";
      }
      return null;
    });

    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();

    // Open Settings via Ctrl+, and navigate to Docker & Accounts
    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByTestId("settings-workspace")).toBeInTheDocument();
    await user.click(screen.getByTestId("settings-tab-docker"));

    // Select codex in addition to agy + claude
    await user.click(screen.getByTestId("container-cli-option-codex"));
    await user.click(screen.getByTestId("build-spawn-containers-btn"));

    await waitFor(() => {
      expect(provisionCalls).toHaveLength(1);
    });
    expect(provisionCalls[0]).toEqual({
      clis: ["agy", "claude", "codex"],
      agent_browser: true,
      repos_root: "/home/operator/repos",
      spawn_now: true,
    });
    expect(await screen.findByTestId("provision-log-output")).toHaveTextContent(
      "Spawned 6/6 worker containers."
    );

    // Sign in Angkatan container with its selected CLI
    await user.click(screen.getByTestId("signin-btn-frontend"));
    await waitFor(() => {
      expect(terminalCalls).toEqual([
        { role: "frontend", action: "login", cli: "agy", useDocker: true },
      ]);
    });

    // Esc returns cleanly to Fleet workspace
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("settings-workspace")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("roster-row-frontend")).toBeInTheDocument();
  });

  it("keeps actions responsive and unlocks buttons while background fleet_status refresh is pending", async () => {
    const user = userEvent.setup();
    let currentSnapshot: FleetSnapshot = {
      ...makeMockMagpieSnapshot(),
      mode: "delegate",
      preset: "pro",
    };
    const statusForceRefreshCalls: boolean[] = [];
    const pendingForceRefreshes: Array<(snap: FleetSnapshot) => void> = [];
    let cleanCalls = 0;

    mockIPC((cmd, args) => {
      if (cmd === "fleet_status") {
        const forceRefresh = Boolean((args as { forceRefresh?: boolean } | undefined)?.forceRefresh);
        statusForceRefreshCalls.push(forceRefresh);
        if (!forceRefresh) {
          return currentSnapshot;
        }
        return new Promise<FleetSnapshot>((resolve) => {
          pendingForceRefreshes.push(resolve);
        });
      }
      if (cmd === "fleet_set_mode") {
        const mode = (args as { mode: FleetSnapshot["mode"] }).mode;
        currentSnapshot = { ...currentSnapshot, mode };
        return `Mode set to ${mode}`;
      }
      if (cmd === "fleet_set_preset") {
        const preset = (args as { preset: FleetSnapshot["preset"] }).preset;
        currentSnapshot = { ...currentSnapshot, preset };
        return `Preset set to ${preset}`;
      }
      if (cmd === "fleet_clean") {
        cleanCalls += 1;
        return "Pruned 4 saved conversations across 6 workers (kept 10 recent)";
      }
      if (cmd === "list_repo_dirs") return ["/home/operator/repos/agy-fleet-desktop"];
      if (cmd === "plugin:window|is_maximized") return false;
      return null;
    });

    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();
    expect(statusForceRefreshCalls).toEqual([false]);

    const presetBtn = screen.getByTestId("preset-toggle");
    const modeBtn = screen.getByTestId("mode-switcher");
    const warmAllBtn = screen.getByRole("button", { name: "Warm all idle 5H windows" });
    const cleanBtn = screen.getByRole("button", { name: "Clean old conversations" });
    const setupBtn = screen.getByTestId("setup-wizard-trigger");
    const refreshBtn = screen.getByRole("button", { name: "Refresh fleet status" });

    const expectUnlocked = (el: HTMLElement) => {
      expect(el).toBeEnabled();
      expect(el).not.toHaveAttribute("aria-disabled", "true");
      expect(el).not.toHaveAttribute("data-disabled");
    };

    // a) Optimistic preset toggle flips immediately and stays non-blocking while forceRefresh poll is pending
    await user.click(presetBtn);
    expect(presetBtn).toHaveTextContent("ULTRA");
    await waitFor(() => {
      expect(pendingForceRefreshes).toHaveLength(1);
    });
    expect(refreshBtn).toHaveAttribute("aria-disabled", "true");
    expect(presetBtn).toHaveTextContent("ULTRA");
    expectUnlocked(presetBtn);
    expectUnlocked(modeBtn);
    expectUnlocked(warmAllBtn);
    expectUnlocked(cleanBtn);
    expectUnlocked(setupBtn);

    // b) Clean unlocks toolbar buttons as soon as fleet_clean resolves, even while forceRefresh is still pending
    await user.click(cleanBtn);
    await waitFor(() => {
      expect(cleanCalls).toBe(1);
      expect(pendingForceRefreshes).toHaveLength(2);
    });
    expect(statusForceRefreshCalls).toEqual([false, true, true]);
    expect(refreshBtn).toHaveAttribute("aria-disabled", "true");
    expectUnlocked(cleanBtn);
    expectUnlocked(warmAllBtn);
    expectUnlocked(modeBtn);
    expectUnlocked(presetBtn);
    expectUnlocked(setupBtn);
    expect(screen.getByTestId("status-feedback")).toHaveTextContent("Pruned 4 saved conversations");

    // Resolve pending background refreshes cleanly before test end
    for (const resolve of pendingForceRefreshes) {
      resolve(currentSnapshot);
    }
    await waitFor(() => {
      expect(refreshBtn).not.toHaveAttribute("aria-disabled", "true");
    });
  });

  it("does not swallow outside button clicks when Working Directory Select is open", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();
    expect(document.documentElement.dataset.colorMode).toBe("dark");

    await user.click(screen.getByRole("combobox", { name: "Working Directory" }));
    expect(await screen.findByRole("option", { name: "Custom path…" })).toBeInTheDocument();

    // Clicking theme-toggle directly while Select popup is open toggles theme on the first click
    await user.click(screen.getByTestId("theme-toggle"));
    expect(document.documentElement.dataset.colorMode).toBe("light");
    expect(window.localStorage.getItem("agy-fleet-theme")).toBe("light");
  });

  it("shows magpie probing state when switching from delegate with offline magpie until refresh resolves", async () => {
    const user = userEvent.setup();
    const initialSnapshot: FleetSnapshot = {
      ...makeMockMagpieSnapshot(),
      mode: "delegate",
      magpie: { running: false, url: "", providers: {} },
    };
    const magpieOnlineSnapshot = makeMockMagpieSnapshot();
    let resolveForcedRefresh: ((snap: FleetSnapshot) => void) | null = null;

    mockIPC((cmd, args) => {
      if (cmd === "fleet_status") {
        const forceRefresh = Boolean((args as { forceRefresh?: boolean } | undefined)?.forceRefresh);
        if (!forceRefresh) {
          return initialSnapshot;
        }
        return new Promise<FleetSnapshot>((resolve) => {
          resolveForcedRefresh = resolve;
        });
      }
      if (cmd === "fleet_set_mode") {
        return "Mode set to magpie";
      }
      if (cmd === "list_repo_dirs") return ["/home/operator/repos/agy-fleet-desktop"];
      if (cmd === "plugin:window|is_maximized") return false;
      return null;
    });

    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();
    expect(screen.queryByTestId("magpie-status")).not.toBeInTheDocument();

    // Switch to magpie while background fleet_status(true) is still pending
    await user.keyboard("m");
    const magpieStatus = await screen.findByTestId("magpie-status");
    expect(magpieStatus).toHaveTextContent("magpie: probing…");
    expect(magpieStatus).not.toHaveTextContent("magpie: offline");
    expect(magpieStatus).toHaveClass("is-probing");

    await waitFor(() => {
      expect(resolveForcedRefresh).not.toBeNull();
    });
    expect(screen.getByTestId("magpie-status")).toHaveTextContent("magpie: probing…");
    expect(screen.getByTestId("magpie-status")).not.toHaveTextContent("magpie: offline");

    // Resolve background refresh with magpie online
    resolveForcedRefresh!(magpieOnlineSnapshot);
    await waitFor(() => {
      const updated = screen.getByTestId("magpie-status");
      expect(updated).toHaveTextContent("magpie: online");
      expect(updated).toHaveClass("is-online");
    });
  });

  it("unlocks refresh state when an action fails during an in-flight fleet_status refresh", async () => {
    const user = userEvent.setup();
    const snapshot = makeMockMagpieSnapshot();
    const pendingRefreshes: Array<(snap: FleetSnapshot) => void> = [];
    let statusCalls = 0;

    mockIPC((cmd) => {
      if (cmd === "fleet_status") {
        statusCalls += 1;
        if (statusCalls === 1) {
          return snapshot;
        }
        return new Promise<FleetSnapshot>((resolve) => {
          pendingRefreshes.push(resolve);
        });
      }
      if (cmd === "fleet_clean") {
        return Promise.reject(new Error("Clean failed"));
      }
      if (cmd === "list_repo_dirs") return ["/home/operator/repos/agy-fleet-desktop"];
      if (cmd === "plugin:window|is_maximized") return false;
      return null;
    });

    render(<App />);
    expect(await screen.findByText("6/6 Ready")).toBeInTheDocument();
    expect(statusCalls).toBe(1);

    const refreshBtn = screen.getByRole("button", { name: "Refresh fleet status" });
    const cleanBtn = screen.getByRole("button", { name: "Clean old conversations" });

    // Start an in-flight refresh
    await user.click(refreshBtn);
    await waitFor(() => {
      expect(statusCalls).toBe(2);
      expect(pendingRefreshes).toHaveLength(1);
    });
    expect(refreshBtn).toHaveAttribute("aria-disabled", "true");

    // Failing action cancels the stale refresh and must unlock refreshing state
    await user.click(cleanBtn);
    await waitFor(() => {
      expect(screen.getByTestId("status-feedback")).toHaveTextContent("Clean failed");
    });
    expect(refreshBtn).not.toHaveAttribute("aria-disabled", "true");

    // Subsequent Refresh click still triggers a fresh fleet_status call
    await user.click(refreshBtn);
    await waitFor(() => {
      expect(statusCalls).toBe(3);
      expect(pendingRefreshes).toHaveLength(2);
    });
    expect(refreshBtn).toHaveAttribute("aria-disabled", "true");

    // Resolve stale then active refresh cleanly
    pendingRefreshes[0](snapshot);
    pendingRefreshes[1](snapshot);
    await waitFor(() => {
      expect(refreshBtn).not.toHaveAttribute("aria-disabled", "true");
    });
  });

  it("renders Claude Opus/Sonnet 5.5 models and 6/6 Ready in main ultra mode with workers stopped", async () => {
    const user = userEvent.setup();
    await fleetLifecycle("down");
    await fleetSetMode("main");
    await fleetSetPreset("ultra");
    render(<App />);

    const healthPill = await screen.findByTestId("health-pill");
    expect(healthPill).toHaveTextContent("6/6 Ready");
    expect(healthPill).toHaveClass("tone-ok");
    expect(screen.queryByTestId("empty-fleet-callout")).not.toBeInTheDocument();
    expect(screen.queryByTestId("alert-strip")).not.toBeInTheDocument();

    expect(screen.getByTestId("roster-row-designer")).toHaveTextContent("opus-5.5-hi");
    expect(screen.getByTestId("roster-row-frontend")).toHaveTextContent("neon-high");
    expect(screen.getByTestId("roster-row-backend")).toHaveTextContent("sonnet-5.5-h");
    expect(screen.getByTestId("roster-row-tester")).toHaveTextContent("sonnet-5.5-m");
    expect(screen.getByTestId("roster-row-qa")).toHaveTextContent("helium-med");
    expect(screen.getByTestId("roster-row-reviewer")).toHaveTextContent("opus-5.5-hi");

    expect(screen.getByTestId("inspector-model")).toHaveTextContent("claude-opus-5-5-high");
    expect(screen.getByText("host (main)")).toBeInTheDocument();
    expect(screen.getByText("ok")).toBeInTheDocument();

    await user.keyboard("4");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Ricardo");
    expect(screen.getByTestId("inspector-model")).toHaveTextContent("claude-sonnet-5-5-high");
  });
  it("mnemonic shortcuts: b focuses brief, warns on host; c copies CLI; typing in brief is suppressed", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    render(<App />);
    await screen.findByText("6/6 Ready");

    await user.keyboard("1");
    await user.keyboard("b");
    expect(screen.getByTestId("status-feedback")).toHaveTextContent("Select a specialist unit");

    await user.keyboard("2");
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Isagani");
    await user.keyboard("b");
    const brief = screen.getByLabelText("Brief");
    expect(brief).toHaveFocus();

    // Typing mnemonic keys inside the textarea must not trigger shortcuts or blur
    await user.keyboard("bclu");
    expect(brief).toHaveValue("bclu");
    expect(brief).toHaveFocus();
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByTestId("status-unit-lock")).toHaveTextContent("LOCK: ISAGANI");

    // Alt+T works even inside input
    expect(document.documentElement.dataset.colorMode).toBe("dark");
    await user.keyboard("{Alt>}t{/Alt}");
    expect(document.documentElement.dataset.colorMode).toBe("light");
    await user.keyboard("{Alt>}t{/Alt}");
    expect(document.documentElement.dataset.colorMode).toBe("dark");
    expect(brief).toHaveValue("bclu");

    await user.tab();
    (document.activeElement as HTMLElement).blur();
    await user.keyboard("c");
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("agy-fleet run isagani");
  });

  it("keymap overlay switches to command palette with HUD and back; hotkey chips and unit lock work", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    await user.click(screen.getByTestId("shortcuts-trigger"));
    expect(await screen.findByTestId("shortcuts-reference")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Switch to command palette" }));
    await waitFor(() => expect(screen.queryByTestId("shortcuts-reference")).not.toBeInTheDocument());
    expect(screen.getByText(/LOCKED:/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show keyboard shortcuts reference" }));
    expect(await screen.findByTestId("shortcuts-reference")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("shortcuts-reference")).not.toBeInTheDocument());

    // status-shortcuts-btn also opens the keymap
    await user.click(screen.getByTestId("status-shortcuts-btn"));
    expect(await screen.findByTestId("shortcuts-reference")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("shortcuts-reference")).not.toBeInTheDocument());

    // Unit lock follows selection
    await user.keyboard("2");
    expect(screen.getByTestId("status-unit-lock")).toHaveTextContent("LOCK: ISAGANI");
    await user.keyboard("4");
    expect(screen.getByTestId("status-unit-lock")).toHaveTextContent("LOCK: RICARDO");

    // Hotkey chips trigger actions
    await user.click(screen.getByRole("button", { name: "Cycle routing mode (M)" }));
    await waitFor(() => expect(screen.getByTestId("mode-switcher")).toHaveTextContent("MAGPIE"));
    await user.click(screen.getByRole("button", { name: "Focus mission brief (B)" }));
    expect(screen.getByLabelText("Brief")).toHaveFocus();
  });

  it("roster filters narrow rows and Show all / Filter roster: All restore them", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");
    const roles = ["designer", "frontend", "backend", "tester", "qa", "reviewer"];
    const expectAll = () =>
      roles.forEach((r) => expect(screen.getByTestId(`roster-row-${r}`)).toBeInTheDocument());
    expectAll();

    await user.click(screen.getByTestId("roster-filter-ready"));
    expectAll();
    expect(screen.queryByTestId("roster-filter-empty")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("roster-filter-attention"));
    roles.forEach((r) => expect(screen.queryByTestId(`roster-row-${r}`)).not.toBeInTheDocument());
    expect(screen.getByTestId("roster-filter-empty")).toHaveTextContent("No units match this filter");

    await user.click(screen.getByRole("button", { name: "Show all fleet units" }));
    expectAll();

    await user.click(screen.getByTestId("roster-filter-attention"));
    expect(screen.getByTestId("roster-filter-empty")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Filter roster: All" }));
    expectAll();

    // Selecting a hidden unit via keyboard shortcut automatically resets filter to All
    await user.click(screen.getByTestId("roster-filter-attention"));
    expect(screen.getByTestId("roster-filter-empty")).toBeInTheDocument();
    await user.keyboard("3");
    expectAll();
    expect(screen.getByTestId("inspector-title")).toHaveTextContent("Angkatan");

    // Pressing 'u' when all units are already online does not restart running jobs
    await user.keyboard("u");
    expect(screen.getByTestId("status-feedback")).toHaveTextContent("Fleet units already online");
  });

  it("renders Exeggcube symbol, horizontal, and vertical transparent logos across TopBar, Settings, and Onboarding", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("6/6 Ready");

    // TopBar renders the logo-only symbol mark while keeping the header titleless
    const topLogo = screen.getByTestId("topbar-brand-logo");
    expect(topLogo.querySelector("svg")).toHaveAttribute("viewBox", "0 0 256 256");

    // Settings Workspace renders horizontal lockup in rail and vertical lockup in General banner
    await user.click(screen.getByTestId("setup-wizard-trigger"));
    const settingsHoriz = await screen.findByTestId("settings-logo-horizontal");
    expect(settingsHoriz).toHaveAttribute("viewBox", "0 0 923 256");
    const settingsVert = screen.getByTestId("settings-logo-vertical");
    expect(settingsVert).toHaveAttribute("viewBox", "0 0 600 362");

    // Onboarding Splash Wizard renders horizontal lockup in rail and vertical lockup in Welcome hero
    await user.click(screen.getByTestId("reopen-onboarding-btn"));
    expect(await screen.findByText("Welcome to Exeggcube")).toBeInTheDocument();
    expect(screen.getByTestId("onboarding-logo-horizontal")).toHaveAttribute("viewBox", "0 0 923 256");
    expect(screen.getByTestId("onboarding-logo-vertical")).toHaveAttribute("viewBox", "0 0 600 362");
  });

  it("enforces zero background canvas/dither, GPU clip-path quota meters, and zero dot text separators across views", async () => {
    const user = userEvent.setup();
    const legacyDot = String.fromCharCode(0x00b7);
    const bulletChar = String.fromCharCode(0x2022);
    const snapshot = makeMockMagpieSnapshot();
    snapshot.entries[1] = {
      ...snapshot.entries[1],
      quotas: {
        ...snapshot.entries[1].quotas,
        gemini_5h: {
          pct: 95,
          reset: "Today 16:00",
          reset_formatted: `Today 16:00 ${legacyDot} 3h 12m`,
        },
      },
    };

    mockIPC((cmd) => {
      if (cmd === "fleet_status") return snapshot;
      if (cmd === "list_repo_dirs") return ["/home/operator/repos/agy-fleet-desktop"];
      if (cmd === "fleet_list_agent_profiles") {
        const profiles: AgentProfile[] = [
          {
            slug: "isagani",
            name: "Isagani",
            role: "designer",
            description: "UI/UX specialist",
            model: "gemini-helium-xhigh",
            instructions: "Design crisp developer interfaces.",
            tools: [],
            installed: true,
            is_builtin: true,
            customized: false,
          },
        ];
        return profiles;
      }
      if (cmd === "plugin:window|is_maximized") return false;
      return null;
    });

    render(<App />);
    await screen.findByText("6/6 Ready");

    // Main roster bay is clean and unencumbered (no dither overlay or WebGL canvas)
    expect(screen.queryByTestId("celestial-dither")).toBeNull();
    expect(document.querySelector("canvas")).toBeNull();

    // Idle radar does not carry .is-active animation class when not refreshing
    const radar = document.querySelector(".telemetry-radar");
    expect(radar).not.toBeNull();
    expect(radar?.classList.contains("is-active")).toBe(false);

    // Quota fills use GPU clip-path custom property instead of offscreen CSS masks
    const quotaFill = document.querySelector(".quota-fill") as HTMLElement | null;
    expect(quotaFill).not.toBeNull();
    expect(quotaFill?.style.getPropertyValue("--quota-clip")).not.toBe("");

    const assertNoDotSeparators = () => {
      const text = document.body.textContent ?? "";
      expect(text.includes(legacyDot)).toBe(false);
      expect(text.includes(bulletChar)).toBe(false);
    };

    assertNoDotSeparators();

    // Command Palette HUD & items remain dot-free
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByTestId("command-palette")).toBeInTheDocument();
    assertNoDotSeparators();
    await user.keyboard("{Escape}");

    // All 5 Settings bays (General, Toolchain, Routing, Docker, Agent Studio) remain dot-free
    await user.click(screen.getByTestId("setup-wizard-trigger"));
    expect(await screen.findByTestId("settings-workspace")).toBeInTheDocument();
    assertNoDotSeparators();
    for (const tabId of [
      "settings-tab-toolchain",
      "settings-tab-routing",
      "settings-tab-docker",
      "setup-tab-agents",
      "settings-tab-general",
    ]) {
      await user.click(screen.getByTestId(tabId));
      assertNoDotSeparators();
    }

    // Onboarding Splash Wizard remains dot-free
    await user.click(screen.getByTestId("reopen-onboarding-btn"));
    expect(await screen.findByTestId("onboarding-wizard")).toBeInTheDocument();
    assertNoDotSeparators();
  });
});
