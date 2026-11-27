import { isListedThreadLineage, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { compactionThresholdTokens } from "@t3tools/shared/claudeCompaction";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

// OpenCode never reports when its prompt cache expires. The adapter resolves a TTL (the config's
// `cache.ttl`, else the instance setting, else 20 minutes) and reports it with each turn's usage.

// Sent instead of `/compact` before the cache expires: the cache is still warm, so the agent can
// persist what the next, compacted session would otherwise have to rediscover.
export const OPENCODE_CACHE_WRAPUP_TEXT = [
  "T3 Code: this session's prompt cache expires in about two minutes.",
  "Before it does, write the current progress where a fresh session can pick it up (your usual progress file, or the repository's todo/progress document): what is done, what is next, decisions made, files changed, and anything only this conversation knows.",
  "Then reply with a short wrap-up. Do not start new work.",
].join("\n\n");

// Enough time for the session to resume and send this while the cache is still warm.
const LEAD_MS = 2 * 60_000;

export type OpencodeCacheWrapupRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
> & {
  /** Compactions older than the loaded active items; a completed one can shrink the context. */
  readonly completedCompactions?: ReadonlyArray<
    OrchestrationV2ThreadProjection["turnItems"][number]
  >;
};

function isOpencodeCacheWrapupMessage(message: {
  readonly text: string;
  readonly createdBy: string;
  readonly creationSource: string;
}): boolean {
  return (
    message.createdBy === "agent" &&
    message.creationSource === "server" &&
    message.text === OPENCODE_CACHE_WRAPUP_TEXT
  );
}

/**
 * When an idle OpenCode thread should write its progress down before its prompt cache expires,
 * or null when it should not. The end is the last usage report plus the reported TTL; the wrap-up
 * turn's own message never triggers another one.
 */
export function opencodeCacheWrapupWindow(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
    completedCompactions = [],
  }: OpencodeCacheWrapupRecords,
  nowMs: number,
): {
  readonly runId: (typeof runs)[number]["id"];
  readonly startMs: number;
  readonly endMs: number;
} | null {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === "settled") return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
    return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) return null;
  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  if (message === undefined) return null;
  // Exactly the prompt the adapters treat as a compaction: a sent /compact turn is not a
  // conversation, and a prompt merely starting with it still is.
  if (message.text.trim() === "/compact" && message.attachments.length === 0) return null;
  // The wrap-up's own turn leaves the thread quiet until someone writes again.
  if (isOpencodeCacheWrapupMessage(message)) return null;
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    // A pending merge-back belongs to the user's next message.
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    // Background work reports into the next turn; a wrap-up turn would swallow it.
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  )
    return null;
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  if (
    providerThread?.driver !== "opencode" ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId
  )
    return null;
  const usage = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  if (usage === undefined) return null;
  // OpenCode clears the usage of the turn that compacted, so an old large usage can outlive the
  // compaction that shrank the context (including one OpenCode ran on its own). A newer completed
  // compaction means there is nothing to wrap up; the next real turn reports fresh usage.
  const latestCompactionAt = completedCompactions
    .filter(
      (item) =>
        item.type === "compaction" &&
        (item.providerThreadId === null || item.providerThreadId === providerThread.id),
    )
    .reduce<number | null>((latest, item) => {
      const at = DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
      return latest === null || at > latest ? at : latest;
    }, null);
  if (latestCompactionAt !== null && latestCompactionAt > Date.parse(usage.updatedAt)) return null;
  if (usage.usedTokens < compactionThresholdTokens(usage.maxTokens)) return null;
  const requestedAtMs = Date.parse(usage.updatedAt);
  // A turn from before the adapter reported TTLs says nothing about when this cache expires.
  if (!Number.isFinite(requestedAtMs) || usage.promptCacheTtlMs === undefined) return null;
  const endMs = requestedAtMs + usage.promptCacheTtlMs;
  // Expired: coming back now is the client's compaction, not another wrap-up.
  if (nowMs >= endMs) return null;
  return { runId: latestRun.id, startMs: endMs - LEAD_MS, endMs };
}
