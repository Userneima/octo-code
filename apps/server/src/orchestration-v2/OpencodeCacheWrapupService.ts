import {
  CommandId,
  MessageId,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { OPENCODE_CACHE_WRAPUP_TEXT, opencodeCacheWrapupWindow } from "./OpencodeCacheWrapup.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * OpenCode never reports when its prompt cache expires. Shortly before T3's estimate runs out,
 * sends one turn asking the agent to write its progress down, so a later compacted session can
 * continue. Only the thread's own next turn starts another cycle; timers live in memory, so a
 * server restart skips the wrap-up of a spell that was already waiting.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;

  const wrapUpWhenDue = Effect.fn("OpencodeCacheWrapupService.wrapUpWhenDue")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      let runId = completedRunId;
      // Loops after the wait or a retarget: the thread may have moved on.
      while (true) {
        const current = yield* settings.getSettings;
        const thread = yield* projections.getThread(threadId);
        const configuredInstance = Object.hasOwn(
          current.providerInstances,
          thread.providerInstanceId,
        )
          ? current.providerInstances[thread.providerInstanceId]
          : undefined;
        const openCodeInstance =
          configuredInstance?.driver === "opencode" ||
          (configuredInstance === undefined && thread.providerInstanceId === "opencode");
        if (
          !openCodeInstance ||
          resolveIdleCompaction(current, thread.providerInstanceId) === "off" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            thread.projectId,
            thread.providerInstanceId,
          )
        )
          return;
        const activeProviderThreadIds =
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
        const records = yield* projections.getThreadRecords(
          threadId,
          [
            "runs",
            "messages",
            "providerThreads",
            "providerTurns",
            "runtimeRequests",
            "turnItems",
            "contextTransfers",
          ],
          {
            messageRunIds: [runId],
            turnItemStatuses: ["pending", "running", "waiting"],
            // The latest run, active runs that hold background work, and rolled-back runs whose
            // items it ignores.
            runStatuses: ["preparing", "starting", "running", "rolled_back"],
            includeLatestRun: true,
            // Without an active provider thread there is no session to wrap up.
            providerThreadIds: activeProviderThreadIds,
            providerTurnThreadIds: activeProviderThreadIds,
            latestProviderTurnUsageOnly: true,
            runtimeRequestStatuses: ["pending"],
            contextTransferStatuses: ["pending"],
          },
        );
        if (
          resolveIdleCompaction(current, records.thread.providerInstanceId) === "off" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            records.thread.projectId,
            records.thread.providerInstanceId,
          )
        )
          return;
        const latestRun = records.runs
          .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
          .reduce<(typeof records.runs)[number] | undefined>(
            (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
            undefined,
          );
        // A late update for an earlier run replaced the latest run's timer, so take it over.
        if (latestRun?.status === "completed" && latestRun.id !== runId) {
          runId = latestRun.id;
          continue;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        // A completed compaction is not among the active items above, and OpenCode reports no
        // usage for it, so an old large usage would otherwise schedule a wrap-up on a session
        // that was just compacted (by the user, or by OpenCode itself).
        const completedCompactions = yield* projections.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["compaction"],
          turnItemStatuses: ["completed"],
        });
        const window = opencodeCacheWrapupWindow(
          { ...records, completedCompactions: completedCompactions.turnItems },
          nowMs,
        );
        if (window?.runId !== runId) return;
        if (nowMs < window.startMs) {
          yield* Effect.sleep(Duration.millis(window.startMs - nowMs));
          continue;
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          // One wrap-up per completed run, even across duplicate events.
          commandId: CommandId.make(`server:opencode-wrapup:${threadId}:${runId}`),
          messageId: MessageId.make(`opencode-wrapup:${threadId}:${runId}`),
          threadId,
          text: OPENCODE_CACHE_WRAPUP_TEXT,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          dispatchMode: { type: "start_immediately" },
        });
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("opencode cache wrap-up skipped", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("OpencodeCacheWrapupService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(timers, event.threadId, wrapUpWhenDue(event.threadId, event.payload.id))
          : Effect.void,
      ),
    );
  });
  return { start };
});
