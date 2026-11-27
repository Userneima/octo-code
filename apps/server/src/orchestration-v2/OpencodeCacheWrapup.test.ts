import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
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

import {
  OPENCODE_CACHE_WRAPUP_TEXT,
  opencodeCacheWrapupWindow,
  type OpencodeCacheWrapupRecords,
} from "./OpencodeCacheWrapup.ts";

const NOW_MS = Date.parse("2026-11-26T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("opencode-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("opencode");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "opencode-go/deepseek-v4.1-flash" };

function records(
  usage: {
    readonly usedTokens?: number;
    readonly maxTokens?: number | null;
    readonly cacheTtlMs?: number | null;
    readonly updatedAtMs?: number;
  } = {},
  overrides: {
    readonly driver?: string;
    readonly messageText?: string;
    readonly messageCreatedBy?: "user" | "agent";
    readonly messageAttachments?: number;
  } = {},
): { -readonly [Key in keyof OpencodeCacheWrapupRecords]: OpencodeCacheWrapupRecords[Key] } {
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
        text: overrides.messageText ?? "Explain this code",
        attachments:
          overrides.messageAttachments === undefined
            ? []
            : (Array.from({ length: overrides.messageAttachments }, (_, index) => ({
                id: `attachment-${index}`,
              })) as never),
        streaming: false,
        createdBy: overrides.messageCreatedBy ?? "user",
        creationSource: overrides.messageCreatedBy === "agent" ? "server" : "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make(overrides.driver ?? "opencode"),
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
          usedTokens: usage.usedTokens ?? 250_000,
          maxTokens: usage.maxTokens === undefined ? 400_000 : usage.maxTokens,
          ...(usage.cacheTtlMs === null
            ? {}
            : { promptCacheTtlMs: usage.cacheTtlMs ?? 20 * MINUTE_MS }),
          updatedAt: DateTime.formatIso(at(usage.updatedAtMs ?? -MINUTE_MS)),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

describe("opencodeCacheWrapupWindow", () => {
  it("opens shortly before the estimated cache expiry", () => {
    const TTL = 24 * 60 * MINUTE_MS;
    const data = records({ cacheTtlMs: TTL });
    const expiry = NOW_MS - MINUTE_MS + TTL;
    const window = opencodeCacheWrapupWindow(data, expiry - 3 * MINUTE_MS);
    expect(window).toEqual({
      runId,
      startMs: expiry - 2 * MINUTE_MS,
      endMs: expiry,
    });
    // At the lead-in it is due, and until then the service waits rather than giving up.
    expect(opencodeCacheWrapupWindow(data, expiry - 2 * MINUTE_MS)).toEqual(window);
  });

  it("skips a turn whose usage says nothing about when the cache expires", () => {
    const data = records({ cacheTtlMs: null });
    expect(opencodeCacheWrapupWindow(data, NOW_MS)).toBeNull();
  });

  it("stops once the estimated cache has expired", () => {
    const data = records({ cacheTtlMs: 24 * 60 * MINUTE_MS });
    expect(opencodeCacheWrapupWindow(data, NOW_MS + 24 * 60 * MINUTE_MS)).toBeNull();
  });

  it("skips small contexts, other providers, switched threads, and the wrap-up's own turn", () => {
    expect(opencodeCacheWrapupWindow(records({ usedTokens: 199_999 }), NOW_MS)).toBeNull();
    // A 200K window wraps up at 80% full, below the flat 200K.
    expect(
      opencodeCacheWrapupWindow(records({ usedTokens: 170_000, maxTokens: 200_000 }), NOW_MS),
    ).not.toBeNull();
    expect(opencodeCacheWrapupWindow(records({}, { driver: "claudeAgent" }), NOW_MS)).toBeNull();
    expect(
      opencodeCacheWrapupWindow(
        records({}, { messageText: OPENCODE_CACHE_WRAPUP_TEXT, messageCreatedBy: "agent" }),
        NOW_MS,
      ),
    ).toBeNull();
    expect(opencodeCacheWrapupWindow(records({}, { messageText: "/compact" }), NOW_MS)).toBeNull();
    // Only the exact, attachment-free prompt the adapters compact is skipped.
    expect(
      opencodeCacheWrapupWindow(records({}, { messageText: "/COMPACT" }), NOW_MS),
    ).not.toBeNull();
    expect(
      opencodeCacheWrapupWindow(
        records({}, { messageText: "/compact", messageAttachments: 1 }),
        NOW_MS,
      ),
    ).not.toBeNull();
    const otherInstance = records({});
    otherInstance.thread = {
      ...otherInstance.thread,
      providerInstanceId: ProviderInstanceId.make("opencode-work"),
    };
    expect(opencodeCacheWrapupWindow(otherInstance, NOW_MS)).toBeNull();
    const archived = records({});
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(opencodeCacheWrapupWindow(archived, NOW_MS)).toBeNull();
  });

  it("treats a compaction newer than the usage as the current context", () => {
    const compaction = (completedAtMs: number) => ({
      id: TurnItemId.make(`compaction-${completedAtMs}`),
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
    });
    const afterUsage = records({ updatedAtMs: -10 * MINUTE_MS });
    afterUsage.completedCompactions = [compaction(-5 * MINUTE_MS)];
    expect(opencodeCacheWrapupWindow(afterUsage, NOW_MS)).toBeNull();
    // Usage reported after the compaction describes the compacted context.
    const beforeUsage = records({ updatedAtMs: -5 * MINUTE_MS });
    beforeUsage.completedCompactions = [compaction(-10 * MINUTE_MS)];
    expect(opencodeCacheWrapupWindow(beforeUsage, NOW_MS)).not.toBeNull();
  });

  it("skips a thread with background work still to report", () => {
    const data = records({});
    data.turnItems = [
      {
        id: TurnItemId.make("background-item"),
        threadId,
        runId,
        nodeId: NodeId.make("background-node"),
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: "make build",
        startedAt: at(-MINUTE_MS),
        completedAt: null,
        updatedAt: at(-MINUTE_MS),
        type: "command_execution",
        input: "make build",
      },
    ];
    expect(opencodeCacheWrapupWindow(data, NOW_MS)).toBeNull();
  });
});
