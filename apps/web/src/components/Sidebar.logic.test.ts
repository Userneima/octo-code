import { planFolderThreadReorder } from "@t3tools/client-runtime/state/thread-sort";
import { arrangeGroupedThreads } from "@t3tools/shared/threadGrouping";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
} from "@t3tools/client-runtime/state/thread-status";
import {
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  pinOrderKeyBetween,
  arrangeFoldersInProjectGroups,
  shownProjectGroupFolders,
  resolveContextDragThreadKeys,
  groupChildThreadsByParent,
  planProjectFolderDrop,
  resolveProjectFolderDropTargetAtY,
  resolveSidebarSweepKeys,
  resolveThreadStatusPill,
  resolveSidebarDropTarget,
  planSidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarGroupRowPresentation,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 2, 2)).toBe(true);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("planProjectFolderDrop", () => {
  const group = (projectKey: string, pinned = false, members = [projectKey]) => ({
    projectKey,
    pinned,
    memberProjects: members.map((physicalProjectKey) => ({ physicalProjectKey })),
  });
  const groups = [group("p", true), group("a", false, ["a1", "a2"]), group("b"), group("c")];

  it("lands after the target moving down and before it moving up", () => {
    expect(planProjectFolderDrop(groups, "a", "c")).toEqual({
      position: "after",
      currentOrder: ["p", "a1", "a2", "b", "c"],
      draggedKeys: ["a1", "a2"],
      targetKeys: ["c"],
    });
    expect(planProjectFolderDrop(groups, "c", "a")?.position).toBe("before");
  });

  it("refuses drops across the pinned line and onto itself", () => {
    expect(planProjectFolderDrop(groups, "b", "p")).toBeNull();
    expect(planProjectFolderDrop(groups, "p", "b")).toBeNull();
    expect(planProjectFolderDrop(groups, "b", "b")).toBeNull();
    expect(planProjectFolderDrop(groups, "missing", "b")).toBeNull();
  });
});

describe("resolveProjectFolderDropTargetAtY", () => {
  const folders = [
    { projectKey: "p1", pinned: true, top: 100, bottom: 180 },
    { projectKey: "p2", pinned: true, top: 188, bottom: 268 },
    { projectKey: "u1", pinned: false, top: 290, bottom: 370 },
    { projectKey: "u2", pinned: false, top: 378, bottom: 458 },
  ];

  it("matches headers and expanded thread spans while rejecting self and pin-line crosses", () => {
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 100)).toBe("p1");
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 160)).toBe("p1");
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 200)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 310)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "u2", 320)).toBe("u1");
    expect(resolveProjectFolderDropTargetAtY(folders, "u2", 120)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "missing", 120)).toBeNull();
  });

  it("covers the -top-1 drop line and top/bottom edge slop without intruding far outside", () => {
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 96)).toBe("p1");
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 84)).toBe("p1");
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 83)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "u1", 458 + 16)).toBe("u2");
    expect(resolveProjectFolderDropTargetAtY(folders, "u1", 458 + 17)).toBeNull();
  });

  it("splits inter-folder gaps at the midpoint and honors pin boundaries", () => {
    // Between p1 (bottom 180) and p2 (top 188), midpoint is 184.
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 183)).toBe("p1");
    expect(resolveProjectFolderDropTargetAtY(folders, "p2", 184)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "p1", 183)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "p1", 184)).toBe("p2");
    // Between p2 (bottom 268) and u1 (top 290), midpoint is 279; only same-pin side matches.
    expect(resolveProjectFolderDropTargetAtY(folders, "p1", 278)).toBe("p2");
    expect(resolveProjectFolderDropTargetAtY(folders, "p1", 279)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "u2", 278)).toBeNull();
    expect(resolveProjectFolderDropTargetAtY(folders, "u2", 279)).toBe("u1");
  });
});

describe("planFolderThreadReorder", () => {
  const sortKeys = new Map([
    ["a", "0aaaaaaaaab"],
    ["b", "0aaaaaaaaac"],
    ["c", "0aaaaaaaaad"],
    ["other", "mm"],
  ]);
  const stored = new Map<string, string | null>([
    ["a", null],
    ["b", null],
    ["c", null],
    ["other", "mm"],
  ]);

  it("freezes the whole folder as shown on its first drag", () => {
    const plan = planFolderThreadReorder({
      folderOrder: ["a", "b", "c"],
      activeKey: "c",
      overKey: "a",
      arranged: false,
      sortKeysById: sortKeys,
      storedKeysById: stored,
    });
    expect(plan?.order).toEqual(["c", "a", "b"]);
    expect(plan?.position).toBe("before");
    const keys = plan!.assignments.map(({ orderKey }) => orderKey);
    expect(plan!.assignments.map(({ id }) => id)).toEqual(["c", "a", "b"]);
    expect([...keys].sort()).toEqual(keys);
    expect(keys).not.toContain("mm");
    // A thread that arrives later keeps an implied leading-tier key, so it sorts first.
    expect(keys.every((key) => key > sortKeys.get("a")!)).toBe(true);
  });

  it("writes only the moved row once the folder is arranged", () => {
    const plan = planFolderThreadReorder({
      folderOrder: ["a", "b", "c"],
      activeKey: "a",
      overKey: "c",
      arranged: true,
      sortKeysById: sortKeys,
      storedKeysById: stored,
    });
    expect(plan?.order).toEqual(["b", "c", "a"]);
    expect(plan?.position).toBe("after");
    expect(plan?.assignments).toHaveLength(1);
    expect(plan!.assignments[0]!.id).toBe("a");
    expect(plan!.assignments[0]!.orderKey > sortKeys.get("c")!).toBe(true);
  });

  it("plans nothing for a drop on itself or outside the folder", () => {
    const input = { arranged: true, sortKeysById: sortKeys, storedKeysById: stored };
    expect(
      planFolderThreadReorder({ ...input, folderOrder: ["a", "b"], activeKey: "a", overKey: "a" }),
    ).toBeNull();
    expect(
      planFolderThreadReorder({ ...input, folderOrder: ["a", "b"], activeKey: "a", overKey: "c" }),
    ).toBeNull();
  });
});

describe("groupChildThreadsByParent", () => {
  const thread = (
    id: string,
    createdAt: string,
    parent: { id: string; delegated?: boolean } | null,
    archivedAt: string | null = null,
    creationSource: "provider" | "mcp" = "mcp",
  ) => ({
    source: { creationSource },
    environmentId: localEnvironmentId,
    id: ThreadId.make(id),
    createdAt,
    archivedAt,
    lineage: {
      parentThreadId: parent && !parent.delegated ? ThreadId.make(parent.id) : null,
      relationshipToParent: parent && !parent.delegated ? ("subagent" as const) : null,
      rootThreadId: ThreadId.make(parent?.id ?? id),
    },
    delegatedFrom: parent?.delegated
      ? {
          environmentId: EnvironmentId.make("environment-remote"),
          threadId: ThreadId.make(parent.id),
          title: "Parent",
        }
      : undefined,
  });

  it("lists live subagents under their parent, oldest first, and leaves out archived ones", () => {
    const groups = groupChildThreadsByParent([
      thread("parent", "2026-01-01T00:00:00.000Z", null),
      thread("late", "2026-01-01T00:02:00.000Z", { id: "parent" }),
      thread("early", "2026-01-01T00:01:00.000Z", { id: "parent" }),
      thread("gone", "2026-01-01T00:03:00.000Z", { id: "parent" }, "2026-01-02T00:00:00.000Z"),
      thread("remote-task", "2026-01-01T00:04:00.000Z", { id: "remote-parent", delegated: true }),
    ]);
    expect(groups.get("environment-local:parent")?.map((child) => child.id)).toEqual([
      "early",
      "late",
    ]);
    expect(groups.get("environment-remote:remote-parent")?.map((child) => child.id)).toEqual([
      "remote-task",
    ]);
    expect(groups.has("environment-local:early")).toBe(false);
  });

  it("leaves out a provider's own subagents, which take no messages", () => {
    const groups = groupChildThreadsByParent([
      thread("parent", "2026-01-01T00:00:00.000Z", null),
      thread("native", "2026-01-01T00:01:00.000Z", { id: "parent" }, null, "provider"),
      thread("delegated", "2026-01-01T00:02:00.000Z", { id: "parent" }),
      thread("only-native", "2026-01-01T00:03:00.000Z", { id: "other" }, null, "provider"),
    ]);
    expect(groups.get("environment-local:parent")?.map((child) => child.id)).toEqual(["delegated"]);
    expect(groups.has("environment-local:other")).toBe(false);
  });
});

describe("arrangeFoldersInProjectGroups", () => {
  const folder = (projectKey: string) => ({ group: { projectKey } });

  it("lists groups that show a folder in group order, then the ungrouped folders", () => {
    const sections = arrangeFoldersInProjectGroups(
      [folder("a"), folder("b"), folder("c"), folder("d")],
      [
        { id: "work", projectKeys: ["d", "b"] },
        { id: "empty", projectKeys: ["gone"] },
        { id: "school", projectKeys: ["c"] },
      ],
    );
    expect(
      sections.map((section) => [
        section.group?.id ?? null,
        section.folders.map((entry) => entry.group.projectKey),
      ]),
    ).toEqual([
      ["work", ["b", "d"]],
      ["school", ["c"]],
      [null, ["a"]],
    ]);
  });
});

describe("shownProjectGroupFolders", () => {
  const environmentId = EnvironmentId.make("env");
  const thread = (id: string) => ({ environmentId, id: ThreadId.make(id) });
  const key = (id: string) => scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));
  const folder = (projectKey: string, threadIds: readonly string[]) => ({
    group: { projectKey },
    threads: threadIds.map(thread),
  });
  const folders = [folder("a", ["a1", "a2"]), folder("b", ["b1"]), folder("c", ["c1"])];
  const rowOrder = (
    groups: ReadonlyArray<{ id: string; projectKeys: string[]; collapsed: boolean }>,
    routeThreadKey: string | null,
  ) =>
    arrangeFoldersInProjectGroups(folders, groups).flatMap((section) =>
      shownProjectGroupFolders(section, routeThreadKey).flatMap((entry) =>
        entry.threads.map((row) => scopedThreadKey(scopeThreadRef(row.environmentId, row.id))),
      ),
    );

  it("drops a closed group's folders from the row order, so a shift range skips them", () => {
    const order = rowOrder([{ id: "work", projectKeys: ["b"], collapsed: true }], null);
    expect(order).toEqual([key("a1"), key("a2"), key("c1")]);

    useThreadSelectionStore.getState().clearSelection();
    useThreadSelectionStore.getState().toggleThread(key("a1"));
    useThreadSelectionStore.getState().rangeSelectTo(key("c1"), order);
    expect([...useThreadSelectionStore.getState().selectedThreadKeys]).not.toContain(key("b1"));
    useThreadSelectionStore.getState().clearSelection();
  });

  it("keeps the folder holding the open thread in a closed group", () => {
    expect(rowOrder([{ id: "work", projectKeys: ["a", "b"], collapsed: true }], key("a2"))).toEqual(
      [key("a1"), key("a2"), key("c1")],
    );
  });

  it("lists open groups' rows in the order they are drawn", () => {
    expect(rowOrder([{ id: "work", projectKeys: ["c"], collapsed: false }], null)).toEqual([
      key("c1"),
      key("a1"),
      key("a2"),
      key("b1"),
    ]);
  });
});

describe("resolveContextDragThreadKeys", () => {
  const environmentId = EnvironmentId.make("env");
  const key = (id: string) => scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));
  const folders = [
    { group: { projectKey: "a" }, threads: [{ environmentId, id: ThreadId.make("a1") }] },
    { group: { projectKey: "b" }, threads: [{ environmentId, id: ThreadId.make("b1") }] },
  ];
  const shownKeys = (collapsed: boolean) =>
    new Set(
      arrangeFoldersInProjectGroups(folders, [{ id: "work", projectKeys: ["b"], collapsed }])
        .flatMap((section) => shownProjectGroupFolders(section, null))
        .flatMap((folder) =>
          folder.threads.map((row) => scopedThreadKey(scopeThreadRef(row.environmentId, row.id))),
        ),
    );

  it("leaves selected threads behind once their group is collapsed", () => {
    const selectedKeys = new Set([key("a1"), key("b1")]);
    expect(
      resolveContextDragThreadKeys({
        draggedKey: key("a1"),
        selectedKeys,
        shownKeys: shownKeys(false),
        fromSearch: false,
      }),
    ).toEqual([key("a1"), key("b1")]);
    expect(
      resolveContextDragThreadKeys({
        draggedKey: key("a1"),
        selectedKeys,
        shownKeys: shownKeys(true),
        fromSearch: false,
      }),
    ).toEqual([key("a1")]);
  });

  it("carries only the dragged row when it is outside the selection or a search result", () => {
    const selectedKeys = new Set([key("a1"), key("b1")]);
    const shown = shownKeys(false);
    expect(
      resolveContextDragThreadKeys({
        draggedKey: key("c1"),
        selectedKeys,
        shownKeys: shown,
        fromSearch: false,
      }),
    ).toEqual([key("c1")]);
    expect(
      resolveContextDragThreadKeys({
        draggedKey: key("a1"),
        selectedKeys,
        shownKeys: shown,
        fromSearch: true,
      }),
    ).toEqual([key("a1")]);
  });
});

describe("sidebar thread grouping", () => {
  const arrange = (
    rows: ReadonlyArray<{ readonly id: string; readonly parentId: string | null }>,
  ) =>
    arrangeGroupedThreads({
      threads: rows,
      keyOf: (row) => row.id,
      parentKeyOf: (row) => row.parentId,
    });

  it("moves a grouped thread under its parent and one level of nesting per group", () => {
    const arranged = arrange([
      { id: "newest", parentId: null },
      { id: "child", parentId: "parent" },
      { id: "parent", parentId: null },
      { id: "grandchild", parentId: "child" },
      { id: "other", parentId: null },
    ]);

    expect(arranged.threads.map((row) => row.id)).toEqual([
      "newest",
      "parent",
      "child",
      "grandchild",
      "other",
    ]);
    expect(arranged.depthByKey.get("child")).toBe(1);
    expect(arranged.depthByKey.get("grandchild")).toBe(2);
    expect(arranged.depthByKey.has("parent")).toBe(false);
    expect(arranged.parentKeyByKey.get("child")).toBe("parent");
    expect(arranged.parentKeyByKey.get("grandchild")).toBe("child");
  });

  it("keeps the sorted place but stays indented when the parent is in another section", () => {
    const arranged = arrange([
      { id: "first", parentId: null },
      { id: "orphan", parentId: "settled-parent" },
      { id: "second", parentId: null },
    ]);

    expect(arranged.threads.map((row) => row.id)).toEqual(["first", "orphan", "second"]);
    expect(arranged.depthByKey.get("orphan")).toBe(1);
    expect(arranged.parentKeyByKey.get("orphan")).toBe("settled-parent");
  });

  it("leaves every row once when the parent chain repeats", () => {
    const arranged = arrange([
      { id: "a", parentId: "b" },
      { id: "b", parentId: "a" },
    ]);

    expect(arranged.threads.map((row) => row.id).toSorted()).toEqual(["a", "b"]);
  });
});

describe("grouped row presentation", () => {
  const presentation = (input: {
    depth: number;
    rowSection: "active" | "settled";
    parentSection: "active" | "settled" | null;
    parentTitle: string | null;
    parentArchived?: boolean;
  }) => resolveSidebarGroupRowPresentation({ parentArchived: false, ...input });

  it("indents without a label while the parent sits in the same section", () => {
    expect(
      presentation({
        depth: 1,
        rowSection: "active",
        parentSection: "active",
        parentTitle: "Parent",
      }),
    ).toEqual({ depth: 1, label: null, title: null });
  });

  it("names the parent when it is in another section", () => {
    expect(
      presentation({
        depth: 1,
        rowSection: "active",
        parentSection: "settled",
        parentTitle: "Parent",
      }),
    ).toEqual({ depth: 1, label: "under", title: "Parent" });
  });

  it("stops indenting and says the parent is archived", () => {
    expect(
      presentation({
        depth: 1,
        rowSection: "active",
        parentSection: null,
        parentTitle: "Parent",
        parentArchived: true,
      }),
    ).toEqual({ depth: 0, label: "archived", title: "Parent" });
  });

  it("degrades to a normal row when the parent is not loaded", () => {
    expect(
      presentation({ depth: 1, rowSection: "active", parentSection: null, parentTitle: null }),
    ).toEqual({ depth: 0, label: null, title: null });
  });
});
