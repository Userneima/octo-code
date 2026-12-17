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
  type AgentProfile,
  type AgentReadFilesInput,
  type AgentsSnapshot,
  type AgentUpdateInput,
  type AgentUpdateResult,
  type AgentWriteFileInput,
  CommandId,
  MessageId,
  type ModelSelection,
  ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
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

export interface AgentServiceShape {
  readonly getSnapshot: Effect.Effect<AgentsSnapshot>;
  readonly subscribe: () => Stream.Stream<AgentsSnapshot>;
  readonly createAgent: (input: AgentCreateInput) => Effect.Effect<AgentCreateResult, AgentError>;
  readonly updateAgent: (input: AgentUpdateInput) => Effect.Effect<AgentUpdateResult, AgentError>;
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
        const launchCommandId = CommandId.make(`agent-create:${yield* nextUuid()}`);
        const launched = yield* threadLaunch
          .launch({
            commandId: launchCommandId,
            projectId,
            title: name,
            titleRenamed: true,
            modelSelection: input.modelSelection,
            runtimeMode,
            interactionMode: "default",
            workspaceStrategy: {
              type: "existing_worktree",
              worktreePath: folderPath,
            },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgentError({
                  reason: "orchestration",
                  message: errorMessage(cause, "Could not create the agent's home chat."),
                }),
            ),
          );
        createdThreadId = launched.threadId;
        const now = DateTime.formatIso(yield* DateTime.now);
        const draft: Omit<AgentProfile, "handle"> = {
          id: AgentId.make(`agent:${yield* nextUuid()}`),
          name,
          slug,
          bio: seed.resolvedBio,
          presetId,
          icon,
          projectId,
          threadId: launched.threadId,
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
      const existingOpt = yield* store.getAgent(input.agentId);
      if (Option.isNone(existingOpt)) {
        return yield* new AgentError({
          reason: "not_found",
          message: `Agent "${input.agentId}" was not found.`,
        });
      }
      const existing = existingOpt.value;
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
        updatedAt: now,
      }));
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
      const shell = yield* threads.getThreadShell(agent.threadId).pipe(
        Effect.mapError(
          (cause) =>
            new AgentError({
              reason: "orchestration",
              message: errorMessage(
                cause,
                "Could not inspect home chat status before removing this agent.",
              ),
            }),
        ),
      );
      if (shell !== null && shell.deletedAt === null) {
        if ((shouldArchive || shouldDeleteFolder) && shell.activeRunId !== null) {
          return yield* new AgentError({
            reason: "conflict",
            message: "Stop active runs in this agent's home chat before removing it.",
          });
        }
        if (shouldArchive && shell.archivedAt === null) {
          yield* threads
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make(`agent-archive:${yield* nextUuid()}`),
              threadId: agent.threadId,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgentError({
                    reason: "conflict",
                    message: errorMessage(
                      cause,
                      "Could not archive home chat; stop active tasks before removing this agent.",
                    ),
                  }),
              ),
            );
        }
      }
      if (shouldDeleteFolder) {
        yield* store.removeAgentFolder(agent.folderPath);
      }
      const removed = yield* store.removeAgent(input.agentId);
      if (Option.isNone(removed)) {
        return { deleted: false };
      }
      return { deleted: true };
    },
  );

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
    return yield* store.readAgentFiles(agentId);
  });
  const writeFile: AgentServiceShape["writeFile"] = Effect.fn("AgentService.writeFile")(
    function* (input) {
      return yield* store.writeAgentFile(input);
    },
  );

  return AgentService.of({
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    createAgent,
    updateAgent,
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
