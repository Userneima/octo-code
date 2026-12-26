import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type AgentDocumentName,
  type AgentFilesSnapshot,
  type AgentIconId,
  type AgentId,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { agentChats, agentsSupportChats } from "@t3tools/client-runtime/state/agents";
import { pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  CalendarClockIcon,
  CopyIcon,
  FileTextIcon,
  FolderOpenIcon,
  ListChecksIcon,
  NotebookPenIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import {
  AGENT_ICON_OPTIONS,
  mergeReloadedAgentFiles,
  mergeSavedAgentFiles,
} from "../../agents/agentLogic";
import {
  closeAgentDialog,
  useAgentsSnapshot,
  type AgentProfileDialogTab,
} from "../../agents/useAgents";
import { useOpenInEditor } from "../../editorPreferences";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { mergeEnvironmentSettings, useClientSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useServerConfigs, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { AgentItemsPanel } from "./AgentItemsPanel";
import { AgentMemoryTidyUpPanel } from "./AgentMemoryTidyUpPanel";

const SOUL_DOC: AgentDocumentName = "SOUL.md";
const MEMORY_DOC: AgentDocumentName = "MEMORY.md";

export function AgentProfileDialog({
  environmentId,
  agentId,
  initialTab,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId: AgentId;
  readonly initialTab: AgentProfileDialogTab;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const { snapshot } = useAgentsSnapshot(environmentId);
  const agent = snapshot.agents.find((candidate) => candidate.id === agentId) ?? null;

  const serverConfigs = useServerConfigs();
  const providersByEnvironment = useEnvironmentProviders();
  const clientSettings = useClientSettings();
  const serverSettings = serverConfigs.get(environmentId)?.settings ?? DEFAULT_SERVER_SETTINGS;
  const settings = mergeEnvironmentSettings(serverSettings, clientSettings);
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const timestampFormat = clientSettings.timestampFormat;

  const readFiles = useAtomCommand(serverEnvironment.readAgentFiles, { reportFailure: false });
  const writeFile = useAtomCommand(serverEnvironment.writeAgentFile, { reportFailure: false });
  const updateAgent = useAtomCommand(serverEnvironment.updateAgent, { reportFailure: false });
  const deleteAgent = useAtomCommand(serverEnvironment.deleteAgent, { reportFailure: false });
  const canWriteFiles = useAtomValue(
    serverEnvironment.writeAgentFile.permissionAtom(environmentId),
  );
  const canUpdateAgent = useAtomValue(serverEnvironment.updateAgent.permissionAtom(environmentId));
  const canDeleteAgent = useAtomValue(serverEnvironment.deleteAgent.permissionAtom(environmentId));
  const openInEditor = useOpenInEditor({ reportFailure: true });
  const { copyToClipboard } = useCopyToClipboard();

  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
    resolve,
  );
  const threads = useVisibleThreadShells();
  const chats = agent === null ? null : agentChats(environmentId, agent, threads);
  const chatIds = new Set([
    ...(agent === null ? [] : [agent.threadId]),
    ...[...(chats?.active ?? []), ...(chats?.settled ?? [])].map((thread) => thread.id),
  ]);
  const boundTasks = (tasksQuery.data?.tasks ?? []).filter(
    (task) => task.threadId !== null && chatIds.has(task.threadId),
  );
  const supportsChats = agentsSupportChats(snapshot);

  const [tab, setTab] = useState<AgentProfileDialogTab>(initialTab);
  const [loadedState, setLoadedState] = useState<{
    readonly agentId: AgentId;
    readonly files: AgentFilesSnapshot | null;
    readonly error: string | null;
  } | null>(null);
  const [soulDraft, setSoulDraft] = useState("");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [reloadingDoc, setReloadingDoc] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);

  const [savedSettings, setSavedSettings] = useState(() => ({
    name: agent?.name ?? "",
    bio: agent?.bio ?? "",
    icon: agent?.icon ?? ("bot" as AgentIconId),
  }));
  const [nameDraft, setNameDraft] = useState(agent?.name ?? "");
  const [bioDraft, setBioDraft] = useState(agent?.bio ?? "");
  const [iconDraft, setIconDraft] = useState<AgentIconId>(agent?.icon ?? "bot");
  const [modelDraft, setModelDraft] = useState<ModelSelection | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [archiveThread, setArchiveThread] = useState(true);
  const [deleteFolder, setDeleteFolder] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const files = loadedState?.agentId === agentId ? loadedState.files : null;
  const loadingFiles = loadedState === null || loadedState.agentId !== agentId;
  const filesError = loadedState?.agentId === agentId ? loadedState.error : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SOUL.md and MEMORY.md from the server when opening or switching agents
  useEffect(() => {
    let cancelled = false;
    void readFiles({ environmentId, input: { agentId } }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const err = squashAtomCommandFailure(result);
        setLoadedState({
          agentId,
          files: null,
          error: err instanceof Error ? err.message : gt`Could not load agent files.`,
        });
        return;
      }
      setLoadedState({ agentId, files: result.value, error: null });
      setSoulDraft(result.value.soul.content);
      setMemoryDraft(result.value.memory.content);
    });
    return () => {
      cancelled = true;
    };
  }, [agentId, environmentId, gt, readFiles]);

  if (agent === null) {
    return (
      <Dialog open onOpenChange={(open) => !open && closeAgentDialog()}>
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Agent unavailable</T>
            </DialogTitle>
            <DialogDescription>
              <T>This agent is no longer available.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => closeAgentDialog()}>
              <T>Close</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    );
  }

  const effectiveSelection = modelDraft ?? agent.modelSelection;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    effectiveSelection.instanceId,
    effectiveSelection.model,
  );

  const soulDirty = files !== null && soulDraft !== files.soul.content;
  const memoryDirty = files !== null && memoryDraft !== files.memory.content;
  const activeDoc: AgentDocumentName = tab === "memory" ? MEMORY_DOC : SOUL_DOC;
  const activeDraft = tab === "memory" ? memoryDraft : soulDraft;
  const activeDirty = tab === "memory" ? memoryDirty : soulDirty;

  const handleReloadFiles = async (targetDoc: AgentDocumentName) => {
    setReloadingDoc(true);
    setLoadedState((current) =>
      current?.agentId === agent.id ? { ...current, error: null } : current,
    );
    const result = await readFiles({ environmentId, input: { agentId: agent.id } });
    setReloadingDoc(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setLoadedState({
        agentId: agent.id,
        files,
        error: err instanceof Error ? err.message : gt`Could not load agent files.`,
      });
      return;
    }
    const merged = mergeReloadedAgentFiles(files, result.value, targetDoc, {
      soul: soulDraft,
      memory: memoryDraft,
    });
    setLoadedState({ agentId: agent.id, files: merged.files, error: null });
    setSoulDraft(merged.soulDraft);
    setMemoryDraft(merged.memoryDraft);
  };

  const handleSaveDoc = async (docName: AgentDocumentName) => {
    setSavingDoc(true);
    setLoadedState((current) =>
      current?.agentId === agent.id ? { ...current, error: null } : current,
    );
    const content = docName === SOUL_DOC ? soulDraft : memoryDraft;
    const expectedContent =
      files === null ? undefined : docName === SOUL_DOC ? files.soul.content : files.memory.content;
    const result = await writeFile({
      environmentId,
      input: {
        agentId: agent.id,
        fileName: docName,
        content,
        ...(expectedContent !== undefined ? { expectedContent } : {}),
      },
    });
    setSavingDoc(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setLoadedState({
        agentId: agent.id,
        files,
        error: err instanceof Error ? err.message : gt`Could not save document.`,
      });
      return;
    }
    const merged = mergeSavedAgentFiles(files, result.value, docName, {
      soul: soulDraft,
      memory: memoryDraft,
    });
    setLoadedState({ agentId: agent.id, files: merged.files, error: null });
    setSoulDraft(merged.soulDraft);
    setMemoryDraft(merged.memoryDraft);
    toastManager.add({
      type: "success",
      title: gt`Saved ${{ file: docName }}`,
    });
  };

  const handleSaveSettings = async () => {
    const trimmed = nameDraft.trim();
    if (trimmed.length === 0) {
      setSettingsError(gt`Agent name cannot be empty.`);
      return;
    }
    setSavingSettings(true);
    setSettingsError(null);
    const nameChanged = trimmed !== savedSettings.name;
    const trimmedBio = bioDraft.trim();
    const bioChanged = trimmedBio !== savedSettings.bio;
    const iconChanged = iconDraft !== savedSettings.icon;
    const result = await updateAgent({
      environmentId,
      input: {
        agentId: agent.id,
        ...(nameChanged ? { name: trimmed } : {}),
        ...(bioChanged ? { bio: trimmedBio } : {}),
        ...(iconChanged ? { icon: iconDraft } : {}),
        ...(modelDraft !== null ? { modelSelection: modelDraft } : {}),
      },
    });
    setSavingSettings(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setSettingsError(err instanceof Error ? err.message : gt`Could not update agent.`);
      return;
    }
    setSavedSettings({
      name: result.value.agent.name,
      bio: result.value.agent.bio,
      icon: result.value.agent.icon,
    });
    setModelDraft(null);
    toastManager.add({
      type: "success",
      title: gt`Updated ${{ name: result.value.agent.name }}`,
    });
  };

  const effectiveDeleteFolder = canWriteFiles && deleteFolder;
  const effectiveArchiveThread = effectiveDeleteFolder || archiveThread;

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setDeleting(true);
    const result = await deleteAgent({
      environmentId,
      input: {
        agentId: agent.id,
        archiveThread: effectiveArchiveThread,
        deleteFolder: effectiveDeleteFolder,
      },
    });
    setDeleting(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setSettingsError(err instanceof Error ? err.message : gt`Could not delete agent.`);
      return;
    }
    closeAgentDialog();
    toastManager.add({
      type: "success",
      title: gt`Removed ${{ name: agent.name }}`,
    });
  };

  const busy = savingDoc || reloadingDoc || savingSettings || deleting;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) closeAgentDialog();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex min-w-0 items-center gap-2 pe-8">
              <AgentAvatar icon={agent.icon} size="md" />
              <span className="truncate">{agent.name}</span>
              <Badge size="sm" variant="secondary">
                {`@${agent.handle}`}
              </Badge>
            </span>
          </DialogTitle>
          <DialogDescription>
            <span className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 truncate font-mono text-xs">{agent.folderPath}</span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() =>
                  void openInEditor({
                    environmentId,
                    input: { cwd: agent.folderPath, editor: "file-manager" },
                  })
                }
              >
                <FolderOpenIcon className="size-3.5" />
                <T>Open folder</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  void copyToClipboard(agent.folderPath);
                  toastManager.add({ type: "success", title: gt`Copied folder path` });
                }}
              >
                <CopyIcon className="size-3.5" />
                <T>Copy path</T>
              </Button>
            </span>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="grid gap-4">
            <ToggleGroup
              variant="segmented"
              value={[tab]}
              onValueChange={(values) => {
                const next = values[0];
                if (
                  next === "soul" ||
                  next === "memory" ||
                  next === "items" ||
                  next === "settings"
                ) {
                  setTab(next);
                  setConfirmDelete(false);
                }
              }}
            >
              <Toggle value="soul">
                <FileTextIcon className="size-3.5" />
                <span>{SOUL_DOC}</span>
                {soulDirty ? <span className="size-1.5 rounded-full bg-primary" /> : null}
              </Toggle>
              <Toggle value="memory">
                <NotebookPenIcon className="size-3.5" />
                <span>{MEMORY_DOC}</span>
                {memoryDirty ? <span className="size-1.5 rounded-full bg-primary" /> : null}
              </Toggle>
              {supportsChats ? (
                <Toggle value="items">
                  <ListChecksIcon className="size-3.5" />
                  <T>Items</T>
                </Toggle>
              ) : null}
              <Toggle value="settings">
                <Settings2Icon className="size-3.5" />
                <T>Settings</T>
              </Toggle>
            </ToggleGroup>

            {tab === "soul" || tab === "memory" ? (
              <div className="grid gap-3">
                <p className="text-xs text-muted-foreground">
                  {tab === "soul" ? (
                    <T>
                      Defines this agent&apos;s identity, working style, and boundaries. Both you
                      and the agent can edit this file directly; it persists across provider and
                      model switches.
                    </T>
                  ) : (
                    <T>
                      Stores durable user preferences, context, and decisions learned across
                      conversations.
                    </T>
                  )}
                </p>

                {loadingFiles ? (
                  <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
                    <Spinner size="sm" />
                    <T>Loading local file…</T>
                  </div>
                ) : (
                  <Textarea
                    rows={14}
                    size="sm"
                    aria-label={activeDoc}
                    disabled={savingDoc || reloadingDoc || !canWriteFiles}
                    value={activeDraft}
                    onChange={(event) => {
                      if (tab === "memory") setMemoryDraft(event.target.value);
                      else setSoulDraft(event.target.value);
                    }}
                  />
                )}

                {filesError ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p role="alert" className="text-sm text-destructive">
                      {filesError}
                    </p>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={loadingFiles || reloadingDoc || savingDoc}
                      onClick={() => void handleReloadFiles(activeDoc)}
                    >
                      <T>Reload latest</T>
                    </Button>
                  </div>
                ) : null}

                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!activeDirty || savingDoc || reloadingDoc || !canWriteFiles}
                    onClick={() => {
                      if (!files) return;
                      if (tab === "memory") setMemoryDraft(files.memory.content);
                      else setSoulDraft(files.soul.content);
                    }}
                  >
                    <T>Revert</T>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      !activeDirty || savingDoc || reloadingDoc || loadingFiles || !canWriteFiles
                    }
                    onClick={() => void handleSaveDoc(activeDoc)}
                  >
                    {savingDoc ? <Spinner size="sm" /> : null}
                    {gt`Save ${{ file: activeDoc }}`}
                  </Button>
                </div>

                {tab === "memory" && supportsChats ? (
                  <AgentMemoryTidyUpPanel
                    environmentId={environmentId}
                    agent={agent}
                    tidyUp={snapshot.tidyUps?.find((tidyUp) => tidyUp.agentId === agent.id)}
                    tidied={files?.tidied ?? null}
                    memoryDirty={memoryDirty}
                    onMemoryChanged={() => void handleReloadFiles(MEMORY_DOC)}
                  />
                ) : null}
              </div>
            ) : tab === "items" ? (
              <AgentItemsPanel
                environmentId={environmentId}
                agent={agent}
                items={snapshot.items ?? []}
                chatIds={chatIds}
              />
            ) : (
              <div className="grid gap-5">
                <div className="grid gap-3">
                  <label className="grid gap-1.5 text-sm">
                    <span className="font-medium text-foreground">
                      <T>Name</T>
                    </span>
                    <Input
                      maxLength={60}
                      disabled={savingSettings || !canUpdateAgent}
                      value={nameDraft}
                      onChange={(event) => setNameDraft(event.target.value)}
                    />
                  </label>

                  <label className="grid gap-1.5 text-sm">
                    <span className="font-medium text-foreground">
                      <T>Role summary</T>
                    </span>
                    <Textarea
                      rows={2}
                      disabled={savingSettings || !canUpdateAgent}
                      value={bioDraft}
                      onChange={(event) => setBioDraft(event.target.value)}
                    />
                  </label>

                  <div className="grid gap-1.5 text-sm">
                    <span className="font-medium text-foreground">
                      <T>Icon</T>
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {AGENT_ICON_OPTIONS.map((option) => {
                        const selected = iconDraft === option.id;
                        return (
                          <Button
                            key={option.id}
                            type="button"
                            size="icon-sm"
                            variant={selected ? "secondary" : "outline"}
                            disabled={savingSettings || !canUpdateAgent}
                            aria-label={resolve(option.label)}
                            aria-pressed={selected}
                            onClick={() => setIconDraft(option.id)}
                          >
                            <AgentIconGlyph icon={option.id} className="size-4" />
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid gap-1.5 text-sm">
                    <span className="font-medium text-foreground">
                      <T>Default agent & model</T>
                    </span>
                    <div className="flex items-center gap-2">
                      <ProviderModelPicker
                        environmentId={environmentId}
                        activeInstanceId={effectiveSelection.instanceId}
                        model={effectiveSelection.model}
                        lockedProvider={null}
                        instanceEntries={instanceEntries}
                        modelOptionsByInstance={modelOptionsByInstance}
                        disabled={savingSettings || !canUpdateAgent}
                        onInstanceModelChange={(instanceId, model) =>
                          setModelDraft(pickModelSelection(effectiveSelection, instanceId, model))
                        }
                      />
                    </div>
                  </div>

                  {settingsError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {settingsError}
                    </p>
                  ) : null}

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingSettings || !canUpdateAgent || nameDraft.trim().length === 0}
                      onClick={() => void handleSaveSettings()}
                    >
                      {savingSettings ? <Spinner size="sm" /> : null}
                      <T>Save settings</T>
                    </Button>
                  </div>
                </div>

                <div className="grid gap-2.5 border-t pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      <CalendarClockIcon className="size-4 text-muted-foreground" />
                      <T>Scheduled tasks</T>
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        closeAgentDialog();
                        void navigate({ to: "/settings/scheduled-tasks" });
                      }}
                    >
                      <T>Manage in Settings</T>
                    </Button>
                  </div>
                  {boundTasks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>
                        No scheduled tasks yet. Ask this agent directly in chat to set up a
                        recurring check-in or report.
                      </T>
                    </p>
                  ) : (
                    <div className="grid gap-1.5">
                      {boundTasks.map((task) => (
                        <div
                          key={task.id}
                          className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-foreground">
                              {task.title}
                            </span>
                            <span className="block truncate text-muted-foreground">
                              {scheduleLabel(
                                task.schedule,
                                timestampFormat,
                                undefined,
                                task.nextRunAt,
                                resolve,
                              )}
                              {task.enabled && task.nextRunAt ? (
                                <>
                                  {" · "}
                                  <T>
                                    next <ScheduledRelativeLabel value={task.nextRunAt} />
                                  </T>
                                </>
                              ) : null}
                            </span>
                          </span>
                          <Badge size="sm" variant={task.enabled ? "secondary" : "outline"}>
                            {task.enabled ? gt`Active` : gt`Paused`}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid gap-3 border-t pt-4">
                  <span className="text-sm font-medium text-destructive">
                    <T>Remove agent</T>
                  </span>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox
                      checked={effectiveArchiveThread}
                      disabled={!canDeleteAgent || deleting || effectiveDeleteFolder}
                      onCheckedChange={(checked) => setArchiveThread(checked === true)}
                    />
                    <span>
                      {supportsChats ? (
                        <T>Archive all of its chats</T>
                      ) : (
                        <T>Archive home chat thread</T>
                      )}
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox
                      checked={effectiveDeleteFolder}
                      disabled={!canDeleteAgent || !canWriteFiles || deleting}
                      onCheckedChange={(checked) => {
                        const next = checked === true;
                        setDeleteFolder(next);
                        if (next) setArchiveThread(true);
                      }}
                    />
                    <span>
                      <T>Also delete local folder (SOUL.md and MEMORY.md)</T>
                    </span>
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    {confirmDelete ? (
                      <span className="text-xs text-destructive">
                        <T>Click again to confirm removing this agent.</T>
                      </span>
                    ) : (
                      <span />
                    )}
                    <div className="flex items-center gap-2">
                      {confirmDelete ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={deleting}
                          onClick={() => setConfirmDelete(false)}
                        >
                          <T>Cancel</T>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={!canDeleteAgent || deleting}
                        onClick={() => void handleDelete()}
                      >
                        {deleting ? <Spinner size="sm" /> : <Trash2Icon className="size-3.5" />}
                        {confirmDelete ? gt`Confirm removal` : gt`Remove agent`}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => closeAgentDialog()}
          >
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
