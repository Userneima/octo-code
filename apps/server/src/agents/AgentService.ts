import {
  type AgentCreateInput,
  type AgentCreateResult,
  type AgentDeleteInput,
  type AgentDeleteResult,
  AgentError,
  type AgentFilesSnapshot,
  type AgentGroupDeleteInput,
  type AgentGroupDeleteResult,
  type AgentGroupDelivery,
  type AgentGroupPostMessageInput,
  type AgentGroupPostMessageResult,
  type AgentGroupUpsertInput,
  type AgentGroupUpsertResult,
  AgentId,
  type AgentItem,
  type AgentProfile,
  type AgentReadFilesInput,
  type AgentSaveItemInput,
  type AgentSaveItemResult,
  type AgentsSnapshot,
  type AgentStartChatInput,
  type AgentStartChatResult,
  type AgentTidyMemoryInput,
  type AgentTidyMemoryResult,
  type AgentUpdateInput,
  type AgentUpdateResult,
  type AgentWriteFileInput,
  CommandId,
  MessageId,
  type ModelSelection,
  ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { isAgentChat } from "@t3tools/shared/agentChats";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { localNow } from "../scheduling/LocalZone.ts";
import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import * as AgentItemsStore from "./AgentItemsStore.ts";
import * as AgentMemoryTidyUp from "./AgentMemoryTidyUp.ts";
import * as AgentRegistryStore from "./AgentRegistryStore.ts";
import { deriveUniqueAgentHandle, initialAgentDocuments } from "./AgentTemplates.ts";

const AGENTS_PROJECT_TITLE = "Agents";
const MAX_QUOTED_PROMPT_CHARS = 4_000;

function formatGroupPrompt(input: {
  readonly groupName: string;
  readonly text: string;
  readonly quotedAuthor: string | null;
  readonly quotedText: string | null;
  readonly recipientHandles: ReadonlyArray<string>;
  readonly broadcast: boolean;
}): string {
  const lines: Array<string> = [`[Group: ${input.groupName}]`];
  if (input.broadcast) {
    lines.push(
      `(Broadcast to all group members: ${input.recipientHandles.map((h) => `@${h}`).join(", ")})`,
    );
  } else if (input.recipientHandles.length > 1) {
    lines.push(`(Also addressed to: ${input.recipientHandles.map((h) => `@${h}`).join(", ")})`);
  }
  if (input.quotedText && input.quotedText.trim().length > 0) {
    const authorLabel = input.quotedAuthor?.trim() ? `${input.quotedAuthor.trim()}:` : null;
    const rawQuoted = input.quotedText.trim();
    const truncated = rawQuoted.length > MAX_QUOTED_PROMPT_CHARS;
    const body = truncated ? rawQuoted.slice(0, MAX_QUOTED_PROMPT_CHARS).trimEnd() : rawQuoted;
    if (authorLabel !== null) {
      lines.push(`> ${authorLabel}`);
    }
    for (const quotedLine of body.split(/\r?\n/)) {
      lines.push(`> ${quotedLine}`);
    }
    if (truncated) {
      lines.push("> [...truncated]");
    }
  }
  lines.push("", input.text.trim());
  return lines.join("\n");
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim().length > 0) return cause.message;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof cause.message === "string" &&
    cause.message.trim().length > 0
  ) {
    return cause.message;
  }
  return fallback;
}

interface ChatModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export interface AgentChatOpener {
  readonly threadId: ThreadId;
  readonly modes: ChatModes;
  /** Starts the chat's first turn. */
  readonly message?: string | undefined;
}

export interface AgentServiceShape {
  readonly getSnapshot: Effect.Effect<AgentsSnapshot>;
  readonly subscribe: () => Stream.Stream<AgentsSnapshot>;
  readonly createAgent: (input: AgentCreateInput) => Effect.Effect<AgentCreateResult, AgentError>;
  readonly updateAgent: (input: AgentUpdateInput) => Effect.Effect<AgentUpdateResult, AgentError>;
  /** The agent whose chat this thread is. */
  readonly agentOfThread: (threadId: ThreadId) => Effect.Effect<Option.Option<AgentProfile>>;
  readonly listItems: (agentId: AgentId) => Effect.Effect<ReadonlyArray<AgentItem>>;
  /** `opener` is the agent chat that asked for it, whose modes the new chat may not exceed. */
  readonly startChat: (
    input: AgentStartChatInput,
    opener?: AgentChatOpener,
  ) => Effect.Effect<AgentStartChatResult, AgentError>;
  /** `threadId` names the chat that saved the item, when one did. */
  readonly saveItem: (
    input: AgentSaveItemInput,
    threadId?: ThreadId,
  ) => Effect.Effect<AgentSaveItemResult, AgentError>;
  readonly tidyMemory: (
    input: AgentTidyMemoryInput,
  ) => Effect.Effect<AgentTidyMemoryResult, AgentError>;
  readonly deleteAgent: (input: AgentDeleteInput) => Effect.Effect<AgentDeleteResult, AgentError>;
  readonly readFiles: (input: AgentReadFilesInput) => Effect.Effect<AgentFilesSnapshot, AgentError>;
  readonly writeFile: (input: AgentWriteFileInput) => Effect.Effect<AgentFilesSnapshot, AgentError>;
  readonly upsertGroup: (
    input: AgentGroupUpsertInput,
  ) => Effect.Effect<AgentGroupUpsertResult, AgentError>;
  readonly deleteGroup: (
    input: AgentGroupDeleteInput,
  ) => Effect.Effect<AgentGroupDeleteResult, AgentError>;
  readonly postGroupMessage: (
    input: AgentGroupPostMessageInput,
  ) => Effect.Effect<AgentGroupPostMessageResult, AgentError>;
  readonly syncThreadModelSelection: (
    threadId: ThreadId,
    modelSelection: ModelSelection,
  ) => Effect.Effect<void>;
}

export class AgentService extends Context.Service<AgentService, AgentServiceShape>()(
  "t3/agents/AgentService",
) {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* AgentRegistryStore.AgentRegistryStore;
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const itemsStore = yield* AgentItemsStore.AgentItemsStore;
  const memoryTidyUp = yield* AgentMemoryTidyUp.AgentMemoryTidyUp;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  // Two requests for a fresh Home Chat would otherwise each retire the other's.
  const homeChatLock = yield* Semaphore.make(1);
  const serverSettingsService = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);

  const nextUuid = () =>
    random.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new AgentError({
            reason: "io",
            message: errorMessage(cause, "Could not generate random identifier."),
          }),
      ),
    );

  const requireAgent = (agentId: AgentId) =>
    store.getAgent(agentId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new AgentError({ reason: "not_found", message: `Agent "${agentId}" was not found.` }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const launchChat = Effect.fn("AgentService.launchChat")(function* (input: {
    readonly commandPrefix: string;
    readonly agent: Pick<
      AgentProfile,
      "projectId" | "folderPath" | "modelSelection" | "runtimeMode"
    >;
    readonly title: string;
    /** False lets the chat's first message name it. */
    readonly titleRenamed: boolean;
    readonly modes?: ChatModes | undefined;
  }) {
    const { agent } = input;
    const launched = yield* threadLaunch
      .launch({
        commandId: CommandId.make(`${input.commandPrefix}:${yield* nextUuid()}`),
        projectId: agent.projectId,
        title: input.title,
        ...(input.titleRenamed ? { titleRenamed: true } : {}),
        modelSelection: agent.modelSelection,
        runtimeMode: input.modes?.runtimeMode ?? agent.runtimeMode,
        interactionMode: input.modes?.interactionMode ?? "default",
        workspaceStrategy: { type: "existing_worktree", worktreePath: agent.folderPath },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgentError({
              reason: "orchestration",
              message: errorMessage(cause, "Could not create the agent's chat."),
            }),
        ),
      );
    return launched.threadId;
  });

  const ensureAgentsProject = Effect.fn("AgentService.ensureAgentsProject")(function* () {
    const workspaceRoot = config.agentsDir;
    const allowedRoot = yield* store.assertManagedRoot({ allowMissing: true });
    yield* fs.makeDirectory(allowedRoot, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new AgentError({
            reason: "io",
            message: errorMessage(cause, "Could not create managed agents directory."),
          }),
      ),
    );
    yield* store.assertManagedRoot();
    const existing = yield* projects.getByWorkspaceRoot(workspaceRoot).pipe(
      Effect.mapError(
        (cause) =>
          new AgentError({
            reason: "orchestration",
            message: errorMessage(cause, "Could not look up managed agents project."),
          }),
      ),
    );
    if (Option.isSome(existing) && existing.value.deletedAt === null) {
      return existing.value.id;
    }
    const id = ProjectId.make(yield* nextUuid());
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`agents-project:${id}`),
        projectId: id,
        title: AGENTS_PROJECT_TITLE,
        workspaceRoot,
      })
      .pipe(
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({
              project: { id: conflict.conflictingProjectId },
              created: false,
            }),
        }),
        Effect.mapError(
          (cause) =>
            new AgentError({
              reason: "orchestration",
              message: errorMessage(cause, "Could not initialize managed agents project."),
            }),
        ),
      );
    if (bootstrapped.created) {
      yield* projects
        .update({
          commandId: CommandId.make(`agents-project-icon:${id}`),
          projectId: bootstrapped.project.id,
          projectIcon: { kind: "lucide", name: "bot", color: "purple" },
        })
        .pipe(Effect.ignore);
    }
    return bootstrapped.project.id;
  });

  const createAgent: AgentServiceShape["createAgent"] = Effect.fn("AgentService.createAgent")(
    function* (input) {
      const name = input.name.trim();
      if (name.length === 0) {
        return yield* new AgentError({ reason: "invalid", message: "Agent name cannot be empty." });
      }
      const presetId = input.presetId ?? null;
      const runtimeMode =
        input.runtimeMode ??
        (Option.isSome(serverSettingsService)
          ? yield* serverSettingsService.value.getSettings.pipe(
              Effect.map((settings) => settings.defaultRuntimeMode),
              Effect.orElseSucceed(() => "approval-required" as const),
            )
          : ("approval-required" as const));
      const seed = initialAgentDocuments({
        name,
        bio: input.bio ?? "",
        presetId,
      });
      const icon = input.icon ?? seed.defaultIcon;
      const projectId = yield* ensureAgentsProject();
      const { slug, folderPath } = yield* store.claimAgentFolder({ name, presetId });
      let createdThreadId: ThreadId | null = null;
      const cleanupOnFailure = Effect.gen(function* () {
        if (createdThreadId !== null) {
          const rollbackUuid = yield* nextUuid().pipe(Effect.orElseSucceed(() => createdThreadId!));
          yield* threads
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make(`agent-create-rollback:${rollbackUuid}`),
              threadId: createdThreadId,
            })
            .pipe(Effect.ignore);
        }
        yield* store.removeAgentFolder(folderPath).pipe(Effect.ignore);
      });
      return yield* Effect.gen(function* () {
        yield* store.scaffoldAgentFiles({
          folderPath,
          soul: seed.soul,
          memory: seed.memory,
        });
        const threadId = yield* launchChat({
          commandPrefix: "agent-create",
          agent: { projectId, folderPath, modelSelection: input.modelSelection, runtimeMode },
          title: name,
          titleRenamed: true,
        });
        createdThreadId = threadId;
        const now = DateTime.formatIso(yield* DateTime.now);
        const draft: Omit<AgentProfile, "handle"> = {
          id: AgentId.make(`agent:${yield* nextUuid()}`),
          name,
          slug,
          bio: seed.resolvedBio,
          presetId,
          icon,
          projectId,
          threadId,
          folderPath,
          modelSelection: input.modelSelection,
          runtimeMode,
          onboardingPending: seed.onboardingPending,
          createdAt: now,
          updatedAt: now,
        };
        const saved = yield* store.addAgent(draft);
        return { agent: saved };
      }).pipe(Effect.tapError(() => cleanupOnFailure));
    },
  );

  const updateAgent: AgentServiceShape["updateAgent"] = Effect.fn("AgentService.updateAgent")(
    function* (input) {
      const existing = yield* requireAgent(input.agentId);
      const nextName = input.name === undefined ? existing.name : input.name.trim();
      if (nextName.length === 0) {
        return yield* new AgentError({ reason: "invalid", message: "Agent name cannot be empty." });
      }
      if (
        input.modelSelection !== undefined &&
        !modelSelectionsEqual(existing.modelSelection, input.modelSelection)
      ) {
        yield* threads
          .dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`agent-model:${yield* nextUuid()}`),
            threadId: existing.threadId,
            modelSelection: input.modelSelection,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgentError({
                  reason: "orchestration",
                  message: errorMessage(cause, "Could not update home chat model."),
                }),
            ),
          );
      }
      if (input.runtimeMode !== undefined && input.runtimeMode !== existing.runtimeMode) {
        yield* threads
          .dispatch({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make(`agent-runtime-mode:${yield* nextUuid()}`),
            threadId: existing.threadId,
            runtimeMode: input.runtimeMode,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgentError({
                  reason: "orchestration",
                  message: errorMessage(cause, "Could not update home chat runtime mode."),
                }),
            ),
          );
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const updated = yield* store.updateAgent(existing.id, (current, otherHandles) => ({
        ...current,
        name: nextName,
        handle:
          nextName !== current.name
            ? deriveUniqueAgentHandle(nextName, otherHandles)
            : current.handle,
        bio: input.bio === undefined ? current.bio : input.bio.trim(),
        icon: input.icon ?? current.icon,
        modelSelection: input.modelSelection ?? current.modelSelection,
        runtimeMode: input.runtimeMode ?? current.runtimeMode,
        onboardingPending: input.onboardingPending ?? current.onboardingPending,
        ...(input.memoryTidyUp === undefined ? {} : { memoryTidyUp: input.memoryTidyUp }),
        updatedAt: now,
      }));
      if (existing.memoryTidyUp === "off" && updated.memoryTidyUp !== "off") {
        yield* memoryTidyUp
          .clearFailures(existing.id)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not clear an agent's failed tidy-ups", { cause }),
            ),
          );
      }
      if (nextName !== existing.name) {
        yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`agent-rename:${yield* nextUuid()}`),
            threadId: existing.threadId,
            title: nextName,
          })
          .pipe(Effect.ignore);
      }
      return { agent: updated };
    },
    // A fresh Home Chat in between would leave these changes on the old one.
    homeChatLock.withPermits(1),
  );

  const deleteAgent: AgentServiceShape["deleteAgent"] = Effect.fn("AgentService.deleteAgent")(
    function* (input) {
      const shouldArchive = input.archiveThread !== false;
      const shouldDeleteFolder = input.deleteFolder === true;
      if (shouldDeleteFolder && !shouldArchive) {
        return yield* new AgentError({
          reason: "invalid",
          message: "Home chat must be archived before deleting the agent folder.",
        });
      }
      const existingOpt = yield* store.getAgent(input.agentId);
      if (Option.isNone(existingOpt)) {
        return { deleted: false };
      }
      const agent = existingOpt.value;
      if (shouldArchive) {
        const chats = yield* threads
          .getShellSnapshot({ projectId: agent.projectId, worktreePath: agent.folderPath })
          .pipe(
            Effect.map((snapshot) => snapshot.threads.filter((shell) => shell.deletedAt === null)),
            Effect.mapError(
              (cause) =>
                new AgentError({
                  reason: "orchestration",
                  message: errorMessage(cause, "Could not read this agent's chats."),
                }),
            ),
          );
        const running = chats.find((shell) => shell.activeRunId !== null);
        if (running !== undefined) {
          return yield* new AgentError({
            reason: "conflict",
            message: `Stop active runs in "${running.title}" before removing this agent.`,
          });
        }
        yield* Effect.forEach(
          chats.filter((shell) => shell.archivedAt === null && isAgentChat(agent, shell)),
          (shell) =>
            nextUuid().pipe(
              Effect.flatMap((uuid) =>
                threads.dispatch({
                  type: "thread.archive",
                  commandId: CommandId.make(`agent-archive:${uuid}`),
                  threadId: shell.id,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new AgentError({
                    reason: "conflict",
                    message: errorMessage(cause, `Could not archive "${shell.title}".`),
                  }),
              ),
            ),
          { discard: true },
        );
      }
      if (shouldDeleteFolder) {
        yield* store.removeAgentFolder(agent.folderPath);
      }
      const removed = yield* store.removeAgent(input.agentId);
      if (Option.isNone(removed)) {
        return { deleted: false };
      }
      yield* Effect.all([
        itemsStore.removeAgent(input.agentId),
        memoryTidyUp.removeAgent(input.agentId),
      ]).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("A removed agent left items or tidy-up records behind", { cause }),
        ),
      );
      return { deleted: true };
    },
  );

  const startHomeChat = Effect.fn("AgentService.startHomeChat")(function* (
    agent: AgentProfile,
    modes: ChatModes | undefined,
  ) {
    // The agent's schedules move to the new Home Chat, so it cannot run with less access.
    if (
      modes !== undefined &&
      (modes.interactionMode === "plan" ||
        runtimeModeRank(modes.runtimeMode) < runtimeModeRank(agent.runtimeMode))
    ) {
      return yield* new AgentError({
        reason: "invalid",
        message:
          "This chat has less access than the agent's Home Chat, so it cannot replace it. The user can start a fresh one from the agent's menu.",
      });
    }
    const previous = yield* threads
      .getThreadShell(agent.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    // An unused Home Chat is already fresh.
    if (
      previous !== null &&
      previous.deletedAt === null &&
      previous.archivedAt === null &&
      previous.latestRunId === null &&
      previous.latestUserMessageAt === null &&
      (modes === undefined ||
        runtimeModeRank(previous.runtimeMode) <= runtimeModeRank(modes.runtimeMode))
    ) {
      return { agent, threadId: agent.threadId };
    }
    const threadId = yield* launchChat({
      commandPrefix: "agent-home",
      agent,
      title: agent.name,
      titleRenamed: true,
    });
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const updated = yield* store
      .updateAgent(agent.id, (current) => ({ ...current, threadId, updatedAt }))
      .pipe(
        Effect.tapError(() =>
          threads
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make(`agent-home-rollback:${threadId}`),
              threadId,
            })
            .pipe(Effect.ignore),
        ),
      );
    // The new Home Chat is in place, so what follows must not report the request as failed.
    yield* scheduledTasks.rebindThreadTasks({ from: agent.threadId, to: threadId }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not move an agent's schedules to its new Home Chat", {
          agentId: agent.id,
          cause,
        }),
      ),
    );
    // A title the user gave it stays.
    if (previous !== null && previous.deletedAt === null && previous.title === agent.name) {
      const now = yield* localNow;
      const two = (value: number) => String(value).padStart(2, "0");
      const { hour, minute } = DateTime.toParts(now);
      const day = `${DateTime.formatIsoDate(now)} ${two(hour)}:${two(minute)}`;
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`agent-home-retire:${threadId}`),
          threadId: agent.threadId,
          title: `${agent.name} · ${day}`,
        })
        .pipe(Effect.ignore);
    }
    return { agent: updated, threadId };
  });

  const openChat = Effect.fn("AgentService.openChat")(function* (
    input: AgentStartChatInput,
    modes: ChatModes | undefined,
  ) {
    if (input.kind === "home") {
      return yield* requireAgent(input.agentId).pipe(
        Effect.flatMap((agent) => startHomeChat(agent, modes)),
        homeChatLock.withPermits(1),
      );
    }
    const agent = yield* requireAgent(input.agentId);
    const threadId = yield* launchChat({
      commandPrefix: "agent-chat",
      agent,
      title: input.title ?? "New thread",
      titleRenamed: input.title !== undefined,
      modes,
    });
    return { agent, threadId };
  });

  const startChat: AgentServiceShape["startChat"] = Effect.fn("AgentService.startChat")(
    function* (input, opener) {
      const chat = yield* openChat(input, opener?.modes);
      if (opener?.message === undefined) return chat;
      const uuid = yield* nextUuid();
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`agent-chat-first:${uuid}`),
          messageId: MessageId.make(`agent-chat-first:${uuid}`),
          threadId: chat.threadId,
          text: opener.message,
          titleSeed: input.title ?? opener.message.slice(0, 80).trim(),
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          senderThreadId: opener.threadId,
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgentError({
                reason: "orchestration",
                message: `The chat is open (${chat.threadId}), but its first message was not sent: ${errorMessage(cause, "unknown error")}`,
              }),
          ),
        );
      return chat;
    },
  );

  const agentOfThread: AgentServiceShape["agentOfThread"] = Effect.fn("AgentService.agentOfThread")(
    function* (threadId) {
      const { agents } = yield* store.getSnapshot;
      if (agents.length === 0) return Option.none();
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
      return shell === null
        ? Option.none()
        : Option.fromUndefinedOr(agents.find((agent) => isAgentChat(agent, shell)));
    },
  );

  const saveItem: AgentServiceShape["saveItem"] = Effect.fn("AgentService.saveItem")(
    function* (input, threadId) {
      yield* requireAgent(input.agentId);
      return { item: yield* itemsStore.save({ ...input, threadId: threadId ?? null }) };
    },
  );

  const tidyMemory: AgentServiceShape["tidyMemory"] = Effect.fn("AgentService.tidyMemory")(
    function* ({ agentId, action }) {
      const agent = yield* requireAgent(agentId);
      const changedLines = yield* action === "run"
        ? memoryTidyUp.run(agent)
        : memoryTidyUp.undo(agent);
      return { changedLines };
    },
  );

  const getSnapshot: AgentServiceShape["getSnapshot"] = Effect.all([
    store.getSnapshot,
    itemsStore.snapshot,
    memoryTidyUp.snapshot,
  ]).pipe(Effect.map(([registry, items, tidyUps]) => ({ ...registry, items, tidyUps })));

  const upsertGroup: AgentServiceShape["upsertGroup"] = Effect.fn("AgentService.upsertGroup")(
    function* (input) {
      const name = input.name.trim();
      if (name.length === 0) {
        return yield* new AgentError({ reason: "invalid", message: "Group name cannot be empty." });
      }
      const saved = yield* store.upsertGroup({
        ...(input.id !== undefined ? { id: input.id } : {}),
        name,
        memberIds: input.memberIds,
        ...(input.expectedName !== undefined ? { expectedName: input.expectedName } : {}),
        ...(input.expectedMemberIds !== undefined
          ? { expectedMemberIds: input.expectedMemberIds }
          : {}),
      });
      return { group: saved };
    },
  );

  const deleteGroup: AgentServiceShape["deleteGroup"] = Effect.fn("AgentService.deleteGroup")(
    function* (input) {
      const deleted = yield* store.removeGroup(input.groupId);
      return { deleted };
    },
  );

  const postGroupMessage: AgentServiceShape["postGroupMessage"] = Effect.fn(
    "AgentService.postGroupMessage",
  )(function* (input) {
    const text = input.text.trim();
    if (text.length === 0) {
      return yield* new AgentError({ reason: "invalid", message: "Message text cannot be empty." });
    }
    const broadcast = input.broadcast === true;
    const quotedAuthor = input.quotedAuthor ?? null;
    const quotedText = input.quotedText ?? null;
    // Reserve & persist the group post BEFORE dispatching any turns so a storage error never causes duplicate dispatches on retry.
    const reserved = yield* store.reserveGroupPost({
      groupId: input.groupId,
      text,
      broadcast,
      replyToPostId: input.replyToPostId ?? null,
      quotedAuthor,
      quotedText,
      targetAgentIds: input.targetAgentIds,
      ...(input.clientPostId !== undefined ? { clientPostId: input.clientPostId } : {}),
    });
    if (reserved.alreadyExists) {
      return { post: reserved.post };
    }
    const formattedPrompt = formatGroupPrompt({
      groupName: reserved.group.name,
      text,
      quotedAuthor,
      quotedText,
      recipientHandles: reserved.targets.map((agent) => agent.handle),
      broadcast,
    });

    const deliveries = yield* Effect.forEach(
      reserved.targets,
      (agent): Effect.Effect<AgentGroupDelivery> =>
        store.withGroupDispatchGate(
          Effect.gen(function* () {
            const currentGroup = yield* store.getGroup(reserved.group.id);
            if (Option.isNone(currentGroup) || !currentGroup.value.memberIds.includes(agent.id)) {
              return {
                agentId: agent.id,
                agentName: agent.name,
                agentHandle: agent.handle,
                threadId: agent.threadId,
                status: "missing" as const,
                detail: "Agent is no longer a member of this group.",
                dispatchedMessageId: null,
              };
            }
            const shell = yield* threads
              .getThreadShell(agent.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
              return {
                agentId: agent.id,
                agentName: agent.name,
                agentHandle: agent.handle,
                threadId: agent.threadId,
                status: "missing" as const,
                detail: "Home chat thread is unavailable.",
                dispatchedMessageId: null,
              };
            }
            if (shell.activeRunId !== null) {
              return {
                agentId: agent.id,
                agentName: agent.name,
                agentHandle: agent.handle,
                threadId: agent.threadId,
                status: "busy" as const,
                detail: "Agent is currently busy with another turn.",
                dispatchedMessageId: null,
              };
            }
            const messageId = MessageId.make(`group-msg:${reserved.post.id}:${agent.id}`);
            const commandId = CommandId.make(`agent-group-post:${reserved.post.id}:${agent.id}`);
            const dispatched = yield* threads
              .dispatch({
                type: "message.dispatch",
                commandId,
                threadId: agent.threadId,
                messageId,
                text: formattedPrompt,
                attachments: [],
                modelSelection: shell.modelSelection,
                dispatchMode: { type: "start_immediately" },
                createdBy: "user",
                creationSource: "web",
              })
              .pipe(
                Effect.as({ ok: true as const, messageId }),
                Effect.catch((cause) =>
                  Effect.succeed({
                    ok: false as const,
                    detail: errorMessage(cause, "Could not send message to agent."),
                  }),
                ),
              );
            if (!dispatched.ok) {
              return {
                agentId: agent.id,
                agentName: agent.name,
                agentHandle: agent.handle,
                threadId: agent.threadId,
                status: "failed" as const,
                detail: dispatched.detail,
                dispatchedMessageId: null,
              };
            }
            return {
              agentId: agent.id,
              agentName: agent.name,
              agentHandle: agent.handle,
              threadId: agent.threadId,
              status: "sent" as const,
              detail: null,
              dispatchedMessageId: dispatched.messageId,
            };
          }),
        ),
      { concurrency: 1 },
    );

    const finalized = yield* store.finalizeGroupPostDeliveries({
      groupId: reserved.group.id,
      postId: reserved.post.id,
      deliveries,
    });
    return { post: finalized };
  });

  const readFiles: AgentServiceShape["readFiles"] = Effect.fn("AgentService.readFiles")(function* ({
    agentId,
  }) {
    const files = yield* store.readAgentFiles(agentId);
    return { ...files, tidied: yield* memoryTidyUp.lastMoved(agentId) };
  });
  const writeFile: AgentServiceShape["writeFile"] = Effect.fn("AgentService.writeFile")(
    function* (input) {
      const files = yield* store.writeAgentFile(input);
      return { ...files, tidied: yield* memoryTidyUp.lastMoved(input.agentId) };
    },
  );

  return AgentService.of({
    getSnapshot,
    subscribe: () =>
      Stream.mergeAll(
        [store.subscribe().pipe(Stream.as(undefined)), itemsStore.changes, memoryTidyUp.changes],
        { concurrency: "unbounded" },
      ).pipe(Stream.mapEffect(() => getSnapshot)),
    createAgent,
    updateAgent,
    agentOfThread,
    listItems: itemsStore.list,
    startChat,
    saveItem,
    tidyMemory,
    deleteAgent,
    readFiles,
    writeFile,
    upsertGroup,
    deleteGroup,
    postGroupMessage,
    syncThreadModelSelection: store.syncThreadModelSelection,
  });
});

export const layer = Layer.effect(AgentService, make);
