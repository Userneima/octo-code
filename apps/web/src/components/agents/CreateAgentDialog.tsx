import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type AgentIconId,
  type AgentPresetId,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { BotIcon, CheckIcon, LayoutGridIcon } from "lucide-react";
import { useState } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import {
  AGENT_ICON_OPTIONS,
  AGENT_PRESET_CARDS,
  resolveDefaultAgentModelSelection,
} from "../../agents/agentLogic";
import { closeAgentDialog, usePrimaryAgentsEnvironmentId } from "../../agents/useAgents";
import { mergeEnvironmentSettings, useClientSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useServerConfigs } from "../../state/entities";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "../../lib/utils";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { AgentAvatar, AgentIconGlyph } from "./AgentIcon";

export function CreateAgentDialog({
  environmentId: requestedEnvironmentId,
  initialPresetId,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly initialPresetId: AgentPresetId | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryAgentsEnvironmentId();
  const environmentId = requestedEnvironmentId ?? primaryEnvironmentId;
  const serverConfigs = useServerConfigs();
  const providersByEnvironment = useEnvironmentProviders();
  const clientSettings = useClientSettings();
  const serverSettings =
    (environmentId ? serverConfigs.get(environmentId)?.settings : null) ?? DEFAULT_SERVER_SETTINGS;
  const settings = mergeEnvironmentSettings(serverSettings, clientSettings);
  const providers =
    (environmentId ? providersByEnvironment.get(environmentId) : null) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);

  const initialPreset =
    initialPresetId !== null
      ? (AGENT_PRESET_CARDS.find((card) => card.id === initialPresetId) ?? AGENT_PRESET_CARDS[0]!)
      : AGENT_PRESET_CARDS[0]!;

  const [mode, setMode] = useState<"template" | "scratch">("template");
  const [selectedPresetId, setSelectedPresetId] = useState<AgentPresetId>(initialPreset.id);
  const [name, setName] = useState(() => resolve(initialPreset.name));
  const [bio, setBio] = useState(() => resolve(initialPreset.description));
  const [icon, setIcon] = useState<AgentIconId>(initialPreset.icon);
  const [customSelection, setCustomSelection] = useState<ModelSelection | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createAgent = useAtomCommand(serverEnvironment.createAgent, { reportFailure: false });
  const canCreateAgent = useAtomValue(serverEnvironment.createAgent.permissionAtom(environmentId));
  const selection = customSelection ?? resolveDefaultAgentModelSelection(providers, serverSettings);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );

  const handleModeChange = (nextMode: "template" | "scratch") => {
    setMode(nextMode);
    setError(null);
    if (nextMode === "template") {
      const card =
        AGENT_PRESET_CARDS.find((entry) => entry.id === selectedPresetId) ?? AGENT_PRESET_CARDS[0]!;
      setName(resolve(card.name));
      setBio(resolve(card.description));
      setIcon(card.icon);
    } else {
      setName("");
      setBio("");
      setIcon("bot");
    }
  };

  const handleSelectPreset = (presetId: AgentPresetId) => {
    setSelectedPresetId(presetId);
    const card = AGENT_PRESET_CARDS.find((entry) => entry.id === presetId);
    if (card) {
      setName(resolve(card.name));
      setBio(resolve(card.description));
      setIcon(card.icon);
    }
  };

  const trimmedName = name.trim();
  const canSubmit =
    !submitting &&
    environmentId !== null &&
    canCreateAgent &&
    selection !== null &&
    trimmedName.length > 0;

  const handleSubmit = async () => {
    if (!canSubmit || environmentId === null || selection === null) return;
    setSubmitting(true);
    setError(null);
    const result = await createAgent({
      environmentId,
      input: {
        name: trimmedName,
        bio: bio.trim(),
        presetId: mode === "template" ? selectedPresetId : null,
        icon,
        modelSelection: selection,
        runtimeMode: serverSettings.defaultRuntimeMode,
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      const message = err instanceof Error ? err.message : gt`Could not create agent.`;
      setError(message);
      return;
    }
    const created = result.value.agent;
    closeAgentDialog();
    toastManager.add({
      type: "success",
      title: gt`Created ${{ name: created.name }}`,
    });
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, created.threadId)),
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) closeAgentDialog();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <BotIcon className="size-5 shrink-0 text-primary" />
              <span>
                <T>New agent</T>
              </span>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Creates a dedicated local workspace folder with SOUL.md and MEMORY.md and opens its
              home chat.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form
            id="create-agent-form"
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
          >
            <ToggleGroup
              variant="segmented"
              value={[mode]}
              onValueChange={(values) => {
                const next = values[0];
                if (next === "template" || next === "scratch") {
                  handleModeChange(next);
                }
              }}
            >
              <Toggle value="template">
                <LayoutGridIcon className="size-3.5" />
                <T>From template</T>
              </Toggle>
              <Toggle value="scratch">
                <BotIcon className="size-3.5" />
                <T>From scratch</T>
              </Toggle>
            </ToggleGroup>

            {mode === "template" ? (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {AGENT_PRESET_CARDS.map((card) => {
                  const selected = card.id === selectedPresetId;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      disabled={submitting}
                      onClick={() => handleSelectPreset(card.id)}
                      className={cn(
                        "flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-primary/60 bg-primary/6"
                          : "border-border/70 bg-card/40 hover:bg-accent/50",
                      )}
                    >
                      <AgentAvatar icon={card.icon} size="sm" className="mt-0.5" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-1">
                          <span className="truncate text-sm font-medium text-foreground">
                            {resolve(card.name)}
                          </span>
                          {selected ? (
                            <CheckIcon className="size-3.5 shrink-0 text-primary" />
                          ) : null}
                        </span>
                        <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">
                          {resolve(card.description)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div className="grid gap-2.5">
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium text-foreground">
                  <T>Name</T>
                </span>
                <Input
                  autoFocus={mode === "scratch"}
                  required
                  maxLength={60}
                  disabled={submitting}
                  placeholder={
                    mode === "scratch" ? gt`e.g. Release Copilot` : gt`Give this agent a name`
                  }
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              <label className="grid gap-1.5 text-sm">
                <span className="font-medium text-foreground">
                  <T>Role summary (optional)</T>
                </span>
                <Textarea
                  rows={2}
                  disabled={submitting}
                  placeholder={
                    mode === "scratch"
                      ? gt`Leave blank to define SOUL.md together in your first chat.`
                      : gt`Customize what this agent focuses on.`
                  }
                  value={bio}
                  onChange={(event) => setBio(event.target.value)}
                />
                {mode === "scratch" ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Scratch agents ask what to work on first, help with one small step, and write
                      their own SOUL.md in your first chat.
                    </T>
                  </span>
                ) : null}
              </label>

              <div className="grid gap-1.5 text-sm">
                <span className="font-medium text-foreground">
                  <T>Icon</T>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {AGENT_ICON_OPTIONS.map((option) => {
                    const selected = icon === option.id;
                    return (
                      <Button
                        key={option.id}
                        type="button"
                        size="icon-sm"
                        variant={selected ? "secondary" : "outline"}
                        disabled={submitting}
                        aria-label={resolve(option.label)}
                        aria-pressed={selected}
                        onClick={() => setIcon(option.id)}
                      >
                        <AgentIconGlyph icon={option.id} className="size-4" />
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-1.5 text-sm">
                <span className="font-medium text-foreground">
                  <T>Agent & model</T>
                </span>
                {selection ? (
                  <div className="flex items-center gap-2">
                    <ProviderModelPicker
                      environmentId={environmentId}
                      activeInstanceId={selection.instanceId}
                      model={selection.model}
                      lockedProvider={null}
                      instanceEntries={instanceEntries}
                      modelOptionsByInstance={modelOptionsByInstance}
                      disabled={submitting}
                      onInstanceModelChange={(instanceId, model) =>
                        setCustomSelection(pickModelSelection(selection, instanceId, model))
                      }
                    />
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <T>Configure at least one provider in Settings before creating an agent.</T>
                  </p>
                )}
                <span className="text-xs text-muted-foreground">
                  <T>
                    You can switch underlying agents or models anytime inside the home chat without
                    losing identity or memory.
                  </T>
                </span>
              </div>
            </div>

            {environmentId !== null && !canCreateAgent ? (
              <p className="text-xs text-muted-foreground">
                <T>Creating agents is disabled for your current access level.</T>
              </p>
            ) : null}

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => closeAgentDialog()}
          >
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="create-agent-form" disabled={!canSubmit}>
            {submitting ? <Spinner size="sm" /> : null}
            <T>Create agent</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
