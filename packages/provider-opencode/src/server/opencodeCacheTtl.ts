import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type { OpenCodeSettings } from "../settings.ts";

// T3 sends its wrap-up two minutes before the estimate, so a shorter TTL would turn every large
// turn into a wrap-up. OpenCode's documented cache TTLs are hours; anything outside this range is
// a typo, not a policy.
export const MIN_OPENCODE_PROMPT_CACHE_TTL_MS = 5 * 60_000;
const MAX_TTL_MS = 30 * 24 * 60 * 60_000;

/**
 * What this machine measured for OpenCode with no configured TTL. Only a fallback: a TTL in the
 * OpenCode config or the instance setting wins.
 */
export const DEFAULT_OPENCODE_PROMPT_CACHE_TTL_MS = 20 * 60_000;

const NUMBER = String.raw`\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const DURATION_PATTERN = new RegExp(
  `^(${NUMBER})\\s*(ms|s|m|h|d|milliseconds?|seconds?|minutes?|hours?|days?)$`,
  "iu",
);
const BARE_NUMBER_PATTERN = new RegExp(`^(${NUMBER})$`, "u");

function unitMillis(unit: string): number | undefined {
  const normalized = unit.toLowerCase();
  if (normalized.startsWith("ms") || normalized.startsWith("millisecond")) return 1;
  if (normalized.startsWith("s")) return 1_000;
  if (normalized.startsWith("m")) return 60_000;
  if (normalized.startsWith("h")) return 3_600_000;
  if (normalized.startsWith("d")) return 86_400_000;
  return undefined;
}

/**
 * A TTL from an OpenCode config value: "24h", "4 minutes", "1d", or a bare number of seconds,
 * which is how HTTP cache directives read. Clamped to the range the wrap-up can work with;
 * nonsense is ignored.
 */
export function parseOpenCodeCacheTtl(value: unknown): number | undefined {
  const raw =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? value.trim().toLowerCase()
        : undefined;
  if (raw === undefined) return undefined;
  let ms: number;
  if (typeof raw === "number") {
    ms = raw * 1_000;
  } else {
    const bare = BARE_NUMBER_PATTERN.exec(raw);
    const match = DURATION_PATTERN.exec(raw);
    ms =
      match !== null
        ? Number(match[1]) * (unitMillis(match[2]!) ?? Number.NaN)
        : bare !== null
          ? Number(bare[1]) * 1_000
          : Number.NaN;
  }
  // Zero or negative values are typos, not a TTL; treat them as absent so the setting applies.
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(Math.max(Math.round(ms), MIN_OPENCODE_PROMPT_CACHE_TTL_MS), MAX_TTL_MS);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The first `cache.ttl` in an OpenCode config, preferring the top level. OpenCode has no cache
 * section itself, so the value usually sits under a provider (`providers.<id>.settings.cache`).
 */
export function findOpenCodeCacheTtl(config: unknown): number | undefined {
  const search = (value: unknown, depth: number): number | undefined => {
    if (depth > 8) return undefined;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = search(item, depth + 1);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (!isRecord(value)) return undefined;
    const cache = value.cache;
    if (isRecord(cache)) {
      const ttl = parseOpenCodeCacheTtl(cache.ttl);
      if (ttl !== undefined) return ttl;
    }
    for (const nested of Object.values(value)) {
      const found = search(nested, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return search(config, 0);
}

/** JSONC as OpenCode writes it: comments outside strings and trailing commas before a close. */
function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      out += char;
      if (char === "\\") {
        out += text[index + 1] ?? "";
        index += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 1;
      continue;
    }
    if (char === ",") {
      let next = index + 1;
      while (next < text.length && /\s/u.test(text[next]!)) next += 1;
      if (text[next] === "}" || text[next] === "]") continue;
    }
    out += char;
  }
  return out;
}

export function resolveOpenCodeCacheTtlFromConfigText(text: string): number | undefined {
  for (const candidate of [text, stripJsonComments(text)]) {
    try {
      const ttl = findOpenCodeCacheTtl(JSON.parse(candidate));
      if (ttl !== undefined) return ttl;
    } catch {
      // Try the comment-stripped form.
    }
  }
  return undefined;
}

/**
 * The TTL OpenCode itself is configured with, from `OPENCODE_CONFIG_CONTENT`, `OPENCODE_CONFIG`,
 * or the files in its config dir. Undefined leaves the caller on its default.
 */
export const loadOpenCodePromptCacheTtlMs = Effect.fn("loadOpenCodePromptCacheTtlMs")(
  function* (input: {
    readonly environment: Readonly<Record<string, string | undefined>>;
    readonly homeDirectory: string;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const inline = input.environment.OPENCODE_CONFIG_CONTENT?.trim();
    if (inline !== undefined && inline.length > 0) {
      const ttl = resolveOpenCodeCacheTtlFromConfigText(inline);
      if (ttl !== undefined) return ttl;
    }
    const expand = (file: string) => expandHomePath(file.trim(), input.homeDirectory);
    const configFile = input.environment.OPENCODE_CONFIG?.trim();
    const configDir =
      (input.environment.OPENCODE_CONFIG_DIR?.trim()
        ? expand(input.environment.OPENCODE_CONFIG_DIR)
        : undefined) ||
      path.join(
        expand(
          input.environment.XDG_CONFIG_HOME?.trim() || path.join(input.homeDirectory, ".config"),
        ),
        "opencode",
      );
    const candidates =
      configFile !== undefined && configFile.length > 0
        ? [expand(configFile)]
        : [
            path.join(configDir, "opencode.json"),
            path.join(configDir, "opencode.jsonc"),
            path.join(configDir, "config.json"),
          ];
    for (const file of candidates) {
      const text = yield* fileSystem.readFileString(file).pipe(Effect.option);
      if (text._tag === "None") continue;
      const ttl = resolveOpenCodeCacheTtlFromConfigText(text.value);
      if (ttl !== undefined) return ttl;
    }
    return undefined;
  },
);

/**
 * The one TTL both OpenCode adapters report: the OpenCode config's `cache.ttl`, else the
 * instance's "Prompt cache TTL" setting, else the measured default.
 */
export const resolveOpenCodePromptCacheTtlMs = Effect.fn("resolveOpenCodePromptCacheTtlMs")(
  function* (input: {
    readonly config: Pick<OpenCodeSettings, "cacheTtlMinutes">;
    readonly environment: Readonly<Record<string, string | undefined>>;
    readonly homeDirectory: string;
  }) {
    const configured = yield* loadOpenCodePromptCacheTtlMs({
      environment: input.environment,
      homeDirectory: input.homeDirectory,
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (configured !== undefined) return configured;
    const minutes = input.config.cacheTtlMinutes.trim();
    return minutes === ""
      ? DEFAULT_OPENCODE_PROMPT_CACHE_TTL_MS
      : Math.max(Number(minutes) * 60_000, MIN_OPENCODE_PROMPT_CACHE_TTL_MS);
  },
);
