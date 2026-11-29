import {
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderSessionId,
  type ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";

export class ThreadProjectMoveError extends Schema.TaggedError<ThreadProjectMoveError>()(
  "ThreadProjectMoveError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

/**
 * Fork feature: moves an idle thread into another existing project. Its subagents and side
 * chats in the same project move with it; listed forks stay. Every moved thread's next turn
 * runs in the target project's root.
 */
export class ThreadProjectMove extends Context.Service<
  ThreadProjectMove,
  {
    readonly move: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<
      {
        readonly movedThreadIds: ReadonlyArray<ThreadId>;
        /** Moved scheduled tasks with a check command, paused so it cannot run in the new folder. */
        readonly pausedScheduledTasks: ReadonlyArray<{
          readonly id: ScheduledTaskId;
          readonly title: string;
        }>;
        /** The command that moved the thread itself, which moves last. */
        readonly commandId: CommandId;
        readonly sequence: number;
      },
      ThreadProjectMoveError
    >;
  }
>()("t3/project/ThreadProjectMove") {}

/** The thread and its unlisted descendants (subagents, side chats, workflow steps), in any project. */
const threadWithUnlistedDescendants = (
  thread: OrchestrationV2ThreadShell,
  family: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<OrchestrationV2ThreadShell> => {
  const descendants: Array<OrchestrationV2ThreadShell> = [thread];
  const seen = new Set<ThreadId>([thread.id]);
  for (let index = 0; index < descendants.length; index += 1) {
    const parentId = descendants[index]!.id;
    for (const candidate of family) {
      if (
        !seen.has(candidate.id) &&
        candidate.lineage.parentThreadId === parentId &&
        !isListedThreadLineage(candidate.lineage)
      ) {
        seen.add(candidate.id);
        descendants.push(candidate);
      }
    }
  }
  return descendants;
};

/**
 * The thread and its unlisted descendants still in its project, deepest first. A child
 * delegated into another project stays there.
 */
export const threadProjectMoveSet = (
  thread: OrchestrationV2ThreadShell,
  family: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<OrchestrationV2ThreadShell> =>
  threadWithUnlistedDescendants(thread, family)
    .filter((candidate) => candidate.projectId === thread.projectId)
    .toReversed();

/**
 * Group links a move would leave across projects: the moved thread's own parent stays behind,
 * and a grouped child that stays behind keeps pointing at a moved parent. Both are cleared;
 * a link whose two ends move together keeps its grouping.
 */
const crossProjectGroupClearThreadIds = (input: {
  readonly movedThreadIds: ReadonlyArray<ThreadId>;
  readonly threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "lineage">>;
}): ReadonlyArray<ThreadId> => {
  const moved = new Set(input.movedThreadIds);
  const clear: ThreadId[] = [];
  for (const thread of input.threads) {
    const parentThreadId = thread.lineage.groupParentThreadId ?? null;
    if (parentThreadId === null) continue;
    if (moved.has(thread.id) === moved.has(parentThreadId)) continue;
    clear.push(thread.id);
  }
  return clear;
};

const make = Effect.gen(function* () {
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;

  const fail = (reason: string) => (cause: unknown) =>
    new ThreadProjectMoveError({ reason, cause });

  const move: ThreadProjectMove["Service"]["move"] = Effect.fn("ThreadProjectMove.move")(
    function* (input) {
      const thread = yield* threads.getThreadShell(input.threadId).pipe(
        Effect.mapError(fail("Could not read the thread.")),
        Effect.filterOrFail(
          (shell) => shell !== null,
          () => new ThreadProjectMoveError({ reason: "Thread not found." }),
        ),
      );
      if (!isListedThreadLineage(thread.lineage)) {
        return yield* new ThreadProjectMoveError({
          reason: "This thread belongs to its parent thread. Move the parent instead.",
        });
      }
      if (thread.projectId === input.projectId) {
        return yield* new ThreadProjectMoveError({
          reason: "The thread is already in this project.",
        });
      }
      const target = yield* projects
        .getById(input.projectId)
        .pipe(Effect.mapError(fail("Could not read the target project.")));
      if (Option.isNone(target) || target.value.deletedAt !== null) {
        return yield* new ThreadProjectMoveError({
          reason: "The target project no longer exists.",
        });
      }
      if (yield* managedFolders.isScratchProject(input.projectId)) {
        return yield* new ThreadProjectMoveError({
          reason: "A thread can only move into a project, not into No project.",
        });
      }

      const family = yield* Effect.flatten(threads.readShellSnapshot({ familyOf: thread.id })).pipe(
        Effect.mapError(fail("Could not read the thread's subagents.")),
      );
      const familyShells = [...family.threads, ...family.archivedThreads];
      const moveSet = threadProjectMoveSet(thread, familyShells);
      const movedThreadIds = moveSet.map((candidate) => candidate.id);
      // A group link between a moved thread and one that stays would cross projects; clear it.
      const projectThreads = yield* threads
        .listProjectThreads({ projectId: thread.projectId, includeSubagents: false })
        .pipe(Effect.mapError(fail("Could not read the project's threads.")));
      const groupClearThreadIds = crossProjectGroupClearThreadIds({
        movedThreadIds,
        threads: projectThreads,
      });
      // A live provider session keeps the folder it opened in, so each one is closed and the
      // next turn opens a new session (resuming the conversation) in the target root.
      const liveSessions = new Map<ThreadId, ReadonlyArray<ProviderSessionId>>();
      for (const candidate of moveSet) {
        const records = yield* threads
          .getThreadRecords(
            candidate.id,
            ["runs", "runtimeRequests", "providerSessions", "providerThreads"],
            { turnItemTypes: [] },
          )
          .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
        if (
          threadHasUnfinishedWork(records) ||
          records.providerThreads.some((thread) => (thread.pendingBackgroundTasks ?? []).length > 0)
        ) {
          return yield* new ThreadProjectMoveError({
            reason: `"${candidate.title}" is still working. Stop it first, then move the thread.`,
          });
        }
        liveSessions.set(
          candidate.id,
          records.providerSessions
            .filter((session) => session.status !== "stopped" && session.status !== "error")
            .map((session) => session.id),
        );
      }

      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          for (const threadId of groupClearThreadIds) {
            yield* threads
              .dispatch({
                type: "thread.lineage-parent.set",
                commandId: CommandId.make(`thread-project-move:${yield* random.uuidV4()}`),
                threadId,
                parentThreadId: null,
              })
              .pipe(Effect.mapError(fail("Could not clear a thread's group before moving it.")));
          }
          const { pausedTasks } = yield* scheduledTasks
            .moveThreadTasks({
              threadIds: movedThreadIds,
              projectId: input.projectId,
              pauseTasksWithChecks: true,
              // A child an earlier, failed attempt already moved is no longer in the move set.
              familyThreadIds: threadWithUnlistedDescendants(thread, familyShells).map(
                (candidate) => candidate.id,
              ),
            })
            .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));
          // The parent moves last, so a retry after a partial move still finds the children left.
          let last = { commandId: CommandId.make("thread-project-move:none"), sequence: 0 };
          for (const candidate of moveSet) {
            for (const providerSessionId of liveSessions.get(candidate.id) ?? []) {
              yield* threads
                .dispatch({
                  type: "provider-session.detach",
                  commandId: CommandId.make(`thread-project-move:${yield* random.uuidV4()}`),
                  threadId: candidate.id,
                  providerSessionId,
                  reason: "Thread moved to another project.",
                })
                .pipe(Effect.mapError(fail(`Could not move "${candidate.title}". Try again.`)));
            }
            const commandId = CommandId.make(`thread-project-move:${yield* random.uuidV4()}`);
            const { sequence } = yield* threads
              .dispatch({
                type: "thread.project.adopt-folder",
                commandId,
                threadId: candidate.id,
                projectId: input.projectId,
                toProjectRoot: true,
              })
              .pipe(Effect.mapError(fail(`Could not move "${candidate.title}". Try again.`)));
            last = { commandId, sequence };
          }
          return { movedThreadIds, pausedScheduledTasks: pausedTasks, ...last };
        }),
      );
    },
  );

  return ThreadProjectMove.of({ move });
});

export const layer = Layer.effect(ThreadProjectMove, make);
