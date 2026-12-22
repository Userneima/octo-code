import { assert, it } from "@effect/vitest";
import {
  CommandId,
  type OrchestrationV2Command,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for thread grouping"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
// Holds both threads' second read (the ancestor walk) until both arrive, so a run without the
// lineage lock reads the pre-change chain on both sides. With the lock the second command cannot
// start, the first read times out, and the second then sees the committed edge.
const groupReadGate = {
  armed: false,
  readsByFiber: new Map<number, number>(),
  ancestorReads: 0,
};
const layerTest = ProviderReplayHarness.layerWithRegistry(
  { name: "thread-lineage-parent" },
  ProviderAdapterRegistry.layerFromAdapters([adapter]),
  {
    databaseLayer: layerDatabase,
    runEffectWorker: false,
    wrapProjectionStore: (store) => ({
      ...store,
      getThread: (threadId) =>
        Effect.gen(function* () {
          if (!groupReadGate.armed || (threadId !== parent && threadId !== sibling)) {
            return yield* store.getThread(threadId);
          }
          // Each command reads its own thread first and the ancestor second; hold both
          // ancestor reads until both are in flight.
          const fiberId = yield* Effect.fiberId;
          const read = (groupReadGate.readsByFiber.get(fiberId) ?? 0) + 1;
          groupReadGate.readsByFiber.set(fiberId, read);
          // The read itself happens first, so both sides hold pre-change snapshots when the
          // second command is allowed to continue.
          const value = yield* store.getThread(threadId);
          if (read !== 2) return value;
          groupReadGate.ancestorReads += 1;
          if (groupReadGate.ancestorReads < 2) {
            // Give the peer 50 scheduler turns with the pre-change snapshot still in hand.
            // Under the lineage lock the peer cannot start, so this also has to finish here.
            yield* Effect.replicateEffect(50)(Effect.yieldNow);
          }
          return value;
        }),
    }),
  },
);

const projectA = ProjectId.make("project:group-a");
const projectB = ProjectId.make("project:group-b");
const parent = ThreadId.make("thread:group-parent");
const sibling = ThreadId.make("thread:group-sibling");
const child = ThreadId.make("thread:group-child");
const elsewhere = ThreadId.make("thread:group-elsewhere");

const createThread = (
  threadId: ThreadId,
  projectId: ProjectId,
  worktreePath: string | null = null,
): OrchestrationV2Command => ({
  type: "thread.create",
  commandId: CommandId.make(`create-${threadId}`),
  threadId,
  projectId,
  title: threadId,
  modelSelection: { instanceId, model: "gpt-5.1-codex" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath,
  createdBy: "user",
  creationSource: "web",
});

const setParent = (
  threadId: ThreadId,
  parentThreadId: ThreadId | null,
  commandId: string,
): OrchestrationV2Command => ({
  type: "thread.lineage-parent.set",
  commandId: CommandId.make(commandId),
  threadId,
  parentThreadId,
});

const setup = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch(createThread(parent, projectA));
  yield* orchestrator.dispatch(createThread(sibling, projectA));
  yield* orchestrator.dispatch(createThread(child, projectA));
  yield* orchestrator.dispatch(createThread(elsewhere, projectB));
  return orchestrator;
});

const lineageOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return (yield* orchestrator.getThreadProjection(threadId)).thread.lineage;
  });

const shellOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.getThreadShell(threadId);
  });

it.effect("groups a thread under another, replaces the parent, and removes it again", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;

    yield* orchestrator.dispatch(setParent(child, parent, "group-under-parent"));
    assert.deepEqual(yield* lineageOf(child), {
      parentThreadId: null,
      relationshipToParent: null,
      groupParentThreadId: parent,
      rootThreadId: child,
    });

    yield* orchestrator.dispatch(setParent(child, sibling, "group-under-sibling"));
    assert.equal((yield* lineageOf(child)).groupParentThreadId, sibling);

    yield* orchestrator.dispatch(setParent(child, null, "leave-group"));
    assert.deepEqual(yield* lineageOf(child), {
      parentThreadId: null,
      relationshipToParent: null,
      groupParentThreadId: null,
      rootThreadId: child,
    });
    // The sidebar reads shells, not full threads; the grouping must survive that path.
    assert.equal((yield* shellOf(child))?.lineage.groupParentThreadId, null);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("rejects grouping under itself or under a thread that already sits below it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;
    yield* orchestrator.dispatch(setParent(child, parent, "group-child-under-parent"));

    const itself = yield* Effect.exit(
      orchestrator.dispatch(setParent(parent, parent, "group-parent-under-itself")),
    );
    assert.isTrue(Exit.isFailure(itself));

    const cycle = yield* Effect.exit(
      orchestrator.dispatch(setParent(parent, child, "group-parent-under-child")),
    );
    assert.isTrue(Exit.isFailure(cycle));
    assert.equal((yield* lineageOf(parent)).groupParentThreadId, null);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("rejects a parent in another project", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;

    const crossProject = yield* Effect.exit(
      orchestrator.dispatch(setParent(child, elsewhere, "group-across-projects")),
    );
    assert.isTrue(Exit.isFailure(crossProject));
    assert.equal((yield* lineageOf(child)).groupParentThreadId, null);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("serializes mutual grouping so two commands cannot close a cycle", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;
    groupReadGate.armed = true;
    groupReadGate.readsByFiber.clear();
    groupReadGate.ancestorReads = 0;
    const [first, second] = yield* Effect.all(
      [
        orchestrator
          .dispatch(setParent(parent, sibling, "concurrent-parent-under-sibling"))
          .pipe(Effect.exit),
        orchestrator
          .dispatch(setParent(sibling, parent, "concurrent-sibling-under-parent"))
          .pipe(Effect.exit),
      ],
      { concurrency: "unbounded" },
    );

    assert.isAtLeast(groupReadGate.ancestorReads, 2, "both commands walked the ancestor chain");
    assert.isTrue(Exit.isFailure(first) || Exit.isFailure(second));
    const parentGroup = (yield* lineageOf(parent)).groupParentThreadId;
    const siblingGroup = (yield* lineageOf(sibling)).groupParentThreadId;
    assert.isFalse(parentGroup === sibling && siblingGroup === parent);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("grouping leaves roots and the family query alone, including an existing side chat", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;
    const familyParent = ThreadId.make("thread:group-family-parent");
    const sideChat = ThreadId.make("thread:group-family-side-chat");
    yield* orchestrator.dispatch(createThread(familyParent, projectA, "/tmp/thread-group-family"));
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("group-family-side-chat"),
      createdBy: "user",
      creationSource: "web",
      sourceThreadId: familyParent,
      targetThreadId: sideChat,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
    });
    const familyIds = () =>
      Effect.gen(function* () {
        const snapshot = yield* Effect.flatten(
          orchestrator.readShellSnapshot({ familyOf: familyParent }),
        );
        return [...snapshot.threads, ...snapshot.archivedThreads]
          .map((thread) => thread.id)
          .toSorted((left, right) => left.localeCompare(right));
      });
    const before = yield* familyIds();
    assert.includeMembers(before, [familyParent, sideChat]);

    yield* orchestrator.dispatch(setParent(familyParent, parent, "group-family-parent"));
    assert.deepEqual(yield* familyIds(), before);

    const parentLineage = yield* lineageOf(familyParent);
    const sideChatLineage = yield* lineageOf(sideChat);
    assert.equal(parentLineage.rootThreadId, familyParent);
    assert.equal(sideChatLineage.rootThreadId, familyParent);
    assert.equal(parentLineage.groupParentThreadId, parent);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps a converted side chat outside the former parent's archive and family", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;
    const side = ThreadId.make("side");
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("create-side"),
      createdBy: "user",
      creationSource: "web",
      sourceThreadId: parent,
      targetThreadId: side,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
    });
    yield* orchestrator.dispatch({
      type: "thread.make-independent",
      commandId: CommandId.make("side-independent"),
      threadId: side,
    });
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive-old-parent"),
      threadId: parent,
    });
    const converted = yield* shellOf(side);
    assert.equal(converted?.lineage.rootThreadId, side);
    assert.isNull(converted?.lineage.parentThreadId);
    assert.notEqual(converted?.lineage.sideChat, true);
    assert.isNull(converted?.archivedAt);
    const family = yield* Effect.flatten(orchestrator.readShellSnapshot({ familyOf: side }));
    assert.sameMembers(
      family.threads.map((thread) => thread.id),
      [side],
    );
  }).pipe(Effect.provide(layerTest)),
);
