import {
  AgentError,
  type AgentId,
  AgentItem,
  type AgentSaveItemInput,
  type ThreadId,
} from "@t3tools/contracts";
import { compareAgentItems, isOpenAgentItem } from "@t3tools/shared/agentChats";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as AgentStateFile from "./AgentStateFile.ts";

const MAX_OPEN_ITEMS = 100;
/** Closed items kept per agent; older ones are dropped. */
const MAX_CLOSED_ITEMS = 100;
const SNAPSHOT_CLOSED_ITEMS = 20;

const PersistedItems = Schema.Struct({
  version: Schema.Literal(1),
  /** The last number each agent used, so a dropped item's number never comes back. */
  lastNumbers: Schema.Record(Schema.String, Schema.Int),
  items: Schema.Array(AgentItem),
});
type PersistedItems = typeof PersistedItems.Type;

/** Agents' items live in their own file, so progress never ends up in MEMORY.md. */
export class AgentItemsStore extends Context.Service<
  AgentItemsStore,
  {
    readonly list: (agentId: AgentId) => Effect.Effect<ReadonlyArray<AgentItem>>;
    /** Every open item and each agent's most recently closed ones. */
    readonly snapshot: Effect.Effect<ReadonlyArray<AgentItem>>;
    readonly changes: Stream.Stream<void>;
    readonly save: (
      input: AgentSaveItemInput & { readonly threadId: ThreadId | null },
    ) => Effect.Effect<AgentItem, AgentError>;
    readonly removeAgent: (agentId: AgentId) => Effect.Effect<void, AgentError>;
  }
>()("t3/agents/AgentItemsStore") {}

const invalid = (message: string) => new AgentError({ reason: "invalid", message });

const make = Effect.gen(function* () {
  const file = yield* AgentStateFile.open("items.json", PersistedItems, {
    version: 1,
    lastNumbers: {},
    items: [],
  });
  const state = yield* Ref.make<PersistedItems>(file.initial);
  const lock = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);

  const commit = Effect.fn("AgentItemsStore.commit")(function* (next: PersistedItems) {
    yield* file.write(next);
    yield* Ref.set(state, next);
    yield* PubSub.publish(changes, undefined);
  });

  const save = Effect.fn("AgentItemsStore.save")(function* (
    input: AgentSaveItemInput & { readonly threadId: ThreadId | null },
  ) {
    const current = yield* Ref.get(state);
    const own = current.items.filter((item) => item.agentId === input.agentId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const existing =
      input.number === undefined ? undefined : own.find((item) => item.number === input.number);
    if (input.number !== undefined && existing === undefined) {
      return yield* new AgentError({
        reason: "not_found",
        message: `This agent has no item #${input.number}.`,
      });
    }
    const title = input.title ?? existing?.title;
    if (title === undefined) return yield* invalid("A new item needs a title.");
    const status = input.status ?? existing?.status ?? "planned";
    const note =
      input.note ??
      // A note says why the item is in its status, so it does not outlive a change of status.
      (existing !== undefined && existing.status === status ? existing.note : "");
    if ((status === "waiting" || status === "needs_you") && note.trim() === "") {
      return yield* invalid(
        status === "waiting"
          ? "Say in `note` what the item waits on."
          : "Put the question for the user in `note`.",
      );
    }
    const lastNumber = current.lastNumbers[input.agentId] ?? 0;
    const item: AgentItem = {
      agentId: input.agentId,
      number: existing?.number ?? lastNumber + 1,
      title,
      description: input.description ?? existing?.description ?? "",
      doneMeans: input.doneMeans ?? existing?.doneMeans ?? "",
      status,
      note,
      threadId: input.threadId ?? existing?.threadId ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const open = own.filter(isOpenAgentItem);
    if (
      isOpenAgentItem(item) &&
      (existing === undefined || !isOpenAgentItem(existing)) &&
      open.length >= MAX_OPEN_ITEMS
    ) {
      return yield* invalid(
        `This agent already has ${MAX_OPEN_ITEMS} open items. Close finished ones first.`,
      );
    }
    const nextOwn = [...own.filter((candidate) => candidate.number !== item.number), item].toSorted(
      compareAgentItems,
    );
    const nextOpen = nextOwn.filter(isOpenAgentItem);
    yield* commit({
      version: 1,
      lastNumbers: {
        ...current.lastNumbers,
        [input.agentId]: Math.max(lastNumber, item.number),
      },
      items: [
        ...current.items.filter((candidate) => candidate.agentId !== input.agentId),
        ...nextOpen,
        ...nextOwn.slice(nextOpen.length, nextOpen.length + MAX_CLOSED_ITEMS),
      ],
    });
    return item;
  }, lock.withPermits(1));

  const list = Effect.fn("AgentItemsStore.list")(function* (agentId: AgentId) {
    return (yield* Ref.get(state)).items.filter((item) => item.agentId === agentId);
  });

  const removeAgent = Effect.fn("AgentItemsStore.removeAgent")(function* (agentId: AgentId) {
    const current = yield* Ref.get(state);
    if (!current.items.some((item) => item.agentId === agentId)) return;
    yield* commit({
      ...current,
      items: current.items.filter((item) => item.agentId !== agentId),
    });
  }, lock.withPermits(1));

  return AgentItemsStore.of({
    list,
    snapshot: Ref.get(state).pipe(
      Effect.map(({ items }) => {
        const closed = new Map<AgentId, number>();
        return items.filter((item) => {
          if (isOpenAgentItem(item)) return true;
          const seen = closed.get(item.agentId) ?? 0;
          closed.set(item.agentId, seen + 1);
          return seen < SNAPSHOT_CLOSED_ITEMS;
        });
      }),
    ),
    changes: Stream.fromPubSub(changes),
    save,
    removeAgent,
  });
});

export const layer = Layer.effect(AgentItemsStore, make);
