// @effect-diagnostics nodeBuiltinImport:off
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  DEFAULT_OPENCODE_PROMPT_CACHE_TTL_MS,
  MIN_OPENCODE_PROMPT_CACHE_TTL_MS,
  findOpenCodeCacheTtl,
  loadOpenCodePromptCacheTtlMs,
  parseOpenCodeCacheTtl,
  resolveOpenCodeCacheTtlFromConfigText,
  resolveOpenCodePromptCacheTtlMs,
} from "./opencodeCacheTtl.ts";

describe("parseOpenCodeCacheTtl", () => {
  it("reads durations and bare seconds, rejecting nonsense", () => {
    expect(parseOpenCodeCacheTtl("24h")).toBe(24 * 60 * 60_000);
    expect(parseOpenCodeCacheTtl("90m")).toBe(90 * 60_000);
    expect(parseOpenCodeCacheTtl("1d")).toBe(24 * 60 * 60_000);
    expect(parseOpenCodeCacheTtl(3_600)).toBe(60 * 60_000);
    expect(parseOpenCodeCacheTtl("0.5h")).toBe(30 * 60_000);
    expect(parseOpenCodeCacheTtl(".5h")).toBe(30 * 60_000);
    expect(parseOpenCodeCacheTtl("+24h")).toBe(24 * 60 * 60_000);
    expect(parseOpenCodeCacheTtl("1e2s")).toBe(MIN_OPENCODE_PROMPT_CACHE_TTL_MS);
    expect(parseOpenCodeCacheTtl("1e4s")).toBe(10_000_000);
    expect(parseOpenCodeCacheTtl("4 minutes")).toBe(MIN_OPENCODE_PROMPT_CACHE_TTL_MS);
    expect(parseOpenCodeCacheTtl("1 hour")).toBe(60 * 60_000);
    expect(parseOpenCodeCacheTtl("30m")).toBe(30 * 60_000);
    expect(parseOpenCodeCacheTtl("3600")).toBe(60 * 60_000);
    expect(parseOpenCodeCacheTtl("soon")).toBeUndefined();
    // Below the wrap-up's lead time it would fire after every large turn.
    expect(parseOpenCodeCacheTtl("0.1")).toBe(MIN_OPENCODE_PROMPT_CACHE_TTL_MS);
    expect(parseOpenCodeCacheTtl("2m")).toBe(MIN_OPENCODE_PROMPT_CACHE_TTL_MS);
    // Zero and negatives are typos, so the instance setting applies instead.
    expect(parseOpenCodeCacheTtl(0)).toBeUndefined();
    expect(parseOpenCodeCacheTtl(-1)).toBeUndefined();
    expect(parseOpenCodeCacheTtl("-2h")).toBeUndefined();
    expect(parseOpenCodeCacheTtl(true)).toBeUndefined();
  });
});

describe("findOpenCodeCacheTtl", () => {
  it("reads a provider's cache.ttl and prefers the top level", () => {
    expect(
      findOpenCodeCacheTtl({
        providers: { "opencode-go": { settings: { cache: { ttl: "24h" } } } },
      }),
    ).toBe(24 * 60 * 60_000);
    expect(
      findOpenCodeCacheTtl({
        cache: { ttl: "2h" },
        providers: { "opencode-go": { settings: { cache: { ttl: "24h" } } } },
      }),
    ).toBe(2 * 60 * 60_000);
  });
});

describe("resolveOpenCodeCacheTtlFromConfigText", () => {
  it("reads JSONC with comments and trailing commas", () => {
    const text = `{
      // the provider we use
      "providers": {
        "opencode-go": { "settings": { "cache": { "ttl": "24h", }, }, },
      },
    }`;
    expect(resolveOpenCodeCacheTtlFromConfigText(text)).toBe(24 * 60 * 60_000);
  });
});

describe("loadOpenCodePromptCacheTtlMs", () => {
  const useTempHome = <A, E>(
    effect: (home: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      return yield* effect(home);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

  it.effect("reads the config dir and falls back to undefined", () =>
    useTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const configDir = path.join(home, ".config", "opencode");
        yield* fs.makeDirectory(configDir, { recursive: true });
        expect(
          yield* loadOpenCodePromptCacheTtlMs({ environment: {}, homeDirectory: home }),
        ).toBeUndefined();
        yield* fs.writeFileString(
          path.join(configDir, "opencode.json"),
          JSON.stringify({ providers: { "opencode-go": { settings: { cache: { ttl: "24h" } } } } }),
        );
        expect(yield* loadOpenCodePromptCacheTtlMs({ environment: {}, homeDirectory: home })).toBe(
          24 * 60 * 60_000,
        );
        expect(
          yield* loadOpenCodePromptCacheTtlMs({
            environment: { XDG_CONFIG_HOME: path.join(home, "elsewhere") },
            homeDirectory: home,
          }),
        ).toBeUndefined();
      }),
    ),
  );

  it.effect("lets inline config content and OPENCODE_CONFIG come first", () =>
    useTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(
          path.join(home, "custom.jsonc"),
          '{ /* shorter */ "cache": { "ttl": "2h" } }',
        );
        expect(
          yield* loadOpenCodePromptCacheTtlMs({
            environment: {
              HOME: home,
              OPENCODE_CONFIG: path.join(home, "custom.jsonc"),
              OPENCODE_CONFIG_CONTENT: '{ "cache": { "ttl": "3h" } }',
            },
            homeDirectory: home,
          }),
        ).toBe(3 * 60 * 60_000);
        expect(
          yield* loadOpenCodePromptCacheTtlMs({
            environment: { HOME: home, OPENCODE_CONFIG: path.join(home, "custom.jsonc") },
            homeDirectory: home,
          }),
        ).toBe(2 * 60 * 60_000);
      }),
    ),
  );

  it.effect("uses the config TTL, else the instance setting, else the measured default", () =>
    useTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const configDir = path.join(home, ".config", "opencode");
        yield* fs.makeDirectory(configDir, { recursive: true });
        expect(
          yield* resolveOpenCodePromptCacheTtlMs({
            config: { cacheTtlMinutes: "45" },
            environment: {},
            homeDirectory: home,
          }),
        ).toBe(45 * 60_000);
        expect(
          yield* resolveOpenCodePromptCacheTtlMs({
            config: { cacheTtlMinutes: "" },
            environment: {},
            homeDirectory: home,
          }),
        ).toBe(DEFAULT_OPENCODE_PROMPT_CACHE_TTL_MS);
        expect(
          yield* resolveOpenCodePromptCacheTtlMs({
            config: { cacheTtlMinutes: "1" },
            environment: {},
            homeDirectory: home,
          }),
        ).toBe(MIN_OPENCODE_PROMPT_CACHE_TTL_MS);
        // An invalid config value is treated as absent, so the instance setting applies.
        yield* fs.writeFileString(
          path.join(configDir, "opencode.json"),
          JSON.stringify({ providers: { "opencode-go": { settings: { cache: { ttl: -1 } } } } }),
        );
        expect(
          yield* resolveOpenCodePromptCacheTtlMs({
            config: { cacheTtlMinutes: "45" },
            environment: {},
            homeDirectory: home,
          }),
        ).toBe(45 * 60_000);
        yield* fs.writeFileString(
          path.join(configDir, "opencode.json"),
          JSON.stringify({ providers: { "opencode-go": { settings: { cache: { ttl: "24h" } } } } }),
        );
        expect(
          yield* resolveOpenCodePromptCacheTtlMs({
            config: { cacheTtlMinutes: "45" },
            environment: {},
            homeDirectory: home,
          }),
        ).toBe(24 * 60 * 60_000);
      }),
    ),
  );
});

it("the fallback default matches the measured value", () => {
  expect(DEFAULT_OPENCODE_PROMPT_CACHE_TTL_MS).toBe(20 * 60_000);
});
