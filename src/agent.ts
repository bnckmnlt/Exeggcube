import { createAgent, registerTools } from "@ui-sdk/react/agent";

export const fleetAgent = createAgent({
  allow: (step) =>
    step.confirm
      ? typeof window !== "undefined" && typeof window.confirm === "function"
        ? window.confirm(step.confirm)
        : false
      : true,
});

export function registerFleetAgentTools(): () => void {
  if (typeof document === "undefined" || !("modelContext" in document)) {
    return () => {};
  }
  return registerTools(fleetAgent, {
    allow: () => true,
  });
}
