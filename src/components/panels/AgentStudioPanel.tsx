import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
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
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import { Check, ChevronDown, Plus, RotateCcw, Terminal, Trash2 } from "lucide-react";
import {
  fleetDeleteAgentProfile,
  fleetListAgentProfiles,
  fleetSaveAgentProfile,
} from "../../bridge";
import type { AgentProfile } from "../../types";
import {
  compactModelLabel,
  MODEL_TIER_OPTIONS,
  normalizeAgentModel,
  sanitizeSlug,
} from "./setupCatalog";

interface AgentStudioPanelProps {
  onProfilesChanged?: () => Promise<void> | void;
}

export function AgentStudioPanel({ onProfilesChanged }: AgentStudioPanelProps) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingAgent, setSavingAgent] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [agentName, setAgentName] = useState("");
  const [agentSlug, setAgentSlug] = useState("");
  const [agentRole, setAgentRole] = useState("");
  const [agentDesc, setAgentDesc] = useState("");
  const [agentModel, setAgentModel] = useState("inherit");
  const [agentInstructions, setAgentInstructions] = useState("");
  const [agentSyncCrossCli, setAgentSyncCrossCli] = useState(true);
  const formRef = useRef<HTMLFormElement | null>(null);

  const hydrateAgentForm = useCallback((profile: AgentProfile) => {
    setCreatingNew(false);
    setSelectedSlug(profile.slug);
    setAgentName(profile.name);
    setAgentSlug(profile.slug);
    setAgentRole(profile.role);
    setAgentDesc(profile.description);
    setAgentModel(normalizeAgentModel(profile.model, profile.slug));
    setAgentInstructions(profile.instructions);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void fleetListAgentProfiles()
      .then((list) => {
        if (cancelled) return;
        setProfiles(list);
        if (list.length > 0) {
          hydrateAgentForm(list[0]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(`Failed to load agent roles: ${err instanceof Error ? err.message : String(err)}`);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hydrateAgentForm]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.slug === selectedSlug) ?? null,
    [profiles, selectedSlug]
  );

  const handleStartNewRole = () => {
    setCreatingNew(true);
    setSelectedSlug(null);
    setAgentName("");
    setAgentSlug("");
    setAgentRole("");
    setAgentDesc("");
    setAgentModel("inherit");
    setAgentInstructions(
      "You are a focused specialist on this repository. Follow project conventions, make minimal verified changes, and report exact files and checks run."
    );
  };

  const saveCurrentAgent = useCallback(async () => {
    const slug = sanitizeSlug(creatingNew ? agentSlug || agentName : agentSlug);
    if (!slug) {
      toast.error("Role slug is required (lowercase letters, digits, hyphens).");
      return;
    }
    setSavingAgent(true);
    try {
      const saved = await fleetSaveAgentProfile({
        slug,
        name: agentName.trim() || slug,
        role: (agentRole.trim() || slug).toLowerCase(),
        description: agentDesc.trim(),
        model: agentModel,
        instructions: agentInstructions,
        sync_cross_cli: agentSyncCrossCli,
      });
      const updated = await fleetListAgentProfiles();
      setProfiles(updated);
      const match = updated.find((p) => p.slug === saved.slug) ?? saved;
      hydrateAgentForm(match);
      await onProfilesChanged?.();
      toast.success(`Saved instructions for ${match.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAgent(false);
    }
  }, [
    creatingNew,
    agentSlug,
    agentName,
    agentRole,
    agentDesc,
    agentModel,
    agentInstructions,
    agentSyncCrossCli,
    hydrateAgentForm,
    onProfilesChanged,
  ]);

  const handleSaveSubmit = (e: FormEvent) => {
    e.preventDefault();
    void saveCurrentAgent();
  };

  const handleResetAgent = async () => {
    if (!selectedProfile || !selectedProfile.is_builtin) return;
    setSavingAgent(true);
    try {
      const saved = await fleetSaveAgentProfile({
        slug: selectedProfile.slug,
        name: selectedProfile.name,
        role: selectedProfile.role,
        description: selectedProfile.description,
        model: selectedProfile.model,
        instructions: selectedProfile.instructions,
        reset_to_default: true,
        sync_cross_cli: agentSyncCrossCli,
      });
      const updated = await fleetListAgentProfiles();
      setProfiles(updated);
      const match = updated.find((p) => p.slug === saved.slug) ?? saved;
      hydrateAgentForm(match);
      await onProfilesChanged?.();
      toast.info(`Reset ${match.name} to preset defaults`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAgent(false);
    }
  };

  const handleDeleteAgent = async () => {
    if (!selectedProfile || selectedProfile.is_builtin) return;
    setSavingAgent(true);
    try {
      const res = await fleetDeleteAgentProfile(selectedProfile.slug);
      const updated = await fleetListAgentProfiles();
      setProfiles(updated);
      if (updated.length > 0) {
        hydrateAgentForm(updated[0]);
      } else {
        handleStartNewRole();
      }
      toast.info(res.message);
      await onProfilesChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAgent(false);
    }
  };

  return (
    <div
      className="agent-studio"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (!savingAgent && !loading) {
            void saveCurrentAgent();
          }
        }
      }}
    >
      <div className="agent-sidebar">
        <div className="agent-sidebar-top">
          <span className="section-heading">Roles ({profiles.length})</span>
          <Button
            className="btn btn-compact btn-secondary"
            onClick={handleStartNewRole}
            data-testid="new-agent-role-btn"
          >
            <Plus size={12} aria-hidden="true" />
            <span>New Role</span>
          </Button>
        </div>

        <ScrollArea className="agent-list-scroll" type="hover">
          <ScrollAreaViewport className="setup-scroll-viewport">
            <ScrollAreaContent>
              <Listbox
                aria-label="Agent roles"
                value={creatingNew ? null : selectedSlug}
                onValueChange={(val) => {
                  if (typeof val !== "string") return;
                  const match = profiles.find((p) => p.slug === val);
                  if (match) hydrateAgentForm(match);
                }}
                activation="automatic"
                className="agent-listbox"
              >
                {profiles.map((p) => (
                  <ListboxItem
                    key={p.slug}
                    value={p.slug}
                    label={`${p.name} / ${p.role}`}
                    className="agent-role-item"
                    data-testid={`agent-role-item-${p.slug}`}
                  >
                    <div className="agent-role-row-top">
                      <span className="agent-role-name">{p.name}</span>
                      <span
                        className={`agent-origin-badge ${
                          !p.is_builtin
                            ? "is-custom"
                            : p.customized
                              ? "is-customized"
                              : "is-preset"
                        }`}
                      >
                        {!p.is_builtin
                          ? "Custom"
                          : p.customized
                            ? "Customized"
                            : "Preset"}
                      </span>
                    </div>
                    <div className="agent-role-row-bottom">
                      <span className="agent-role-sub mono">{p.role}</span>
                      <span className="agent-role-model-pill mono" title={p.model || "inherit"}>
                        {compactModelLabel(p.model || "inherit")}
                      </span>
                    </div>
                  </ListboxItem>
                ))}
              </Listbox>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
            <ScrollAreaThumb className="scroll-thumb" />
          </ScrollAreaScrollbar>
        </ScrollArea>
      </div>

      <ScrollArea className="agent-editor-scroll" type="hover">
        <ScrollAreaViewport className="setup-scroll-viewport">
          <ScrollAreaContent className="agent-editor-content">
            {loading ? (
              <div className="settings-loading-note">Loading agent roles…</div>
            ) : (
              <form ref={formRef} className="setup-form" onSubmit={handleSaveSubmit}>
                <div className="agent-dossier-card">
                  <div className="agent-dossier-top">
                    <span className="kicker-pair">
                      <span className="bay-sector-tag">SPECIALIST</span>
                      <span className="bay-tier-tag">
                        {(agentRole || agentSlug || "NEW").toUpperCase()}
                      </span>
                    </span>
                    <span className="keycap-combo" aria-hidden="true">
                      <kbd className="kbd-cap">Ctrl</kbd>
                      <span className="kbd-sep">+</span>
                      <kbd className="kbd-cap">S</kbd>
                    </span>
                  </div>
                  <div className="agent-dossier-main">
                    <h2 className="agent-dossier-title">
                      {agentName.trim() || (creatingNew ? "New Specialist Role" : "Unnamed Role")}
                    </h2>
                    <div className="agent-dossier-pills">
                      <span className="role-chip">{agentModel || "inherit"}</span>
                      <span
                        className={`agent-origin-badge ${
                          creatingNew || (selectedProfile && !selectedProfile.is_builtin)
                            ? "is-custom"
                            : selectedProfile?.customized
                              ? "is-customized"
                              : "is-preset"
                        }`}
                      >
                        {creatingNew
                          ? "New Draft"
                          : !selectedProfile?.is_builtin
                            ? "Custom"
                            : selectedProfile.customized
                              ? "Customized"
                              : "Preset"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="agent-module-card">
                  <span className="agent-card-kicker" aria-hidden="true">
                    IDENTITY &amp; ROUTING
                  </span>
                  <div className="setup-grid-2">
                    <Field className="form-field">
                      <FieldLabel className="field-label">Persona / Display Name</FieldLabel>
                      <Input
                        value={agentName}
                        onValueChange={(val) => {
                          setAgentName(val);
                          if (creatingNew && !agentSlug) {
                            setAgentRole(sanitizeSlug(val));
                          }
                        }}
                        className="form-input"
                        placeholder="e.g. Kalasag"
                        disabled={savingAgent}
                        data-testid="agent-name-input"
                      />
                    </Field>

                    <Field className="form-field">
                      <FieldLabel className="field-label">Role Slug</FieldLabel>
                      <Input
                        value={agentSlug}
                        onValueChange={(val) => {
                          const clean = sanitizeSlug(val);
                          setAgentSlug(clean);
                          if (creatingNew) setAgentRole(clean);
                        }}
                        className="form-input mono"
                        placeholder="e.g. security-auditor"
                        disabled={savingAgent || !creatingNew}
                        data-testid="agent-slug-input"
                      />
                    </Field>

                    <Field className="form-field setup-span-2">
                      <FieldLabel className="field-label">Role Summary / Description</FieldLabel>
                      <Input
                        value={agentDesc}
                        onValueChange={setAgentDesc}
                        className="form-input"
                        placeholder="Concise responsibility summary for delegation…"
                        disabled={savingAgent}
                        data-testid="agent-description-input"
                      />
                    </Field>

                    <Field className="form-field setup-span-2">
                      <FieldLabel className="field-label">Model Tier</FieldLabel>
                      <Select
                        items={MODEL_TIER_OPTIONS}
                        value={agentModel}
                        onValueChange={(v) => {
                          if (v) setAgentModel(v);
                        }}
                        disabled={savingAgent}
                      >
                        <SelectTrigger className="form-select">
                          <SelectValue className="form-select-value" />
                          <ChevronDown size={13} className="select-chevron" aria-hidden="true" />
                        </SelectTrigger>
                        <SelectContent className="ui-popup select-popup" sideOffset={4}>
                          {MODEL_TIER_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value} className="select-item">
                              <SelectItemIndicator keepMounted className="select-item-indicator">
                                <Check size={12} aria-hidden="true" />
                              </SelectItemIndicator>
                              <span className="select-item-label">{opt.label}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>
                </div>

                <div className="agent-prompt-card">
                  <Field className="form-field">
                    <div className="agent-prompt-header">
                      <div className="agent-prompt-header-left">
                        <span className="agent-file-chip mono" aria-hidden="true">
                          <Terminal size={11} aria-hidden="true" />
                          <span>agent.md</span>
                        </span>
                        <FieldLabel className="field-label">
                          Custom Instructions (agent.md)
                        </FieldLabel>
                      </div>
                      <span className="agent-prompt-telemetry mono tabular-nums">
                        {agentInstructions.split("\n").length}L / {agentInstructions.length}C
                      </span>
                    </div>
                    <Textarea
                      value={agentInstructions}
                      onValueChange={setAgentInstructions}
                      className="form-textarea agent-instructions-textarea"
                      rows={5}
                      placeholder="System instructions for this role…"
                      disabled={savingAgent}
                      data-testid="agent-instructions-input"
                    />
                  </Field>

                  <div className="agent-sync-bar">
                    <Field className="checkbox-row">
                      <Checkbox
                        checked={agentSyncCrossCli}
                        onCheckedChange={(c) => setAgentSyncCrossCli(c === true)}
                        disabled={savingAgent}
                        className="ui-checkbox"
                      >
                        <CheckboxIndicator className="ui-checkbox-indicator">
                          <Check size={11} aria-hidden="true" />
                        </CheckboxIndicator>
                      </Checkbox>
                      <FieldLabel className="checkbox-label">
                        Sync to Claude Code &amp; Codex
                      </FieldLabel>
                    </Field>
                    <span className="agent-sync-hint mono">
                      <code className="sync-path-chip">~/.claude/agents</code>
                      <code className="sync-path-chip">~/.codex/AGENTS.md</code>
                    </span>
                  </div>

                  <div className="setup-footer agent-action-footer">
                    <div className="setup-footer-left">
                      {!creatingNew && selectedProfile?.is_builtin && (
                        <Button
                          className="btn btn-secondary"
                          onClick={() => void handleResetAgent()}
                          disabled={savingAgent || !selectedProfile.customized}
                          data-agent-confirm="Resets this agent role's instructions back to the built-in preset"
                          data-testid="reset-agent-btn"
                        >
                          <RotateCcw size={13} aria-hidden="true" />
                          <span>Reset to Preset</span>
                        </Button>
                      )}
                      {!creatingNew && selectedProfile && !selectedProfile.is_builtin && (
                        <Button
                          className="btn btn-ghost"
                          onClick={() => void handleDeleteAgent()}
                          disabled={savingAgent}
                          data-agent-confirm="Deletes this custom agent role file from disk"
                          data-testid="delete-agent-btn"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>Delete Role</span>
                        </Button>
                      )}
                    </div>
                    <Button
                      type="submit"
                      className="btn btn-md btn-primary"
                      disabled={savingAgent}
                      data-testid="save-agent-btn"
                    >
                      <span>
                        {savingAgent
                          ? "Saving…"
                          : creatingNew
                            ? "Create & Save Role"
                            : "Save Instructions"}
                      </span>
                    </Button>
                  </div>
                </div>
              </form>
            )}
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar orientation="vertical" className="scroll-bar">
          <ScrollAreaThumb className="scroll-thumb" />
        </ScrollAreaScrollbar>
      </ScrollArea>
    </div>
  );
}

export default AgentStudioPanel;
