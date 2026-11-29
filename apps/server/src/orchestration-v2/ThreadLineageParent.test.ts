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
import * as Layer from "effect/Layer";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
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
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-lineage-parent" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const projectA = ProjectId.make("project:group-a");
const projectB = ProjectId.make("project:group-b");
const parent = ThreadId.make("thread:group-parent");
const sibling = ThreadId.make("thread:group-sibling");
const child = ThreadId.make("thread:group-child");
const elsewhere = ThreadId.make("thread:group-elsewhere");

const createThread = (threadId: ThreadId, projectId: ProjectId): OrchestrationV2Command => ({
  type: "thread.create",
  commandId: CommandId.make(`create-${threadId}`),
  threadId,
  projectId,
  title: threadId,
  modelSelection: { instanceId, model: "gpt-5.1-codex" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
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
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    return (yield* projections.getThread(threadId)).lineage;
  });

it.effect("groups a thread under another, replaces the parent, and removes it again", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;

    yield* orchestrator.dispatch(setParent(child, parent, "group-under-parent"));
    assert.deepEqual(yield* lineageOf(child), {
      parentThreadId: parent,
      relationshipToParent: "group",
      rootThreadId: parent,
    });
    // The sidebar reads shells, not full threads; the group must survive that path.
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    assert.equal((yield* projections.getThreadShell(child))?.lineage.relationshipToParent, "group");

    yield* orchestrator.dispatch(setParent(child, sibling, "group-under-sibling"));
    assert.equal((yield* lineageOf(child)).parentThreadId, sibling);

    yield* orchestrator.dispatch(setParent(child, null, "leave-group"));
    assert.deepEqual(yield* lineageOf(child), {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: child,
    });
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
    assert.equal((yield* lineageOf(parent)).parentThreadId, null);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("rejects a parent in another project and a detach from outside a group", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;

    const crossProject = yield* Effect.exit(
      orchestrator.dispatch(setParent(child, elsewhere, "group-across-projects")),
    );
    assert.isTrue(Exit.isFailure(crossProject));
    assert.equal((yield* lineageOf(child)).relationshipToParent, null);

    const notGrouped = yield* Effect.exit(
      orchestrator.dispatch(setParent(sibling, null, "leave-ungrouped")),
    );
    assert.isTrue(Exit.isFailure(notGrouped));
  }).pipe(Effect.provide(layerTest)),
);
