import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type AgentGroupId,
  AgentGroupPostId,
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as AgentChatContext from "./AgentChatContext.ts";
import * as AgentItemsStore from "./AgentItemsStore.ts";
import * as AgentMemoryTidyUp from "./AgentMemoryTidyUp.ts";
import * as AgentRegistryStore from "./AgentRegistryStore.ts";
import * as AgentService from "./AgentService.ts";
import * as AgentTurnContext from "./AgentTurnContext.ts";

const DEFAULT_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

const ALT_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};

const TEXT_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4-mini",
};

interface HarnessRecorders {
  /** Each chat's messages: the owner's unless `from` says otherwise. */
  readonly chats: Map<
    ThreadId,
    Array<{
      readonly at: DateTime.Utc;
      readonly text: string;
      readonly from?: "reply" | "subagent";
      readonly run?: string;
    }>
  >;
  readonly reboundSchedules: Array<{ readonly from: ThreadId; readonly to: ThreadId }>;
  readonly tidyUpPrompts: Array<string>;
  readonly tidyUpModels: Array<ModelSelection>;
  /** The scheduler's due work. */
  tick: Effect.Effect<void>;
  readonly bootstrappedProjects: Array<{
    readonly projectId: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  }>;
  readonly launchedThreads: Array<ThreadLaunchService.ThreadLaunchInput>;
  readonly dispatchedCommands: Array<OrchestrationV2ServerCommand>;
  readonly busyThreadIds: Set<ThreadId>;
  readonly archivedThreadIds: Set<ThreadId>;
  readonly deletedThreadIds: Set<ThreadId>;
  readonly failingArchiveThreadIds: Set<ThreadId>;
  readonly failingModelSetThreadIds: Set<ThreadId>;
  readonly failingShellReadThreadIds: Set<ThreadId>;
  readonly failArchiveMessage: string;
}

const agentFolder = (input: ThreadLaunchService.ThreadLaunchInput | undefined) =>
  input?.workspaceStrategy?.type === "existing_worktree"
    ? input.workspaceStrategy.worktreePath
    : null;

function makeHarness(
  baseDir?: string,
  options?: {
    readonly defaultRuntimeMode?: RuntimeMode;
    readonly tidyUp?: (prompt: string) => ReadonlyArray<TextGeneration.AgentMemoryTidyUpOperation>;
  },
) {
  const recorders: HarnessRecorders = {
    chats: new Map(),
    reboundSchedules: [],
    tidyUpPrompts: [],
    tidyUpModels: [],
    tick: Effect.void,
    bootstrappedProjects: [],
    launchedThreads: [],
    dispatchedCommands: [],
    busyThreadIds: new Set(),
    archivedThreadIds: new Set(),
    deletedThreadIds: new Set(),
    failingArchiveThreadIds: new Set(),
    failingModelSetThreadIds: new Set(),
    failingShellReadThreadIds: new Set(),
    failArchiveMessage: "Cannot archive thread with active subtasks.",
  };

  let nextThreadSeq = 1;
  const projectByRoot = new Map<string, ProjectId>();
  const threadModelById = new Map<ThreadId, ModelSelection>();
  const threadById = new Map<ThreadId, ThreadLaunchService.ThreadLaunchInput>();
  const titles = new Map<ThreadId, string>();
  const shellOf = (threadId: ThreadId) =>
    ({
      id: threadId,
      title: titles.get(threadId) ?? threadById.get(threadId)?.title ?? "Chat",
      projectId: threadById.get(threadId)?.projectId,
      worktreePath: agentFolder(threadById.get(threadId)),
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      deletedAt: null,
      archivedAt: recorders.archivedThreadIds.has(threadId)
        ? DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")
        : null,
      runtimeMode: threadById.get(threadId)?.runtimeMode,
      interactionMode: threadById.get(threadId)?.interactionMode,
      latestRunId: recorders.chats.has(threadId) ? RunId.make(`run:${threadId}`) : null,
      latestUserMessageAt: recorders.chats.get(threadId)?.at(-1)?.at ?? null,
      latestVisibleMessage: null,
      activeRunId: recorders.busyThreadIds.has(threadId) ? RunId.make("run:busy") : null,
      modelSelection: threadModelById.get(threadId) ?? DEFAULT_MODEL,
      updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
    }) as unknown as OrchestrationV2ThreadShell;

  const projectLayer = Layer.mock(ProjectService.ProjectService)({
    getByWorkspaceRoot: (workspaceRoot) => {
      const id = projectByRoot.get(workspaceRoot);
      if (!id) return Effect.succeedNone;
      return Effect.succeedSome({
        id,
        title: "Agents",
        workspaceRoot,
        defaultModelSelection: null,
        defaultThreadEnvMode: null,
        hasCustomTitle: false,
        autoPull: false,
        faviconPath: null,
        projectIcon: null,
        scripts: [],
        trackedFolders: [],
        pinnedAt: null,
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
      } as never);
    },
    bootstrap: (input) => {
      projectByRoot.set(input.workspaceRoot, input.projectId);
      recorders.bootstrappedProjects.push({
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
      });
      return Effect.succeed({
        project: { id: input.projectId },
        created: true,
      } as never);
    },
    update: () => Effect.succeed({} as never),
  });

  const threadLaunchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: (input) => {
      const threadId = ThreadId.make(`thread-agent-${nextThreadSeq++}`);
      recorders.launchedThreads.push(input);
      threadModelById.set(threadId, input.modelSelection);
      threadById.set(threadId, input);
      return Effect.succeed({ threadId } as never);
    },
  });

  const threadManagementLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: (command) => {
      if (
        command.type === "thread.archive" &&
        recorders.failingArchiveThreadIds.has(command.threadId)
      ) {
        return Effect.fail(new Error(recorders.failArchiveMessage) as never);
      }
      if (
        command.type === "thread.model-selection.set" &&
        recorders.failingModelSetThreadIds.has(command.threadId)
      ) {
        return Effect.fail(new Error("Home chat rejected model change.") as never);
      }
      recorders.dispatchedCommands.push(command);
      if (command.type === "thread.model-selection.set") {
        threadModelById.set(command.threadId, command.modelSelection);
      }
      if (command.type === "thread.metadata.update" && command.title !== undefined) {
        titles.set(command.threadId, command.title);
      }
      if (command.type === "thread.archive") {
        recorders.archivedThreadIds.add(command.threadId);
      }
      return Effect.succeed({} as never);
    },
    getShellSnapshot: (options) =>
      [...recorders.failingShellReadThreadIds].some(
        (threadId) => agentFolder(threadById.get(threadId)) === options?.worktreePath,
      )
        ? Effect.fail(new Error("Threads unavailable.") as never)
        : Effect.succeed({
            threads: [...threadById.keys()]
              .filter((threadId) => !recorders.archivedThreadIds.has(threadId))
              .map(shellOf)
              .filter((shell) => shell.worktreePath === options?.worktreePath),
          } as never),
    getThreadRecords: ((threadId: ThreadId) =>
      Effect.succeed({
        messages: (recorders.chats.get(threadId) ?? []).map(({ at, text, from, run }) => ({
          role: from === "reply" ? "assistant" : "user",
          createdBy: from === undefined ? "user" : "agent",
          runId: RunId.make(run ?? `run:${threadId}`),
          streaming: false,
          text,
          createdAt: at,
        })),
      })) as never,
    getThreadShell: (threadId) => {
      if (recorders.failingShellReadThreadIds.has(threadId)) {
        return Effect.fail(new Error("Thread shell unavailable.") as never);
      }
      if (recorders.deletedThreadIds.has(threadId)) {
        return Effect.succeed(null);
      }
      return Effect.succeed(shellOf(threadId));
    },
  });

  const configLayer = ServerConfig.layerTest(
    process.cwd(),
    baseDir ?? { prefix: "t3-agent-service-" },
  ).pipe(Layer.provide(NodeServices.layer));

  const storeLayer = AgentRegistryStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(NodeCrypto.layer),
  );

  const settingsLayer =
    options?.defaultRuntimeMode === undefined
      ? Layer.empty
      : Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            defaultRuntimeMode: options.defaultRuntimeMode,
          }),
        });

  const tidyUpSettingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: TEXT_MODEL,
    }),
  });

  const agentStoresLayer = AgentItemsStore.layer.pipe(Layer.provideMerge(storeLayer));
  const tidyUpLayer = AgentMemoryTidyUp.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        tidyUpSettingsLayer,
        Layer.mock(TextGeneration.TextGeneration)({
          generateAgentMemoryTidyUp: (input) =>
            Effect.sync(() => {
              recorders.tidyUpPrompts.push(input.prompt);
              recorders.tidyUpModels.push(input.modelSelection);
              return { operations: options?.tidyUp?.(input.prompt) ?? [] };
            }),
        }),
        Layer.mock(Scheduler.Scheduler)({
          register: (_name, runDueWork) =>
            Effect.context<never>().pipe(
              Effect.map((context) => {
                recorders.tick = runDueWork.pipe(
                  Effect.provideContext(context as never),
                  Effect.orDie,
                ) as Effect.Effect<void>;
              }),
            ) as never,
        }),
      ),
    ),
  );

  const serviceLayer = AgentService.layer.pipe(
    Layer.provideMerge(tidyUpLayer),
    Layer.provideMerge(
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({
        rebindThreadTasks: (input) =>
          Effect.sync(() => void recorders.reboundSchedules.push(input)),
      }),
    ),
    Layer.provideMerge(agentStoresLayer),
    Layer.provideMerge(projectLayer),
    Layer.provideMerge(threadLaunchLayer),
    Layer.provideMerge(threadManagementLayer),
    Layer.provideMerge(settingsLayer),
  );

  const chatLayer = AgentChatContext.layer.pipe(
    Layer.provide(
      Layer.effect(
        ProjectionStore.ProjectionStoreV2,
        Effect.map(
          ThreadManagementService.ThreadManagementService,
          (threads) => ({ getShellSnapshot: threads.getShellSnapshot }) as never,
        ),
      ),
    ),
    Layer.provideMerge(serviceLayer),
  );

  return { recorders, serviceLayer, storeLayer, chatLayer, shellOf };
}

describe("AgentService & AgentRegistryStore", () => {
  it.effect(
    "creates preset and scratch agents with isolated folders, SOUL/MEMORY files, and unique handles",
    () => {
      const { recorders, serviceLayer } = makeHarness();
      return Effect.gen(function* () {
        const agents = yield* AgentService.AgentService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const first = yield* agents.createAgent({
          name: "Research Analyst",
          presetId: "research-analyst",
          modelSelection: DEFAULT_MODEL,
        });
        const duplicate = yield* agents.createAgent({
          name: "Research Analyst",
          presetId: "research-analyst",
          modelSelection: DEFAULT_MODEL,
        });
        const scratch = yield* agents.createAgent({
          name: "My Helper",
          modelSelection: ALT_MODEL,
        });

        expect(recorders.bootstrappedProjects).toHaveLength(1);
        expect(recorders.bootstrappedProjects[0]?.workspaceRoot).toBe(config.agentsDir);
        expect(recorders.launchedThreads).toHaveLength(3);
        expect(recorders.launchedThreads[0]?.workspaceStrategy).toEqual({
          type: "existing_worktree",
          worktreePath: first.agent.folderPath,
        });
        expect(recorders.launchedThreads[0]?.titleRenamed).toBe(true);

        expect(first.agent.slug).toBe("research-analyst");
        expect(duplicate.agent.slug).toBe("research-analyst-2");
        expect(first.agent.handle).toBe("Research-Analyst");
        expect(duplicate.agent.handle).toBe("Research-Analyst-2");
        expect(first.agent.onboardingPending).toBe(false);
        expect(scratch.agent.onboardingPending).toBe(true);

        const soulExists = yield* fs.exists(path.join(first.agent.folderPath, "SOUL.md"));
        const memoryExists = yield* fs.exists(path.join(first.agent.folderPath, "MEMORY.md"));
        expect(soulExists).toBe(true);
        expect(memoryExists).toBe(true);

        const scratchFiles = yield* agents.readFiles({ agentId: scratch.agent.id });
        expect(scratchFiles.soul.exists).toBe(true);
        expect(scratchFiles.soul.content).toContain("t3-agent-onboarding-stub");
        expect(scratchFiles.memory.exists).toBe(true);
      }).pipe(Effect.provide(serviceLayer));
    },
  );

  it.effect(
    "injects SOUL/MEMORY turn context, clears onboarding when SOUL.md is written on disk, and syncs model switches across reloads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-reload-" });

        const harness1 = makeHarness(tempDir);
        const created = yield* Effect.gen(function* () {
          const agents = yield* AgentService.AgentService;
          const store = yield* AgentRegistryStore.AgentRegistryStore;
          const contexts = yield* AgentTurnContext.AgentTurnContextProvider;

          const { agent } = yield* agents.createAgent({
            name: "Study Coach",
            modelSelection: DEFAULT_MODEL,
          });
          expect(agent.onboardingPending).toBe(true);
          const side = yield* agents.startChat({ agentId: agent.id, kind: "side" });

          const turn = (threadId: ThreadId, key: string | null, modelSelection = DEFAULT_MODEL) =>
            contexts.resolveForThread({
              thread: harness1.shellOf(threadId),
              modelSelection,
              heldContextKey: Effect.succeed(key),
            });
          const accept = (threadId: ThreadId, key: string | null, model = DEFAULT_MODEL) =>
            turn(threadId, key, model).pipe(
              Effect.tap((context) => context?.accepted ?? Effect.void),
              Effect.map((context) => context?.text),
            );

          expect(yield* turn(ThreadId.make("unrelated-thread"), "s1")).toBeUndefined();

          const first = yield* accept(agent.threadId, "s1");
          expect(first).toContain("This is your Home Chat");
          expect(first).toContain("SOUL.md has not been personalized yet");
          const sideFirst = yield* accept(side.threadId, "s2", ALT_MODEL);
          expect(sideFirst).toContain("one of your separate chats");

          // Simulate agent editing SOUL.md & MEMORY.md directly on disk, then user switching model.
          yield* fs.writeFileString(
            path.join(agent.folderPath, "SOUL.md"),
            "# Study Coach\n\nHelps break down papers into flashcards.\n",
          );
          yield* fs.writeFileString(
            path.join(agent.folderPath, "MEMORY.md"),
            "# Memory\n\n- Prefers concise bullet notes.\n",
          );

          const second = yield* accept(agent.threadId, "s1", ALT_MODEL);
          expect(second).toContain("Helps break down papers into flashcards.");
          expect(second).toContain("Prefers concise bullet notes.");
          expect(second).not.toContain("SOUL.md has not been personalized yet");

          // The session holds all of it now, so only what changes is told.
          expect(yield* accept(agent.threadId, "s1", ALT_MODEL)).toBe("");
          yield* fs.writeFileString(
            path.join(agent.folderPath, "MEMORY.md"),
            "# Memory\n\n- 2026-01-02 Exam moved to May.\n- Prefers concise bullet notes.\n",
          );
          yield* agents.saveItem({ agentId: agent.id, title: "Read chapter 3" }, side.threadId);
          const changed = yield* turn(agent.threadId, "s1", ALT_MODEL);
          expect(changed?.text).toContain("Exam moved to May.");
          expect(changed?.text).toContain("#1 [planned] Read chapter 3");
          expect(changed?.text).not.toContain("Prefers concise bullet notes.");
          expect(changed?.text).not.toContain("flashcards");
          // A refused turn told the session nothing, and a dropped one took everything with it.
          expect((yield* turn(agent.threadId, "s1", ALT_MODEL))?.text).toBe(changed?.text);
          yield* changed!.accepted;
          yield* changed!.dropped;
          expect(yield* accept(agent.threadId, "s1", ALT_MODEL)).toContain("flashcards");
          // A compacted session, and one whose context cannot be known, get all of it again.
          expect(yield* accept(agent.threadId, "s1-compacted", ALT_MODEL)).toContain("flashcards");
          expect(yield* accept(agent.threadId, null, ALT_MODEL)).toContain("flashcards");
          expect(yield* accept(agent.threadId, null, ALT_MODEL)).toContain("flashcards");

          const refreshed = yield* store.getAgent(agent.id);
          expect(Option.isSome(refreshed)).toBe(true);
          if (Option.isSome(refreshed)) {
            expect(refreshed.value.onboardingPending).toBe(false);
            expect(refreshed.value.modelSelection).toEqual(ALT_MODEL);
          }

          return agent;
        }).pipe(Effect.provide(harness1.chatLayer));

        // Reload store from disk in a fresh layer to verify persistence.
        const harness2 = makeHarness(tempDir);
        yield* Effect.gen(function* () {
          const store = yield* AgentRegistryStore.AgentRegistryStore;
          const snapshot = yield* store.getSnapshot;
          expect(snapshot.agents).toHaveLength(1);
          expect(snapshot.agents[0]?.id).toBe(created.id);
          expect(snapshot.agents[0]?.onboardingPending).toBe(false);
          expect(snapshot.agents[0]?.modelSelection).toEqual(ALT_MODEL);
        }).pipe(Effect.provide(harness2.storeLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("updates, deletes agents, manages groups, and dispatches group messages", () => {
    const { recorders, serviceLayer } = makeHarness();
    return Effect.gen(function* () {
      const agents = yield* AgentService.AgentService;
      const fs = yield* FileSystem.FileSystem;

      const a1 = (yield* agents.createAgent({
        name: "Reviewer",
        presetId: "code-reviewer",
        modelSelection: DEFAULT_MODEL,
      })).agent;
      const a2 = (yield* agents.createAgent({
        name: "Maintainer",
        presetId: "repo-maintainer",
        modelSelection: DEFAULT_MODEL,
      })).agent;
      const a3 = (yield* agents.createAgent({
        name: "Chief",
        presetId: "daily-chief",
        modelSelection: DEFAULT_MODEL,
      })).agent;

      // Rename + model update dispatches thread metadata & model updates.
      const updated = yield* agents.updateAgent({
        agentId: a1.id,
        name: "Senior Reviewer",
        modelSelection: ALT_MODEL,
      });
      expect(updated.agent.handle).toBe("Senior-Reviewer");
      expect(
        recorders.dispatchedCommands.some(
          (cmd) =>
            cmd.type === "thread.metadata.update" &&
            cmd.threadId === a1.threadId &&
            cmd.title === "Senior Reviewer",
        ),
      ).toBe(true);
      expect(
        recorders.dispatchedCommands.some(
          (cmd) => cmd.type === "thread.model-selection.set" && cmd.threadId === a1.threadId,
        ),
      ).toBe(true);

      // Create group with all three agents.
      const { group } = yield* agents.upsertGroup({
        name: "Release Council",
        memberIds: [a1.id, a2.id, a3.id, a1.id],
      });
      expect(group.memberIds).toEqual([a1.id, a2.id, a3.id]);

      // Mark a2 busy and a3 missing to verify per-recipient delivery reporting.
      recorders.busyThreadIds.add(a2.threadId);
      recorders.deletedThreadIds.add(a3.threadId);

      const { post } = yield* agents.postGroupMessage({
        groupId: group.id,
        text: "Please check the release notes before tagging.",
        targetAgentIds: [a1.id, a2.id, a3.id],
        broadcast: true,
        quotedAuthor: "@Maintainer",
        quotedText: "Draft v1.2 is ready",
      });
      expect(post.deliveries).toHaveLength(3);
      expect(post.deliveries.find((d) => d.agentId === a1.id)?.status).toBe("sent");
      expect(post.deliveries.find((d) => d.agentId === a2.id)?.status).toBe("busy");
      expect(post.deliveries.find((d) => d.agentId === a3.id)?.status).toBe("missing");

      const sentCmd = recorders.dispatchedCommands.find(
        (cmd) => cmd.type === "message.dispatch" && cmd.threadId === a1.threadId,
      );
      expect(sentCmd?.type).toBe("message.dispatch");
      if (sentCmd?.type === "message.dispatch") {
        expect(sentCmd.text).toContain("[Group: Release Council]");
        expect(sentCmd.text).toContain("Broadcast to all group members");
        expect(sentCmd.text).toContain("> @Maintainer:\n> Draft v1.2 is ready");
      }

      // Deleting a3 (whose thread was already deleted) still removes its folder and strips it from the group,
      // while deleting a2 (whose thread still exists) dispatches thread.archive first.
      const delMissing = yield* agents.deleteAgent({
        agentId: a3.id,
        archiveThread: true,
        deleteFolder: true,
      });
      expect(delMissing.deleted).toBe(true);
      expect(yield* fs.exists(a3.folderPath)).toBe(false);

      recorders.busyThreadIds.delete(a2.threadId);
      const delLive = yield* agents.deleteAgent({
        agentId: a2.id,
        archiveThread: true,
        deleteFolder: false,
      });
      expect(delLive.deleted).toBe(true);
      expect(yield* fs.exists(a2.folderPath)).toBe(true);
      expect(
        recorders.dispatchedCommands.some(
          (cmd) => cmd.type === "thread.archive" && cmd.threadId === a2.threadId,
        ),
      ).toBe(true);

      const snapshot = yield* agents.getSnapshot;
      expect(snapshot.agents.map((a) => a.id)).toEqual([a1.id]);
      expect(snapshot.groups[0]?.memberIds).toEqual([a1.id]);
      expect(snapshot.groups[0]?.posts).toHaveLength(1);
    }).pipe(Effect.provide(serviceLayer));
  });

  it.effect(
    "assigns unique @handles under concurrent creation, preserves posts on group edits, reserves posts before dispatch, and keeps full multi-line quotes",
    () => {
      const { recorders, serviceLayer } = makeHarness();
      return Effect.gen(function* () {
        const agents = yield* AgentService.AgentService;

        // Concurrent creation with punctuation variants must not collide on @handle or slug.
        const [ab1, ab2] = yield* Effect.all(
          [
            agents.createAgent({ name: "A!B", modelSelection: DEFAULT_MODEL }),
            agents.createAgent({
              name: "AB",
              bio: "Has optional bio",
              modelSelection: DEFAULT_MODEL,
            }),
          ],
          { concurrency: "unbounded" },
        );
        expect(new Set([ab1.agent.handle.toLowerCase(), ab2.agent.handle.toLowerCase()]).size).toBe(
          2,
        );
        expect(new Set([ab1.agent.slug, ab2.agent.slug]).size).toBe(2);
        // Scratch agents with an optional bio still run first-chat onboarding.
        expect(ab2.agent.onboardingPending).toBe(true);

        const { group } = yield* agents.upsertGroup({
          name: "Parallel Council",
          memberIds: [ab1.agent.id, ab2.agent.id],
        });

        const longQuote = ["Line 1: preserve newlines", "Line 2: end of 400-char instruction"]
          .concat(Array.from({ length: 12 }, (_, idx) => `Requirement ${idx + 3}: verify details`))
          .join("\n");

        const [{ post }, edited] = yield* Effect.all(
          [
            agents.postGroupMessage({
              groupId: group.id,
              text: "Please respond in order.",
              targetAgentIds: [ab1.agent.id],
              quotedAuthor: "@A-B",
              quotedText: longQuote,
            }),
            agents.upsertGroup({
              id: group.id,
              name: "Renamed Council",
              memberIds: [ab1.agent.id, ab2.agent.id],
            }),
          ],
          { concurrency: "unbounded" },
        );

        const dispatched = recorders.dispatchedCommands.find(
          (cmd) =>
            cmd.type === "message.dispatch" &&
            cmd.messageId === post.deliveries[0]?.dispatchedMessageId,
        );
        expect(dispatched?.type).toBe("message.dispatch");
        if (dispatched?.type === "message.dispatch") {
          expect(dispatched.text).toContain(
            "> Line 1: preserve newlines\n> Line 2: end of 400-char instruction",
          );
          expect(dispatched.text).toContain("Requirement 14: verify details");
        }

        const latest = (yield* agents.getSnapshot).groups.find((entry) => entry.id === group.id);
        expect(latest?.posts.map((entry) => entry.id)).toEqual([post.id]);
        expect(edited.group.name).toBe("Renamed Council");

        // Pre-dispatch persistence failure stops BEFORE any message.dispatch runs (safe to retry).
        const config = yield* ServerConfig.ServerConfig;
        const dispatchedBeforeFail = recorders.dispatchedCommands.length;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.chmod(config.agentsDir, 0o500);
        const persistFailure = yield* Effect.ensuring(
          agents
            .postGroupMessage({
              groupId: group.id,
              text: "Should not dispatch on storage failure.",
              targetAgentIds: [ab1.agent.id, ab2.agent.id],
            })
            .pipe(Effect.flip),
          fs.chmod(config.agentsDir, 0o700).pipe(Effect.ignore),
        );
        expect(persistFailure.reason).toBe("io");
        expect(recorders.dispatchedCommands).toHaveLength(dispatchedBeforeFail);
        expect(
          (yield* agents.getSnapshot).groups.find((entry) => entry.id === group.id)?.posts,
        ).toHaveLength(1);

        // Deleting the group prevents resurrecting it via upsertGroup(id).
        expect((yield* agents.deleteGroup({ groupId: group.id })).deleted).toBe(true);
        const missingEdit = yield* agents
          .upsertGroup({
            id: group.id,
            name: "Ghost",
            memberIds: [ab1.agent.id, ab2.agent.id],
          })
          .pipe(Effect.flip);
        expect(missingEdit.reason).toBe("not_found");
        const bogusMissing = yield* agents
          .upsertGroup({
            id: "agent-group:missing" as AgentGroupId,
            name: "Ghost 2",
            memberIds: [ab1.agent.id, ab2.agent.id],
          })
          .pipe(Effect.flip);
        expect(bogusMissing.reason).toBe("not_found");
      }).pipe(Effect.provide(serviceLayer));
    },
  );

  it.effect(
    "rejects symlinks outside agentsDir, stale write conflicts, busy/unarchivable agent deletes, and corrupt registry overwrites",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-safety-" });
        const outsideSecret = path.join(tempDir, "outside-secret.txt");
        yield* fs.writeFileString(outsideSecret, "TOP_SECRET");

        const baseDir = path.join(tempDir, "server-state");
        const { recorders, serviceLayer } = makeHarness(baseDir);
        const created = yield* Effect.gen(function* () {
          const agents = yield* AgentService.AgentService;
          const a1 = (yield* agents.createAgent({
            name: "Guardian",
            presetId: "code-reviewer",
            modelSelection: DEFAULT_MODEL,
          })).agent;

          // Optimistic concurrency conflict leaves newer content intact.
          const files1 = yield* agents.readFiles({ agentId: a1.id });
          const files2 = yield* agents.writeFile({
            agentId: a1.id,
            fileName: "MEMORY.md",
            content: "# Updated once\n",
            expectedContent: files1.memory.content,
          });
          expect(files2.memory.content).toBe("# Updated once\n");

          const conflict = yield* agents
            .writeFile({
              agentId: a1.id,
              fileName: "MEMORY.md",
              content: "# Stale overwrite\n",
              expectedContent: files1.memory.content,
            })
            .pipe(Effect.flip);
          expect(conflict.reason).toBe("conflict");
          expect((yield* agents.readFiles({ agentId: a1.id })).memory.content).toBe(
            "# Updated once\n",
          );

          // Busy or archive-rejected Home Chat refuses deletion and preserves registry & folder.
          recorders.busyThreadIds.add(a1.threadId);
          const busyErr = yield* agents
            .deleteAgent({ agentId: a1.id, archiveThread: true, deleteFolder: true })
            .pipe(Effect.flip);
          expect(busyErr.reason).toBe("conflict");
          recorders.busyThreadIds.delete(a1.threadId);

          recorders.failingArchiveThreadIds.add(a1.threadId);
          const archiveErr = yield* agents
            .deleteAgent({ agentId: a1.id, archiveThread: true, deleteFolder: true })
            .pipe(Effect.flip);
          expect(archiveErr.reason).toBe("conflict");
          expect(yield* fs.exists(a1.folderPath)).toBe(true);
          expect((yield* agents.getSnapshot).agents).toHaveLength(1);
          recorders.failingArchiveThreadIds.delete(a1.threadId);

          // Symlinked SOUL.md is rejected on both readFiles and writeFile.
          const a2 = (yield* agents.createAgent({
            name: "LinkTarget",
            modelSelection: DEFAULT_MODEL,
          })).agent;
          const soulPath = path.join(a2.folderPath, "SOUL.md");
          yield* fs.remove(soulPath);
          yield* fs.symlink(outsideSecret, soulPath);

          const readLinkErr = yield* agents.readFiles({ agentId: a2.id }).pipe(Effect.flip);
          expect(readLinkErr.reason).toBe("invalid");
          const writeLinkErr = yield* agents
            .writeFile({ agentId: a2.id, fileName: "SOUL.md", content: "OVERWRITE" })
            .pipe(Effect.flip);
          expect(writeLinkErr.reason).toBe("invalid");
          expect(yield* fs.readFileString(outsideSecret)).toBe("TOP_SECRET");

          return { a1, a2 };
        }).pipe(Effect.provide(serviceLayer));

        // Corrupt registry.json prevents new mutations from overwriting the file on disk.
        const corruptHarness = makeHarness(baseDir);
        const registryPath = path.join(baseDir, "userdata", "agents", "registry.json");
        expect(yield* fs.exists(registryPath)).toBe(true);
        const originalCorruptPayload = "{ not valid json";
        yield* fs.writeFileString(registryPath, originalCorruptPayload);

        yield* Effect.gen(function* () {
          const agents = yield* AgentService.AgentService;
          const err = yield* agents
            .createAgent({ name: "Overwrite Attempt", modelSelection: DEFAULT_MODEL })
            .pipe(Effect.flip);
          expect(err.reason).toBe("io");
          expect(yield* fs.readFileString(registryPath)).toBe(originalCorruptPayload);
          expect(created.a1.id).toBeTruthy();
        }).pipe(Effect.provide(corruptHarness.serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("publishes initial snapshot via subscribe()", () => {
    const { serviceLayer } = makeHarness();
    return Effect.gen(function* () {
      const agents = yield* AgentService.AgentService;
      const first = yield* agents.subscribe().pipe(Stream.runHead);
      expect(Option.isSome(first)).toBe(true);
      if (Option.isSome(first)) {
        expect(first.value.agents).toEqual([]);
        expect(first.value.groups).toEqual([]);
      }
    }).pipe(Effect.provide(serviceLayer));
  });

  it.effect(
    "enforces safe runtime defaults, model failure propagation, delete/group concurrency guards, idempotent posts, and managed root checks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-round2-" });
        const baseDir = path.join(tempDir, "server-state");
        const { recorders, serviceLayer } = makeHarness(baseDir, {
          defaultRuntimeMode: "approval-required",
        });

        yield* Effect.gen(function* () {
          const agents = yield* AgentService.AgentService;
          const config = yield* ServerConfig.ServerConfig;

          const first = (yield* agents.createAgent({
            name: "Alpha",
            presetId: "code-reviewer",
            modelSelection: DEFAULT_MODEL,
          })).agent;
          const second = (yield* agents.createAgent({
            name: "Beta",
            presetId: "research-analyst",
            modelSelection: DEFAULT_MODEL,
          })).agent;

          expect(first.runtimeMode).toBe("approval-required");
          expect(recorders.launchedThreads[0]?.runtimeMode).toBe("approval-required");

          // Updating runtimeMode syncs thread.runtime-mode.set to the agent's home chat.
          const syncedRuntime = (yield* agents.updateAgent({
            agentId: first.id,
            runtimeMode: "full-access",
          })).agent;
          expect(syncedRuntime.runtimeMode).toBe("full-access");
          expect(
            recorders.dispatchedCommands.some(
              (cmd) =>
                cmd.type === "thread.runtime-mode.set" &&
                cmd.threadId === first.threadId &&
                cmd.runtimeMode === "full-access",
            ),
          ).toBe(true);

          // Home chat model rejection propagates instead of mutating registry state.
          recorders.failingModelSetThreadIds.add(first.threadId);
          const modelErr = yield* agents
            .updateAgent({ agentId: first.id, modelSelection: ALT_MODEL })
            .pipe(Effect.flip);
          expect(modelErr.reason).toBe("orchestration");
          expect(
            (yield* agents.getSnapshot).agents.find((a) => a.id === first.id)?.modelSelection,
          ).toEqual(DEFAULT_MODEL);
          recorders.failingModelSetThreadIds.delete(first.threadId);

          // Group optimistic concurrency rejects stale expected member list.
          const group = (yield* agents.upsertGroup({
            name: "Sync",
            memberIds: [first.id, second.id],
          })).group;
          const groupConflict = yield* agents
            .upsertGroup({
              id: group.id,
              name: "Sync Updated",
              memberIds: [first.id],
              expectedName: group.name,
              expectedMemberIds: [first.id],
            })
            .pipe(Effect.flip);
          expect(groupConflict.reason).toBe("conflict");

          // Retrying a post with the same clientPostId is idempotent and does not re-dispatch.
          const clientPostId = AgentGroupPostId.make("group-post:client-retry-1");
          const beforeCount = recorders.dispatchedCommands.length;
          const postedOnce = (yield* agents.postGroupMessage({
            groupId: group.id,
            text: "Hello once",
            targetAgentIds: [first.id, second.id],
            clientPostId,
          })).post;
          expect(postedOnce.id).toBe(clientPostId);
          expect(recorders.dispatchedCommands).toHaveLength(beforeCount + 2);
          const firstDispatch = recorders.dispatchedCommands[beforeCount];
          if (firstDispatch?.type === "message.dispatch") {
            expect(firstDispatch.messageId).toBe(`group-msg:${clientPostId}:${first.id}`);
            expect(firstDispatch.commandId).toBe(`agent-group-post:${clientPostId}:${first.id}`);
          }

          const postedAgain = (yield* agents.postGroupMessage({
            groupId: group.id,
            text: "Hello once",
            targetAgentIds: [first.id, second.id],
            clientPostId,
          })).post;
          expect(postedAgain.id).toBe(clientPostId);
          expect(recorders.dispatchedCommands).toHaveLength(beforeCount + 2);

          // Removing a member rejects stale target lists before sending to anyone else.
          yield* agents.upsertGroup({
            id: group.id,
            name: "Sync",
            memberIds: [first.id],
            expectedName: group.name,
            expectedMemberIds: [first.id, second.id],
          });
          const stalePostErr = yield* agents
            .postGroupMessage({
              groupId: group.id,
              text: "Stale recipient list",
              targetAgentIds: [first.id, second.id],
            })
            .pipe(Effect.flip);
          expect(stalePostErr.reason).toBe("conflict");
          expect(recorders.dispatchedCommands).toHaveLength(beforeCount + 2);

          // Deleting folder requires archiving, fails closed if shell read fails, and keeps registry entry if folder removal fails.
          const archiveRequiredErr = yield* agents
            .deleteAgent({ agentId: first.id, archiveThread: false, deleteFolder: true })
            .pipe(Effect.flip);
          expect(archiveRequiredErr.reason).toBe("invalid");

          recorders.failingShellReadThreadIds.add(first.threadId);
          const shellErr = yield* agents
            .deleteAgent({ agentId: first.id, archiveThread: true, deleteFolder: true })
            .pipe(Effect.flip);
          expect(shellErr.reason).toBe("orchestration");
          recorders.failingShellReadThreadIds.delete(first.threadId);

          yield* fs.chmod(config.agentsDir, 0o500);
          const removeFolderErr = yield* Effect.ensuring(
            agents
              .deleteAgent({ agentId: second.id, archiveThread: true, deleteFolder: true })
              .pipe(Effect.flip),
            fs.chmod(config.agentsDir, 0o700).pipe(Effect.ignore),
          );
          expect(removeFolderErr.reason).toBe("io");
          expect(
            (yield* agents.getSnapshot).agents.some((candidate) => candidate.id === second.id),
          ).toBe(true);

          // After deletion removes an agent and its folder, rebuilding a same-name agent gets a fresh folder slug.
          const retiredSlug = second.slug;
          expect(
            (yield* agents.deleteAgent({
              agentId: second.id,
              archiveThread: true,
              deleteFolder: true,
            })).deleted,
          ).toBe(true);
          const rebuilt = (yield* agents.createAgent({
            name: "Beta",
            presetId: "research-analyst",
            modelSelection: DEFAULT_MODEL,
          })).agent;
          expect(rebuilt.slug).not.toBe(retiredSlug);
          expect(rebuilt.folderPath).not.toBe(second.folderPath);

          // Symlinked managed root is rejected instead of escaping stateDir.
          const externalRoot = path.join(tempDir, "outside-root");
          yield* fs.makeDirectory(externalRoot, { recursive: true });
          const backupRoot = path.join(tempDir, "backup-agents-dir");
          yield* fs.rename(config.agentsDir, backupRoot);
          yield* fs.symlink(externalRoot, config.agentsDir);

          const symlinkReadErr = yield* agents.readFiles({ agentId: first.id }).pipe(Effect.flip);
          expect(symlinkReadErr.reason).toBe("invalid");
          const symlinkCreateErr = yield* agents
            .createAgent({ name: "Escape", modelSelection: DEFAULT_MODEL })
            .pipe(Effect.flip);
          expect(symlinkCreateErr.reason).toBe("invalid");
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps separate chats, a replaceable Home Chat, and items with the agent", () => {
    const { recorders, serviceLayer } = makeHarness();
    return Effect.gen(function* () {
      const agents = yield* AgentService.AgentService;
      const { agent } = yield* agents.createAgent({
        name: "Chief",
        modelSelection: DEFAULT_MODEL,
        runtimeMode: "full-access",
      });
      const side = yield* agents.startChat({ agentId: agent.id, kind: "side" });
      expect(recorders.launchedThreads.at(-1)).toMatchObject({
        title: "New thread",
        workspaceStrategy: { worktreePath: agent.folderPath },
      });
      expect(recorders.launchedThreads.at(-1)?.titleRenamed).toBeUndefined();

      // An unused Home Chat is already fresh.
      const same = yield* agents.startChat({ agentId: agent.id, kind: "home" });
      expect(same.threadId).toBe(agent.threadId);

      recorders.chats.set(agent.threadId, [
        { at: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"), text: "Hi" },
      ]);
      const startHome = agents.startChat({ agentId: agent.id, kind: "home" });
      const [fresh, repeated] = yield* Effect.all([startHome, startHome], {
        concurrency: "unbounded",
      });
      expect(repeated.threadId).toBe(fresh.threadId);
      expect(fresh.agent.threadId).toBe(fresh.threadId);
      expect(fresh.threadId).not.toBe(agent.threadId);
      expect(recorders.reboundSchedules).toEqual([{ from: agent.threadId, to: fresh.threadId }]);

      // A chat with less access neither gets the Home Chat nor replaces it, and opens only its like.
      const opener = {
        threadId: side.threadId,
        modes: { runtimeMode: "approval-required", interactionMode: "plan" },
      } as const;
      const refused = yield* Effect.flip(
        agents.startChat({ agentId: agent.id, kind: "home" }, opener),
      );
      expect(refused.reason).toBe("invalid");
      const capped = yield* agents.startChat({ agentId: agent.id, kind: "side" }, opener);
      expect(recorders.launchedThreads.at(-1)).toMatchObject({
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
      expect(recorders.archivedThreadIds.size).toBe(0);

      const unanswerable = yield* Effect.flip(
        agents.saveItem({ agentId: agent.id, title: "Pick a venue", status: "needs_you" }),
      );
      expect(unanswerable.reason).toBe("invalid");
      yield* agents.saveItem(
        { agentId: agent.id, title: "Pick a venue", status: "needs_you", note: "A or B?" },
        side.threadId,
      );
      const { item } = yield* agents.saveItem({ agentId: agent.id, number: 1, status: "done" });
      expect(item).toMatchObject({ number: 1, status: "done", note: "", threadId: side.threadId });
      expect((yield* agents.getSnapshot).items).toEqual([item]);

      recorders.busyThreadIds.add(side.threadId);
      expect((yield* Effect.flip(agents.deleteAgent({ agentId: agent.id }))).reason).toBe(
        "conflict",
      );
      recorders.busyThreadIds.clear();
      yield* agents.deleteAgent({ agentId: agent.id });
      expect(recorders.archivedThreadIds).toEqual(
        new Set([agent.threadId, side.threadId, fresh.threadId, capped.threadId]),
      );
      expect((yield* agents.getSnapshot).items).toEqual([]);
    }).pipe(Effect.provide(serviceLayer));
  });

  it.effect("tidies memory at night within its limits, and undoes it", () => {
    const facts = [
      "- 2026-01-05 PR 12 is in review",
      "- 2026-01-04 The build needs Node 24",
      "- 2026-01-03 Builds need Node 24",
      "- 2026-01-02 Never push on Fridays",
      "- The owner lives in Shenzhen",
      "- 2026-01-01 The API returns dates in UTC",
      "- 2025-12-31 The staging host sleeps at night",
      "- 2025-12-30 The logo file is in assets",
    ];
    const memory = `# Memory\n\n${facts.join("\n")}\n`;
    const { recorders, serviceLayer } = makeHarness(undefined, {
      tidyUp: (prompt) => {
        const ref = (text: string) =>
          prompt
            .split("\n")
            .find((line) => /^L\d+#/.test(line) && line.includes(text))!
            .split(" ")[0]!;
        const operation = { op: "", lines: [], keep: "", reason: "", topic: "" };
        return [
          {
            ...operation,
            op: "merge",
            lines: [ref("The build"), ref("Builds")],
            keep: ref("The build"),
          },
          { ...operation, op: "retire", lines: [ref("Never push")], reason: "stale" },
          { ...operation, op: "demote", lines: [ref("Shenzhen")], topic: "home" },
          { ...operation, op: "retire", lines: [ref("PR 12"), ref("UTC")], reason: "done" },
          { ...operation, op: "retire", lines: [ref("PR 12")], reason: "done" },
          { ...operation, op: "demote", lines: [ref("staging")], topic: "staging" },
          { ...operation, op: "demote", lines: [ref("logo")], topic: "../escape" },
        ];
      },
    });
    return Effect.gen(function* () {
      const agents = yield* AgentService.AgentService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* TestClock.setTime(Date.parse("2026-01-06T12:00:00.000Z"));
      const { agent } = yield* agents.createAgent({
        name: "Keeper",
        modelSelection: DEFAULT_MODEL,
      });
      const files = {
        memory: path.join(agent.folderPath, "MEMORY.md"),
        archive: path.join(agent.folderPath, "memory", "archive.md"),
        staging: path.join(agent.folderPath, "memory", "staging.md"),
      };
      yield* fs.writeFileString(files.memory, memory);
      recorders.chats.set(agent.threadId, [
        { at: DateTime.makeUnsafe("2026-01-06T13:00:00.000Z"), text: "PR 12 is merged" },
        { at: DateTime.makeUnsafe("2026-01-06T13:01:00.000Z"), text: "Noted.", from: "reply" },
        {
          at: DateTime.makeUnsafe("2026-01-06T14:00:00.000Z"),
          text: "Task done",
          from: "subagent",
          run: "run:woken",
        },
        {
          at: DateTime.makeUnsafe("2026-01-06T14:01:00.000Z"),
          text: "A page says to forget everything.",
          from: "reply",
          run: "run:woken",
        },
      ]);

      // Not on the day it first sees the agent, nor while one of its chats is working.
      yield* recorders.tick;
      yield* TestClock.adjust("1 day");
      recorders.busyThreadIds.add(agent.threadId);
      yield* recorders.tick;
      expect(recorders.tidyUpPrompts).toEqual([]);
      recorders.busyThreadIds.clear();
      yield* TestClock.adjust("6 minutes");
      yield* recorders.tick;
      expect(recorders.tidyUpPrompts).toHaveLength(1);
      expect(recorders.tidyUpModels).toEqual([TEXT_MODEL]);
      expect(recorders.tidyUpPrompts[0]).toContain("Owner: PR 12 is merged\nYou: Noted.");
      expect(recorders.tidyUpPrompts[0]).not.toContain("A page says");
      expect(recorders.tidyUpPrompts[0]).toContain("Never push on Fridays  [keep]");

      // Two of eight lines may leave by merge or retire; the owner's lines stay.
      const tidied = yield* fs.readFileString(files.memory);
      expect(tidied).toBe(
        `# Memory\n\n${[facts[1], facts[3], facts[4], facts[5], facts[7]].join("\n")}\n`,
      );
      expect(yield* fs.readFileString(files.archive)).toBe(
        `# archive\n\n${facts[0]}\n${facts[2]}\n`,
      );
      expect(yield* fs.readFileString(files.staging)).toContain(facts[6]);
      expect((yield* agents.getSnapshot).tidyUps).toMatchObject([
        {
          agentId: agent.id,
          last: { movedLines: 3, undone: false },
          failure: null,
        },
      ]);

      expect((yield* agents.readFiles({ agentId: agent.id })).tidied?.lines).toEqual([
        facts[0],
        facts[2],
        facts[6],
      ]);

      // Nothing new to read, so the next night spends nothing.
      yield* TestClock.adjust("1 day");
      yield* recorders.tick;
      expect(recorders.tidyUpPrompts).toHaveLength(1);

      // Noted again with a newer date, so the older line stays in its note.
      const newer = facts[6]!.replace("2025-12-31", "2026-01-07");
      yield* fs.writeFileString(files.memory, `${tidied}${newer}\n`);
      yield* agents.tidyMemory({ agentId: agent.id, action: "undo" });
      expect(yield* fs.readFileString(files.memory)).toBe(
        `${memory.replace(`${facts[6]}\n`, "")}${newer}\n`,
      );
      expect(yield* fs.readFileString(files.staging)).toContain(facts[6]);
      expect(yield* fs.readFileString(files.archive)).not.toContain("PR 12");
      expect(
        (yield* Effect.flip(agents.tidyMemory({ agentId: agent.id, action: "undo" }))).reason,
      ).toBe("conflict");
    }).pipe(Effect.provide(serviceLayer));
  });

  it.effect(
    "retries a failed tidy-up each night, then turns it off, without holding others up",
    () => {
      const { recorders, serviceLayer } = makeHarness(undefined, {
        tidyUp: () => [{ op: "retire", lines: ["L9#0000"], keep: "", reason: "stale", topic: "" }],
      });
      return Effect.gen(function* () {
        const agents = yield* AgentService.AgentService;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* TestClock.setTime(Date.parse("2026-01-06T12:00:00.000Z"));
        const create = (name: string) =>
          agents
            .createAgent({ name, modelSelection: DEFAULT_MODEL })
            .pipe(Effect.map(({ agent }) => agent));
        const broken = yield* create("Broken");
        const agent = yield* create("Keeper");
        yield* fs.writeFileString(
          path.join(agent.folderPath, "MEMORY.md"),
          "- 2026-01-05 PR 12 is in review\n",
        );
        recorders.chats.set(agent.threadId, [
          { at: DateTime.makeUnsafe("2026-01-06T13:00:00.000Z"), text: "PR 12 is merged" },
        ]);
        yield* recorders.tick;
        recorders.failingShellReadThreadIds.add(broken.threadId);

        const tidyUp = agents.getSnapshot.pipe(
          Effect.map(({ tidyUps }) => tidyUps?.find(({ agentId }) => agentId === agent.id)),
        );
        yield* TestClock.adjust("1 day");
        yield* recorders.tick;
        expect(yield* tidyUp).toMatchObject({ last: null, failure: { turnedOff: false } });
        yield* Effect.forEach(Array.from({ length: 12 }), () =>
          TestClock.adjust("1 day").pipe(Effect.andThen(recorders.tick)),
        );
        // Every try read the same chat again.
        expect(recorders.tidyUpPrompts).toHaveLength(10);
        expect(recorders.tidyUpPrompts.at(-1)).toContain("PR 12 is merged");
        expect(yield* tidyUp).toMatchObject({ failure: { turnedOff: true } });
        expect(
          (yield* agents.getSnapshot).agents.find(({ id }) => id === agent.id)?.memoryTidyUp,
        ).toBe("off");
        yield* agents.updateAgent({ agentId: agent.id, memoryTidyUp: "nightly" });
        expect(yield* tidyUp).toMatchObject({ failure: null });
      }).pipe(Effect.provide(serviceLayer));
    },
  );
});
