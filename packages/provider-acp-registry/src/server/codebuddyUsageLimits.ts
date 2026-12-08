import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/**
 * WorkBuddy (CodeBuddy Code) publishes no rate-limit quota, and since 2026-12-02 its responses no
 * longer carry `rawUsage.quota`, so limits are estimated from its own session logs. Measured: each
 * model's window holds a fixed number of total tokens (prompt including cache hits, plus output)
 * and opens at the first request after the previous one ended; a 6004 error states the reset.
 */
export const CODEBUDDY_AGENT_ID = "codebuddy-code";

const HOUR_MS = 60 * 60_000;
// Measured from the 429 resets: Kimi K3.1 Pro opens 5-hour windows, DeepSeek V4.1 Flash 24-hour ones.
// shortcut: models never seen exhausted are inferred from their first error, add them here once measured.
const MEASURED_WINDOW_MS: Record<string, number> = {
  "kimi-k3.1-pro": 5 * HOUR_MS,
  "deepseek-v4.1-flash": 24 * HOUR_MS,
};
const CANDIDATE_WINDOW_MS = [5 * HOUR_MS, 24 * HOUR_MS] as const;
// Requests minutes after the error belong to the same failing turn, not to a quota that came back.
const RESUMED_AFTER_MS = 2 * 60_000;
// Reset times are stated to the second and log timestamps are written when a response ends.
const SAME_RESET_MS = 60_000;
// A window's size holds steady, so a month-old error still calibrates; older logs are skipped.
const LOOKBACK_MS = 30 * 24 * HOUR_MS;
const QUOTA_ERROR_CODE = 6004;
const RESET_AT = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC([+-])(\d{1,2})(?::?(\d{2}))?/;

const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

export interface CodebuddyUsageRecord {
  readonly timestampMs: number;
  readonly model: string;
  readonly tokens: number;
  /** The server's own reading, sent until 2026-12-02. */
  readonly quota?: { readonly percent: number; readonly resetsAtMs: number };
}

export interface CodebuddyQuotaExhaustion {
  readonly model: string;
  readonly atMs: number;
  readonly resetsAtMs: number;
}

export interface CodebuddyUsageLog {
  readonly records: ReadonlyArray<CodebuddyUsageRecord>;
  readonly exhaustions: ReadonlyArray<CodebuddyQuotaExhaustion>;
  readonly modelNames: ReadonlyMap<string, string>;
}

/** Reads the reset from a 6004 message such as "将在 2026-12-08 15:54:35 UTC+8 重置". */
export function parseCodebuddyQuotaReset(message: string): number | undefined {
  const match = RESET_AT.exec(message);
  if (match === null) return undefined;
  const [, date, time, sign, hours, minutes] = match;
  const offset = `${sign}${hours!.padStart(2, "0")}:${minutes ?? "00"}`;
  const ms = Date.parse(`${date}T${time}${offset}`);
  return Number.isFinite(ms) ? ms : undefined;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const asNumber = (value: unknown): number | undefined => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : undefined;
};

/** One session log: a model call is one line with `providerData.rawUsage`; quota errors carry code 6004. */
export function parseCodebuddySessionLog(text: string): CodebuddyUsageLog {
  const records: CodebuddyUsageRecord[] = [];
  const exhaustions: CodebuddyQuotaExhaustion[] = [];
  const modelNames = new Map<string, string>();
  // Error lines name no model; the turn's last call, else the session's, does.
  const turnModels = new Map<string, string>();
  let lastModel: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.includes('"rawUsage"') && !line.includes(String(QUOTA_ERROR_CODE))) continue;
    let entry: Record<string, unknown> | undefined;
    try {
      entry = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    const timestampMs = asNumber(entry?.timestamp);
    const data = asRecord(entry?.providerData);
    if (timestampMs === undefined || data === undefined) continue;
    const turn = typeof data.conversationRequestId === "string" ? data.conversationRequestId : "";
    const usage = asRecord(data.rawUsage);
    if (usage !== undefined && typeof data.model === "string") {
      const model = data.model;
      lastModel = model;
      turnModels.set(turn, model);
      if (typeof data.requestModelName === "string") modelNames.set(model, data.requestModelName);
      const quota = asRecord(usage.quota);
      const percent = asNumber(quota?.percent);
      const resetsAtSeconds = asNumber(quota?.reset_at);
      records.push({
        timestampMs,
        model,
        tokens: asNumber(usage.total_tokens) ?? 0,
        ...(percent !== undefined && resetsAtSeconds !== undefined
          ? { quota: { percent, resetsAtMs: resetsAtSeconds * 1000 } }
          : {}),
      });
      continue;
    }
    const error = asRecord(data.error);
    if (error === undefined || asNumber(error.code) !== QUOTA_ERROR_CODE) continue;
    const model = turnModels.get(turn) ?? lastModel;
    const resetsAtMs =
      typeof error.message === "string" ? parseCodebuddyQuotaReset(error.message) : undefined;
    if (model !== undefined && resetsAtMs !== undefined && timestampMs <= resetsAtMs) {
      exhaustions.push({ model, atMs: timestampMs, resetsAtMs });
    }
  }
  return { records, exhaustions, modelNames };
}

type SessionLogCache = Map<string, { fingerprint: string; log: CodebuddyUsageLog }>;

export const makeCodebuddyUsageCache = (): SessionLogCache => new Map();

export function codebuddyConfigDirectory(environment: NodeJS.ProcessEnv, path: Path.Path) {
  const configured = environment.CODEBUDDY_CONFIG_DIR?.trim();
  if (configured) return configured;
  const home = environment.HOME?.trim();
  return home ? path.join(home, ".codebuddy") : undefined;
}

/** Session logs under `<config>/projects/<project>/<session>.jsonl` written in the last month. */
export const readCodebuddyUsage = Effect.fn("readCodebuddyUsage")(function* (
  configDirectory: string,
  nowMs: number,
  cache: SessionLogCache,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectsDirectory = path.join(configDirectory, "projects");
  const records: CodebuddyUsageRecord[] = [];
  const exhaustions: CodebuddyQuotaExhaustion[] = [];
  const modelNames = new Map<string, string>();
  const seen = new Set<string>();
  const projects = yield* fileSystem
    .readDirectory(projectsDirectory)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const project of projects) {
    const projectDirectory = path.join(projectsDirectory, project);
    const names = yield* fileSystem
      .readDirectory(projectDirectory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(projectDirectory, name);
      const info = yield* fileSystem.stat(file).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      const modifiedMs = Option.getOrUndefined(info.value.mtime)?.getTime() ?? 0;
      // A log last written before the lookback holds only older calls.
      if (modifiedMs < nowMs - LOOKBACK_MS) continue;
      seen.add(file);
      const fingerprint = `${info.value.size}:${modifiedMs}`;
      let log = cache.get(file)?.fingerprint === fingerprint ? cache.get(file)!.log : undefined;
      if (log === undefined) {
        // Parsing is synchronous; let other work run between logs.
        yield* Effect.yieldNow;
        const text = yield* fileSystem.readFileString(file).pipe(Effect.option);
        if (Option.isNone(text)) continue;
        log = parseCodebuddySessionLog(text.value);
        cache.set(file, { fingerprint, log });
      }
      records.push(...log.records);
      exhaustions.push(...log.exhaustions);
      for (const [model, label] of log.modelNames) modelNames.set(model, label);
    }
  }
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
  return { records, exhaustions, modelNames } satisfies CodebuddyUsageLog;
});

type ExhaustionGroup = { firstAtMs: number; lastAtMs: number; resetsAtMs: number };

// Every session that hits a spent window logs its own error with the same reset.
function groupExhaustions(exhaustions: ReadonlyArray<CodebuddyQuotaExhaustion>) {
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

function windowLength(
  model: string,
  group: ExhaustionGroup,
  records: ReadonlyArray<CodebuddyUsageRecord>,
): number {
  const measured = MEASURED_WINDOW_MS[model];
  if (measured !== undefined) return measured;
  const opening = CANDIDATE_WINDOW_MS.find((windowMs) =>
    records.some(
      (record) => Math.abs(record.timestampMs - (group.resetsAtMs - windowMs)) <= SAME_RESET_MS,
    ),
  );
  if (opening !== undefined) return opening;
  return group.resetsAtMs - group.firstAtMs <= CANDIDATE_WINDOW_MS[0]
    ? CANDIDATE_WINDOW_MS[0]
    : CANDIDATE_WINDOW_MS[1];
}

function modelWindow(input: {
  readonly model: string;
  readonly name: string;
  readonly records: ReadonlyArray<CodebuddyUsageRecord>;
  readonly latest: ExhaustionGroup;
  readonly nowMs: number;
}): ServerProviderUsageWindow | undefined {
  const { model, records, latest, nowMs } = input;
  const windowMs = windowLength(model, latest, records);
  const hours = windowMs / HOUR_MS;
  const base = {
    id: `${model}-${hours}h`,
    kind: hours <= 5 ? ("session" as const) : ("other" as const),
    modelIds: [model],
    windowDurationMins: windowMs / 60_000,
  };
  const label = `${input.name} ${hours}-hour`;
  const sum = (fromMs: number, toMs: number) =>
    records.reduce(
      (total, record) =>
        record.timestampMs >= fromMs && record.timestampMs <= toMs ? total + record.tokens : total,
      0,
    );
  const firstFrom = (fromMs: number) =>
    records.find((record) => record.timestampMs >= fromMs)?.timestampMs;
  // Calls that went through before the stated reset mean the window reset early.
  const resumed = records.find(
    (record) =>
      record.timestampMs > latest.lastAtMs + RESUMED_AFTER_MS &&
      record.timestampMs < latest.resetsAtMs,
  )?.timestampMs;
  if (resumed === undefined && latest.resetsAtMs > nowMs) {
    return { ...base, label, usedPercent: 100, resetsAt: isoAt(latest.resetsAtMs) };
  }
  let start = resumed ?? firstFrom(latest.resetsAtMs);
  const reported = records.findLast(
    (record) =>
      record.quota !== undefined &&
      record.quota.resetsAtMs > nowMs &&
      start !== undefined &&
      record.timestampMs >= start,
  )?.quota;
  if (reported !== undefined) {
    return {
      ...base,
      label,
      usedPercent: Math.max(0, Math.min(100, reported.percent)),
      resetsAt: isoAt(reported.resetsAtMs),
    };
  }
  const capacity = sum(latest.resetsAtMs - windowMs - SAME_RESET_MS, latest.firstAtMs);
  if (capacity <= 0) return undefined;
  // A later window that held more than the calibration means a larger plan now; drop the
  // estimate until the quota runs out again rather than resurrecting it each new window.
  while (start !== undefined) {
    if (sum(start, Math.min(start + windowMs, nowMs)) > capacity) return undefined;
    if (start + windowMs > nowMs) break;
    start = firstFrom(start + windowMs);
  }
  // A lapsed window with no call since has nothing used and no reset yet.
  const open = start !== undefined && start + windowMs > nowMs;
  return {
    ...base,
    label: `${label} (estimated)`,
    // Only WorkBuddy's own error says a quota is spent; an estimate never blocks a model.
    usedPercent: open ? Math.min(99, (sum(start!, nowMs) / capacity) * 100) : 0,
    ...(open ? { resetsAt: isoAt(start! + windowMs) } : {}),
  };
}

/** One window per model that has run out at least once, the only ones whose size is known. */
export function estimateCodebuddyUsageLimits(input: {
  readonly log: CodebuddyUsageLog;
  readonly nowMs: number;
}): ServerProviderUsageLimits | undefined {
  const { log, nowMs } = input;
  const windows: ServerProviderUsageWindow[] = [];
  const exhaustions = log.exhaustions.filter((exhaustion) => exhaustion.atMs <= nowMs);
  const models = [...new Set(exhaustions.map((exhaustion) => exhaustion.model))].sort();
  for (const model of models) {
    const records = log.records
      // A clock running ahead must not open a window that starts in the future.
      .filter((record) => record.model === model && record.timestampMs <= nowMs)
      .sort((a, b) => a.timestampMs - b.timestampMs);
    const latest = groupExhaustions(
      exhaustions.filter((exhaustion) => exhaustion.model === model),
    ).at(-1);
    const window =
      latest &&
      modelWindow({
        model,
        name: log.modelNames.get(model) ?? model,
        records,
        latest,
        nowMs,
      });
    if (window !== undefined) windows.push(window);
  }
  return windows.length === 0 ? undefined : { checkedAt: isoAt(nowMs), windows };
}
