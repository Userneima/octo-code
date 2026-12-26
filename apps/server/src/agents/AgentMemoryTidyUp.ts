// @effect-diagnostics nodeBuiltinImport:off -- a stable per-agent start offset, not security.
import * as NodeCrypto from "node:crypto";

import {
  AgentError,
  AgentId,
  type AgentMemoryTidyUp as AgentMemoryTidyUpRecord,
  type AgentProfile,
  IsoDateTime,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import { isAgentChat } from "@t3tools/shared/agentChats";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { localNow } from "../scheduling/LocalZone.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  appendNoteLines,
  checkTidyUpOperations,
  hasMovableMemory,
  type MovedLine,
  removeMovedLines,
  removeNoteLines,
  restoreMovedLines,
  type TidyUpChat,
  tidyUpPrompt,
} from "./AgentMemoryTidyUpOps.ts";
import * as AgentRegistryStore from "./AgentRegistryStore.ts";
import * as AgentStateFile from "./AgentStateFile.ts";

// Hours, spread and limits follow Orca's nightly bot tidy-up (github.com/stablyai/orca, MIT,
// Copyright (c) 2026 Lovecast Inc.).
const NIGHT_HOUR = 3;
/** Agents start spread over this long, so they do not all spend quota in one minute. */
const START_SPREAD_MS = 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const BUSY_RETRY_MS = 5 * 60 * 1_000;
/** How far back an agent's first tidy-up reads its chats. */
const FIRST_READ_MS = 7 * DAY_MS;
const RUN_LIMIT = "10 minutes";
const MAX_CHATS = 20;
const MESSAGES_PER_CHAT = 60;
/** Failed nights in a row that turn the schedule off. */
const FAILURES_TO_TURN_OFF = 10;

const Moved = Schema.Struct({
  raw: Schema.String,
  note: Schema.String,
  after: Schema.NullOr(Schema.String),
  /** False when the note already held the line, so an undo leaves it there. */
  appended: Schema.Boolean,
});

const AgentState = Schema.Struct({
  agentId: AgentId,
  /** When a tidy-up last ran, or last found nothing to do. */
  checkedAt: IsoDateTime,
  /** Chats are read from here on: when the last tidy-up that finished started. */
  readFrom: IsoDateTime,
  last: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      finishedAt: IsoDateTime,
      moved: Schema.Array(Moved),
      undone: Schema.Boolean,
    }),
  ),
  /** Overnight failures in a row, up to the latest run. */
  failures: Schema.optionalKey(Schema.Struct({ count: Schema.Number, message: Schema.String })),
});
type AgentState = typeof AgentState.Type;

const PersistedState = Schema.Struct({
  version: Schema.Literal(1),
  agents: Schema.Array(AgentState),
});

export class AgentMemoryTidyUp extends Context.Service<
  AgentMemoryTidyUp,
  {
    readonly snapshot: Effect.Effect<ReadonlyArray<AgentMemoryTidyUpRecord>>;
    readonly changes: Stream.Stream<void>;
    /** Both return how many lines moved. */
    readonly run: (agent: AgentProfile) => Effect.Effect<number, AgentError>;
    readonly undo: (agent: AgentProfile) => Effect.Effect<number, AgentError>;
    /** Ends a streak of failures, as when the owner turns the schedule on again. */
    readonly clearFailures: (agentId: AgentId) => Effect.Effect<void, AgentError>;
    readonly removeAgent: (agentId: AgentId) => Effect.Effect<void, AgentError>;
    /** The lines the latest tidy-up moved, for whoever may read the agent's files. */
    readonly lastMoved: (
      agentId: AgentId,
    ) => Effect.Effect<{ readonly id: string; readonly lines: ReadonlyArray<string> } | null>;
  }
>()("t3/agents/AgentMemoryTidyUp") {}

const startOffsetMs = (agentId: AgentId): number =>
  NodeCrypto.createHash("sha256").update(agentId).digest().readUInt32BE(0) % START_SPREAD_MS;

/** The start of the night `now` falls in or after. */
const nightStart = (now: DateTime.Zoned): number => {
  const today = DateTime.setParts(now, { hour: NIGHT_HOUR, minute: 0, second: 0, millisecond: 0 });
  const start = DateTime.toEpochMillis(today);
  return start <= DateTime.toEpochMillis(now)
    ? start
    : DateTime.toEpochMillis(DateTime.subtract(today, { days: 1 }));
};

const isOwnerMessage = (
  message: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "notification" | "scheduledTaskId"
  >,
): boolean =>
  message.createdBy === "user" &&
  message.notification === undefined &&
  message.scheduledTaskId === undefined;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* AgentRegistryStore.AgentRegistryStore;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const scheduler = yield* Scheduler.Scheduler;
  const file = yield* AgentStateFile.open("tidy-up.json", PersistedState, {
    version: 1,
    agents: [],
  });
  const state = yield* Ref.make<ReadonlyArray<AgentState>>(file.initial.agents);
  const runLock = yield* Semaphore.make(1);
  const stateLock = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);

  const find = (agentId: AgentId) =>
    Ref.get(state).pipe(
      Effect.map((agents) => agents.find((candidate) => candidate.agentId === agentId)),
    );
  /** `change` sees the entry as it is under the lock; undefined leaves it, null removes it. */
  const commitWith = (
    agentId: AgentId,
    change: (entry: AgentState | undefined) => AgentState | null | undefined,
  ) =>
    stateLock.withPermits(1)(
      Effect.gen(function* () {
        const next = change(yield* find(agentId));
        if (next === undefined) return;
        const others = (yield* Ref.get(state)).filter((entry) => entry.agentId !== agentId);
        const agents = next === null ? others : [...others, next];
        yield* file.write({ version: 1, agents });
        yield* Ref.set(state, agents);
        yield* PubSub.publish(changes, undefined);
      }),
    );

  const commit = (agentId: AgentId, next: AgentState | null) => commitWith(agentId, () => next);

  const firstState = (agentId: AgentId, now: number): AgentState => ({
    agentId,
    checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    readFrom: DateTime.formatIso(DateTime.makeUnsafe(now - FIRST_READ_MS)),
    last: null,
  });

  const chatShells = (agent: AgentProfile) =>
    threads.getShellSnapshot({ projectId: agent.projectId, worktreePath: agent.folderPath }).pipe(
      Effect.map((snapshot) => snapshot.threads.filter((thread) => isAgentChat(agent, thread))),
      Effect.mapError(
        () => new AgentError({ reason: "orchestration", message: "Could not read its chats." }),
      ),
    );

  const readChats = Effect.fn("AgentMemoryTidyUp.readChats")(function* (
    agent: AgentProfile,
    from: number,
  ) {
    const activeAt = (shell: { readonly latestUserMessageAt: DateTime.Utc | null }) =>
      shell.latestUserMessageAt === null ? 0 : DateTime.toEpochMillis(shell.latestUserMessageAt);
    const active = (yield* chatShells(agent))
      .filter((shell) => activeAt(shell) > from)
      .toSorted((a, b) => activeAt(b) - activeAt(a))
      .slice(0, MAX_CHATS);
    const chats = yield* Effect.forEach(active, (shell) =>
      threads
        .getThreadRecords(shell.id, ["messages"], {
          recentMessageLimit: MESSAGES_PER_CHAT,
          messageRoles: ["user", "assistant"],
        })
        .pipe(
          Effect.map(({ messages }): TidyUpChat => {
            const asks = messages.filter((message) => message.role === "user");
            const others = new Set(
              asks.filter((message) => !isOwnerMessage(message)).map(({ runId }) => runId),
            );
            // A reply counts only in a turn the owner alone wrote in: other turns can carry text
            // from subagents, schedules and web pages.
            const ownerRuns = new Set(
              asks
                .filter(isOwnerMessage)
                .flatMap(({ runId }) => (others.has(runId) ? [] : [runId])),
            );
            return {
              title: shell.title,
              lines: messages
                .filter(
                  (message) =>
                    !message.streaming &&
                    message.text.trim() !== "" &&
                    DateTime.toEpochMillis(message.createdAt) > from &&
                    (message.role === "user"
                      ? isOwnerMessage(message)
                      : message.runId !== null && ownerRuns.has(message.runId)),
                )
                .map((message) => ({ byOwner: message.role === "user", text: message.text })),
            };
          }),
          Effect.mapError(
            () => new AgentError({ reason: "orchestration", message: "Could not read a chat." }),
          ),
        ),
    );
    return chats.filter((chat) => chat.lines.some((line) => line.byOwner));
  });

  const tidy = Effect.fn("AgentMemoryTidyUp.tidy")(function* (
    agent: AgentProfile,
    options: { readonly onlyWithNewChats: boolean },
  ) {
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const previous =
      (yield* find(agent.id)) ?? firstState(agent.id, DateTime.toEpochMillis(yield* DateTime.now));
    const chats = yield* readChats(agent, Date.parse(previous.readFrom));
    const { failures: _, ...settled } = previous;
    const before = (yield* store.readAgentFiles(agent.id)).memory.content;
    if ((options.onlyWithNewChats && chats.length === 0) || !hasMovableMemory(before)) {
      yield* commit(agent.id, { ...settled, checkedAt: startedAt });
      return 0;
    }
    const notes = yield* store.readMemoryNotes(agent);
    const { textGenerationModelSelection } = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () => new AgentError({ reason: "io", message: "Could not read the settings." }),
      ),
    );
    const { operations } = yield* Effect.gen(function* () {
      // Providers run in a working directory; this run must not read or change the agent's own.
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-memory-tidy-up-" });
      return yield* textGeneration.generateAgentMemoryTidyUp({
        cwd,
        prompt: tidyUpPrompt({ memory: before, notes, chats }),
        modelSelection: textGenerationModelSelection,
      });
    }).pipe(
      Effect.scoped,
      Effect.timeout(RUN_LIMIT),
      Effect.mapError(
        (cause) =>
          new AgentError({
            reason: "io",
            message: `The memory tidy-up could not run: ${cause.message}`,
          }),
      ),
    );
    const { moves, skipped, unusable } = checkTidyUpOperations(before, operations);
    if (skipped.length > 0) {
      yield* Effect.logInfo("Skipped memory tidy-up operations", { agentId: agent.id, skipped });
    }
    if (unusable !== null) {
      return yield* new AgentError({
        reason: "invalid",
        message: `The memory tidy-up gave no change that fits: ${unusable}`,
      });
    }
    return yield* Effect.gen(function* () {
      // Chats go on during the run, so the lines leave the file as it is now.
      const current = (yield* store.readAgentFiles(agent.id)).memory.content;
      const { memory, moved } = removeMovedLines(current, moves);
      if (moved.length === 0) {
        yield* commit(agent.id, { ...settled, checkedAt: startedAt, readFrom: startedAt });
        return 0;
      }
      // The notes get the lines first: a failure in between leaves a copy, never a loss.
      const appended = new Set<string>();
      for (const note of new Set(moved.map((line) => line.note))) {
        const raws = moved.filter((line) => line.note === note).map((line) => line.raw);
        yield* store.editMemoryNote(agent, note, (text) => {
          const result = appendNoteLines(note, text, raws);
          for (const raw of result.appended) appended.add(raw);
          return result.text;
        });
      }
      yield* store.writeAgentFile({
        agentId: agent.id,
        fileName: "MEMORY.md",
        content: memory,
        expectedContent: current,
      });
      yield* commit(agent.id, {
        agentId: agent.id,
        checkedAt: startedAt,
        readFrom: startedAt,
        last: {
          id: yield* random.uuidV4().pipe(Effect.orDie),
          finishedAt: DateTime.formatIso(yield* DateTime.now),
          moved: moved.map((line) => ({ ...line, appended: appended.has(line.raw) })),
          undone: false,
        },
      });
      return moved.length;
    }).pipe(Effect.uninterruptible);
  });

  const undo = Effect.fn("AgentMemoryTidyUp.undo")(
    function* (agent: AgentProfile) {
      const entry = yield* find(agent.id);
      if (entry === undefined || entry.last === null || entry.last.undone) {
        return yield* new AgentError({
          reason: "conflict",
          message: "There is no tidy-up to undo.",
        });
      }
      const { last } = entry;
      const current = (yield* store.readAgentFiles(agent.id)).memory.content;
      const { memory, restored } = restoreMovedLines(current, last.moved);
      if (memory !== current) {
        yield* store.writeAgentFile({
          agentId: agent.id,
          fileName: "MEMORY.md",
          content: memory,
          expectedContent: current,
        });
      }
      yield* commit(agent.id, { ...entry, last: { ...last, undone: true } });
      // A line that did not come back, as when its fact is there with a newer date, stays in its note.
      const back = new Set(memory.split(/\r?\n/));
      const appended = last.moved.filter((line) => line.appended && back.has(line.raw));
      yield* Effect.forEach(
        new Set(appended.map((line: MovedLine) => line.note)),
        (note) =>
          store.editMemoryNote(agent, note, (text) =>
            removeNoteLines(
              text,
              appended.filter((line) => line.note === note).map((line) => line.raw),
            ),
          ),
        { discard: true },
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("An undone tidy-up left copies in the notes", {
            agentId: agent.id,
            cause,
          }),
        ),
      );
      return restored.length;
    },
    Effect.uninterruptible,
    runLock.withPermits(1),
  );

  const run = Effect.fn("AgentMemoryTidyUp.run")(function* (agent: AgentProfile) {
    return yield* tidy(agent, { onlyWithNewChats: false });
  }, runLock.withPermits(1));

  const removeAgent = Effect.fn("AgentMemoryTidyUp.removeAgent")(function* (agentId: AgentId) {
    if ((yield* find(agentId)) !== undefined) yield* commit(agentId, null);
  });

  const lastMoved = Effect.fn("AgentMemoryTidyUp.lastMoved")(function* (agentId: AgentId) {
    const last = (yield* find(agentId))?.last ?? null;
    return last && { id: last.id, lines: last.moved.map((line) => line.raw.trim()) };
  });

  const clearFailures = Effect.fn("AgentMemoryTidyUp.clearFailures")(function* (agentId: AgentId) {
    yield* commitWith(agentId, (entry) => {
      if (entry?.failures === undefined) return undefined;
      const { failures: _, ...settled } = entry;
      return settled;
    });
  });

  /** The next night reads the same chats again. */
  const recordFailure = Effect.fn("AgentMemoryTidyUp.recordFailure")(function* (
    agent: AgentProfile,
    now: number,
    cause: AgentError,
  ) {
    yield* Effect.logWarning("Nightly memory tidy-up failed", { agentId: agent.id, cause });
    const entry = (yield* find(agent.id)) ?? firstState(agent.id, now);
    const count = (entry.failures?.count ?? 0) + 1;
    yield* commit(agent.id, {
      ...entry,
      checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      failures: { count, message: cause.message },
    });
    if (count >= FAILURES_TO_TURN_OFF) {
      yield* store.updateAgent(agent.id, (current) => ({ ...current, memoryTidyUp: "off" }));
    }
  });

  const nextTryAt = new Map<AgentId, number>();
  const runDue = Effect.gen(function* () {
    const zoned = yield* localNow;
    const now = DateTime.toEpochMillis(zoned);
    const night = nightStart(zoned);
    const { agents } = yield* store.getSnapshot;
    const runAgent = Effect.fn("AgentMemoryTidyUp.runAgent")(function* (agent: AgentProfile) {
      const schedule = agent.memoryTidyUp ?? "nightly";
      if (schedule === "off") return;
      const entry = yield* find(agent.id);
      if (entry === undefined) {
        // Never on the first sight of an agent, which may be the middle of a working day.
        yield* commit(agent.id, firstState(agent.id, now));
        return;
      }
      const checkedAt = Date.parse(entry.checkedAt);
      if (
        now < night + startOffsetMs(agent.id) ||
        checkedAt >= night ||
        (schedule === "weekly" && Date.parse(entry.readFrom) >= night - 6 * DAY_MS) ||
        now < (nextTryAt.get(agent.id) ?? 0)
      ) {
        return;
      }
      if ((yield* chatShells(agent)).some((shell) => shell.activeRunId !== null)) {
        nextTryAt.set(agent.id, now + BUSY_RETRY_MS);
        return;
      }
      yield* tidy(agent, { onlyWithNewChats: true }).pipe(
        Effect.catch((cause) => recordFailure(agent, now, cause)),
        runLock.withPermits(1),
      );
    });
    // One agent's unreadable chats must not cost the others their night.
    yield* Effect.forEach(
      agents,
      (agent) =>
        runAgent(agent).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not check an agent's memory tidy-up", {
              agentId: agent.id,
              cause,
            }),
          ),
        ),
      { discard: true },
    );
  });
  if (!file.unreadable) yield* scheduler.register("agent-memory-tidy-up", runDue);

  return AgentMemoryTidyUp.of({
    snapshot: Ref.get(state).pipe(
      Effect.map((agents) =>
        agents.map(({ agentId, last, failures }) => ({
          agentId,
          last:
            last === null
              ? null
              : {
                  id: last.id,
                  finishedAt: last.finishedAt,
                  movedLines: last.moved.length,
                  undone: last.undone,
                },
          failure:
            failures === undefined
              ? null
              : { message: failures.message, turnedOff: failures.count >= FAILURES_TO_TURN_OFF },
        })),
      ),
    ),
    changes: Stream.fromPubSub(changes),
    run,
    undo,
    clearFailures,
    removeAgent,
    lastMoved,
  });
});

export const layer = Layer.effect(AgentMemoryTidyUp, make);
