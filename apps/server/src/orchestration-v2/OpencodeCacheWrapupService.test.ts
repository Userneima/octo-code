import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as OpencodeCacheWrapupService from "./OpencodeCacheWrapupService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

import { OPENCODE_CACHE_WRAPUP_TEXT } from "./OpencodeCacheWrapup.ts";

const NOW_MS = Date.parse("2026-11-26T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("opencode-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("opencode");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "opencode-go/deepseek-v4.1-flash" };

function projection(
  options: {
    readonly driver?: string;
    readonly messageText?: string;
  } = {},
): OrchestrationV2ThreadProjection {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "OpenCode thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(-MINUTE_MS),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: options.messageText ?? "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: options.messageText === undefined ? "user" : "agent",
        creationSource: options.messageText === undefined ? "web" : "server",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make(options.driver ?? "opencode"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-MINUTE_MS),
        completedAt: at(-MINUTE_MS),
        tokenUsage: {
          usedTokens: 250_000,
          maxTokens: 400_000,
          promptCacheTtlMs: 20 * MINUTE_MS,
          updatedAt: DateTime.formatIso(at(-MINUTE_MS)),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    plans: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    visibleTurnItems: [],
    updatedAt: at(),
  };
}

function compactionItem(completedAtMs: number) {
  return {
    id: TurnItemId.make("auto-compaction"),
    threadId,
    runId,
    nodeId: NodeId.make("compaction-node"),
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: "Context compacted",
    startedAt: at(completedAtMs - MINUTE_MS),
    completedAt: at(completedAtMs),
    updatedAt: at(completedAtMs),
    type: "compaction" as const,
    driver: ProviderDriverKind.make("opencode"),
    afterTokenCount: 20_000,
  };
}

function runCompletedEvent() {
  return {
    id: EventId.make("completed-1"),
    type: "run.updated" as const,
    threadId,
    runId,
    occurredAt: at(),
    payload: projection().runs[0]!,
  };
}

describe("OpencodeCacheWrapupService", () => {
  it.effect.each([
    { name: "a large idle OpenCode thread", data: projection(), dispatches: 1 },
    {
      name: "a Claude thread",
      data: projection({ driver: "claudeAgent" }),
      dispatches: 0,
    },
    {
      name: "the wrap-up's own turn",
      data: projection({ messageText: OPENCODE_CACHE_WRAPUP_TEXT }),
      dispatches: 0,
    },
    {
      name: "a thread with idle compaction off",
      data: projection(),
      settings: { idleCompaction: "off" as const },
      dispatches: 0,
    },
    {
      name: "a project that disables the OpenCode instance",
      data: projection(),
      settings: { projectDisabled: true },
      dispatches: 0,
    },
    {
      name: "a thread OpenCode just compacted on its own",
      data: projection(),
      completedCompactions: [compactionItem(NOW_MS)],
      dispatches: 0,
    },
  ])("wraps up $name shortly before the cache expires", (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const dispatched: Array<{ readonly text: string; readonly commandId: string }> = [];
      const done = yield* Deferred.make<void>();
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (...args) => {
            end(...args);
            if (span.name === "OpencodeCacheWrapupService.wrapUpWhenDue")
              Deferred.doneUnsafe(done, Effect.void);
          };
          return span;
        },
      });
      const withSettings = "settings" in scenario ? scenario.settings : undefined;
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.make(runCompletedEvent()),
          dispatch: (command) =>
            Effect.sync(() => {
              if (command.type === "message.dispatch") {
                dispatched.push({ text: command.text, commandId: command.commandId });
              }
              return { sequence: 1, storedEvents: [] };
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.succeed(scenario.data.thread),
          // The service reads completed compactions separately: they are not active items.
          getThreadRecords: (_threadId, _fields, options) =>
            Effect.succeed({
              ...scenario.data,
              turnItems: options?.turnItemTypes?.includes("compaction")
                ? "completedCompactions" in scenario
                  ? scenario.completedCompactions
                  : []
                : scenario.data.turnItems,
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            idleCompaction:
              withSettings !== undefined && "idleCompaction" in withSettings
                ? withSettings.idleCompaction
                : "onReturn",
            providerInstances: {
              [instanceId]: {
                driver: ProviderDriverKind.make("opencode"),
                enabled: true,
                config: {},
              },
            },
            projectSettingsOverrides:
              withSettings !== undefined && "projectDisabled" in withSettings
                ? {
                    [scenario.data.thread.projectId]: {
                      providerInstances: { [instanceId]: { enabled: false } },
                    },
                  }
                : {},
          }),
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* OpencodeCacheWrapupService.make;
        yield* service.start();
        yield* TestClock.adjust(19 * MINUTE_MS);
        yield* Deferred.await(done);
      }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
      expect(dispatched).toEqual(
        scenario.dispatches === 0
          ? []
          : [
              {
                text: OPENCODE_CACHE_WRAPUP_TEXT,
                commandId: `server:opencode-wrapup:${threadId}:${runId}`,
              },
            ],
      );
    }),
  );
});
