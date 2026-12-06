import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Where `antigravity usage` reads its sign-in, under `$HOME/.gemini/antigravity-cli`. */
export const ANTIGRAVITY_CLI_TOKEN_FILE = "antigravity-oauth-token";

const decodeUsageOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      command: Schema.Struct({
        data: Schema.Struct({
          groups: Schema.Array(
            Schema.Struct({
              buckets: Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  window: Schema.String,
                  remaining_fraction: Schema.Number,
                  reset_time: Schema.optional(Schema.String),
                }),
              ),
            }),
          ),
        }),
      }),
    }),
  ),
);

const POOLS = [
  { prefix: "gemini-", pool: "gemini", label: "Gemini" },
  { prefix: "3p-", pool: "third-party", label: "Claude & GPT" },
] as const;

const WINDOWS = {
  "5h": { kind: "session", label: "5-hour", minutes: 5 * 60 },
  weekly: { kind: "weekly", label: "weekly", minutes: 7 * 24 * 60 },
} as const;

/**
 * Parses `antigravity usage --json`. Window ids match the local estimate's so
 * `exhaustedUsageWindow` routes away from a pool Google reports as spent.
 */
export function parseAntigravityOfficialUsage(
  stdout: string,
  checkedAt: string,
): ServerProviderUsageLimits | undefined {
  const output = Option.getOrUndefined(decodeUsageOutput(stdout));
  if (output === undefined) return undefined;
  const windows: ServerProviderUsageWindow[] = [];
  for (const bucket of output.command.data.groups.flatMap((group) => group.buckets)) {
    const pool = POOLS.find((candidate) => bucket.id.startsWith(candidate.prefix));
    const window = WINDOWS[bucket.window as keyof typeof WINDOWS];
    if (pool === undefined || window === undefined) continue;
    const reset =
      bucket.reset_time === undefined
        ? undefined
        : Option.getOrUndefined(DateTime.make(bucket.reset_time));
    windows.push({
      id: `${pool.pool}-${window.kind}`,
      kind: window.kind,
      label: `${pool.label} ${window.label}`,
      usedPercent: Math.min(100, Math.max(0, (1 - bucket.remaining_fraction) * 100)),
      windowDurationMins: window.minutes,
      // An unused window reports the Unix epoch as its reset.
      ...(reset !== undefined && DateTime.toEpochMillis(reset) > 0
        ? { resetsAt: DateTime.formatIso(reset) }
        : {}),
    });
  }
  return windows.length > 0 ? { checkedAt, windows } : undefined;
}
