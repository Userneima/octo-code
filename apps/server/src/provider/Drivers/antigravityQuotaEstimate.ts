// @effect-diagnostics nodeBuiltinImport:off -- node:sqlite reads the native session log read-only.
import * as NodeSqlite from "node:sqlite";

import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import { totalTokens, type UsageRecord } from "@t3tools/provider-core/server/usage";
import { antigravityQuotaPool } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * Google publishes no Antigravity quota and its quota API may flag accounts, so limits are
 * estimated from local history only. Each pool's 5-hour and weekly windows start at the first
 * request after the previous one ended; a QUOTA_EXHAUSTED error step records when it ran out and its
 * reset, which calibrates how many tokens that window held.
 */
const WEEK_MS = 7 * 24 * 60 * 60_000;
// Requests seconds after the error belong to the same failing turn, not to a quota that came back.
const RESUMED_AFTER_MS = 2 * 60_000;
// Google rounds reset times to the second, so retries of one window can differ slightly.
const SAME_RESET_MS = 60_000;
// CORTEX_STEP_TYPE_ERROR_MESSAGE in the native trajectory.
const ERROR_STEP_TYPE = 17;
const MAX_ERROR_PAYLOAD_BYTES = 16_384;

const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

class AntigravityQuotaLogError extends Schema.TaggedError<AntigravityQuotaLogError>()(
  "AntigravityQuotaLogError",
  { cause: Schema.Defect() },
) {}

type AntigravityQuotaPool = NonNullable<ReturnType<typeof antigravityQuotaPool>>;

const POOL_LABELS: Record<AntigravityQuotaPool, string> = {
  gemini: "Gemini",
  "third-party": "Claude & GPT",
};

// Measured: Pro opens a 5-hour window at the first request after the last one ended (an error
// at 12:23 reset at 13:43, five hours after that window's first request); weekly windows work
// the same way over 7 days.
type QuotaWindowKind = "session" | "weekly";
const WINDOW_MS: Record<QuotaWindowKind, number> = { session: 5 * 60 * 60_000, weekly: WEEK_MS };
const WINDOW_LABELS: Record<QuotaWindowKind, string> = { session: "5-hour", weekly: "weekly" };

export interface AntigravityQuotaExhaustion {
  readonly pool: AntigravityQuotaPool;
  readonly atMs: number;
  readonly resetsAtMs: number;
}

type QuotaRecord = Pick<UsageRecord, "timestampMs" | "model" | "totals">;

const QUOTA_EXHAUSTED = /\bQUOTA_EXHAUSTED\b/;
const RESET_TIMESTAMP =
  /quotaResetTimeStamp"?\s*:\s*"?(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))/;
const RESET_DELAY = /quotaResetDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)/;
const ERROR_MODEL = /"?model"?\s*:\s*"?([\w./-]+)/;
const RESPONSE_DATE = /"Date"\s*:\s*\[\s*"([^"]+)"/;
const DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g;
const DURATION_UNIT_MS: Record<string, number> = {
  h: 3_600_000,
  m: 60_000,
  s: 1_000,
  ms: 1,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ns: 1e-6,
};

function durationMs(text: string): number {
  let total = 0;
  for (const [, amount, unit] of text.matchAll(DURATION_PART)) {
    total += Number(amount) * (DURATION_UNIT_MS[unit!] ?? 0);
  }
  return total;
}

/** Reads one error step's text; the HTTP date is when it ran out, else the reset minus its delay. */
export function parseAntigravityQuotaExhaustion(
  text: string,
): AntigravityQuotaExhaustion | undefined {
  if (!QUOTA_EXHAUSTED.test(text)) return undefined;
  const model = ERROR_MODEL.exec(text)?.[1];
  const pool = model === undefined ? undefined : antigravityQuotaPool(model);
  const resetsAtMs = Date.parse(RESET_TIMESTAMP.exec(text)?.[1] ?? "");
  if (pool === undefined || !Number.isFinite(resetsAtMs)) return undefined;
  const responseDate = Date.parse(RESPONSE_DATE.exec(text)?.[1] ?? "");
  const delay = RESET_DELAY.exec(text)?.[1];
  const atMs = Number.isFinite(responseDate)
    ? responseDate
    : delay === undefined
      ? Number.NaN
      : resetsAtMs - durationMs(delay);
  return Number.isFinite(atMs) && atMs <= resetsAtMs ? { pool, atMs, resetsAtMs } : undefined;
}

function readDatabaseExhaustions(file: string): AntigravityQuotaExhaustion[] {
  const database = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    database.exec("PRAGMA busy_timeout = 100");
    const hasSteps =
      database
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'")
        .get() !== undefined;
    if (!hasSteps) return [];
    const decoder = new TextDecoder();
    const found: AntigravityQuotaExhaustion[] = [];
    for (const row of database
      .prepare(
        `SELECT substr(step_payload, 1, ?) AS payload FROM steps
         WHERE step_type = ? AND instr(step_payload, 'QUOTA_EXHAUSTED') > 0`,
      )
      .all(MAX_ERROR_PAYLOAD_BYTES, ERROR_STEP_TYPE)) {
      if (!(row.payload instanceof Uint8Array)) continue;
      const exhaustion = parseAntigravityQuotaExhaustion(decoder.decode(row.payload));
      if (exhaustion !== undefined) found.push(exhaustion);
    }
    return found;
  } finally {
    database.close();
  }
}

type ExhaustionCache = Map<string, { fingerprint: string; found: AntigravityQuotaExhaustion[] }>;

export const makeAntigravityExhaustionCache = (): ExhaustionCache => new Map();

/** Quota errors in every conversation database under the given directories. */
export const readAntigravityQuotaExhaustions = Effect.fn("readAntigravityQuotaExhaustions")(
  function* (directories: ReadonlyArray<string>, cache: ExhaustionCache) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const found: AntigravityQuotaExhaustion[] = [];
    const seen = new Set<string>();
    for (const directory of directories) {
      const names = yield* fileSystem
        .readDirectory(directory)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const name of names) {
        if (!name.endsWith(".db")) continue;
        const file = path.join(directory, name);
        seen.add(file);
        // Reads are synchronous; let other work run between databases.
        yield* Effect.yieldNow;
        const fingerprint = yield* Effect.forEach([file, `${file}-wal`], (candidate) =>
          fileSystem.stat(candidate).pipe(
            Effect.map(
              (info) => `${info.size}:${Option.getOrUndefined(info.mtime)?.getTime() ?? 0}`,
            ),
            Effect.orElseSucceed(() => "-"),
          ),
        ).pipe(Effect.map((parts) => parts.join("|")));
        const cached = cache.get(file);
        if (cached?.fingerprint === fingerprint) {
          found.push(...cached.found);
          continue;
        }
        const read = yield* Effect.try({
          try: () => readDatabaseExhaustions(file),
          catch: (cause) => new AntigravityQuotaLogError({ cause }),
        }).pipe(Effect.orElseSucceed(() => undefined));
        // A database being written may be briefly unreadable; retry it on the next check.
        if (read === undefined) continue;
        cache.set(file, { fingerprint, found: read });
        found.push(...read);
      }
    }
    for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
    return found;
  },
);

type ExhaustionGroup = { firstAtMs: number; lastAtMs: number; resetsAtMs: number };
type PoolRecord = { readonly timestampMs: number; readonly tokens: number };

// Subagents and retries log the same spent window more than once: the first error is when it
// ran out, the last one is the latest proof it was still spent.
function groupExhaustions(exhaustions: ReadonlyArray<AntigravityQuotaExhaustion>) {
  const groups: ExhaustionGroup[] = [];
  for (const exhaustion of [...exhaustions].sort((a, b) => a.atMs - b.atMs)) {
    const group = groups.find(
      (candidate) => Math.abs(candidate.resetsAtMs - exhaustion.resetsAtMs) <= SAME_RESET_MS,
    );
    if (group === undefined) {
      groups.push({
        firstAtMs: exhaustion.atMs,
        lastAtMs: exhaustion.atMs,
        resetsAtMs: exhaustion.resetsAtMs,
      });
    } else {
      group.lastAtMs = exhaustion.atMs;
      group.resetsAtMs = Math.max(group.resetsAtMs, exhaustion.resetsAtMs);
    }
  }
  return groups;
}

/**
 * Google states only the reset, not which window ran out. A window opens at a request, so the
 * one whose length lands on a request exactly before the reset is it; otherwise a reset within
 * a session's length can only be the session's.
 */
function windowKind(group: ExhaustionGroup, records: ReadonlyArray<PoolRecord>): QuotaWindowKind {
  const opensAt = (kind: QuotaWindowKind) => {
    const startMs = group.resetsAtMs - WINDOW_MS[kind];
    return records.some((record) => Math.abs(record.timestampMs - startMs) <= SAME_RESET_MS);
  };
  if (opensAt("session")) return "session";
  if (opensAt("weekly")) return "weekly";
  return group.resetsAtMs - group.firstAtMs <= WINDOW_MS.session ? "session" : "weekly";
}

function poolWindow(
  pool: AntigravityQuotaPool,
  kind: QuotaWindowKind,
  records: ReadonlyArray<PoolRecord>,
  latest: ExhaustionGroup,
  nowMs: number,
): ServerProviderUsageWindow | undefined {
  const windowMs = WINDOW_MS[kind];
  const sum = (fromMs: number, toMs: number) =>
    records.reduce(
      (total, record) =>
        record.timestampMs >= fromMs && record.timestampMs <= toMs ? total + record.tokens : total,
      0,
    );
  const firstFrom = (fromMs: number) =>
    records.find((record) => record.timestampMs >= fromMs)?.timestampMs;
  const base = {
    id: `${pool}-${kind}`,
    kind,
    windowDurationMins: windowMs / 60_000,
  };
  const label = `${POOL_LABELS[pool]} ${WINDOW_LABELS[kind]}`;
  // Requests that went through before the stated reset mean Google reset the quota early.
  const resumed = records.find(
    (record) =>
      record.timestampMs > latest.lastAtMs + RESUMED_AFTER_MS &&
      record.timestampMs < latest.resetsAtMs,
  )?.timestampMs;
  if (resumed === undefined && latest.resetsAtMs > nowMs) {
    return { ...base, label, usedPercent: 100, resetsAt: isoAt(latest.resetsAtMs) };
  }
  const capacity = sum(latest.resetsAtMs - windowMs - SAME_RESET_MS, latest.firstAtMs);
  if (capacity <= 0) return undefined;
  // Any later window that held more than the calibration means a larger plan now; drop the
  // estimate until the quota runs out again rather than resurrecting it each new window.
  let start = resumed ?? firstFrom(latest.resetsAtMs);
  while (start !== undefined) {
    if (sum(start, Math.min(start + windowMs, nowMs)) > capacity) return undefined;
    if (start + windowMs > nowMs) break;
    start = firstFrom(start + windowMs);
  }
  // A lapsed window with no request since has nothing used and no reset yet.
  const open = start !== undefined && start + windowMs > nowMs;
  return {
    ...base,
    label: `${label} (estimated)`,
    // Only Google's own error says a quota is spent; an estimate never blocks a model.
    usedPercent: open ? Math.min(99, (sum(start!, nowMs) / capacity) * 100) : 0,
    ...(open ? { resetsAt: isoAt(start! + windowMs) } : {}),
  };
}

export function estimateAntigravityUsageLimits(input: {
  readonly records: ReadonlyArray<QuotaRecord>;
  readonly exhaustions: ReadonlyArray<AntigravityQuotaExhaustion>;
  readonly nowMs: number;
}): ServerProviderUsageLimits {
  const windows: ServerProviderUsageWindow[] = [];
  for (const pool of ["gemini", "third-party"] as const) {
    const records = input.records
      // A clock running ahead must not open a window that starts in the future.
      .filter(
        (record) =>
          record.timestampMs <= input.nowMs && antigravityQuotaPool(record.model) === pool,
      )
      .map((record) => ({ timestampMs: record.timestampMs, tokens: totalTokens(record.totals) }))
      .sort((a, b) => a.timestampMs - b.timestampMs);
    const groups = groupExhaustions(
      input.exhaustions.filter((exhaustion) => exhaustion.pool === pool),
    );
    for (const kind of ["session", "weekly"] as const) {
      const latest = groups.filter((group) => windowKind(group, records) === kind).at(-1);
      const window = latest && poolWindow(pool, kind, records, latest, input.nowMs);
      if (window !== undefined) windows.push(window);
    }
  }
  return { checkedAt: isoAt(input.nowMs), windows };
}
