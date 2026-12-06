// @effect-diagnostics nodeBuiltinImport:off -- node:sqlite seeds a native session log.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  estimateAntigravityUsageLimits,
  makeAntigravityExhaustionCache,
  parseAntigravityQuotaExhaustion,
  readAntigravityQuotaExhaustions,
} from "./antigravityQuotaEstimate.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const T0 = Date.parse("2026-11-24T00:00:00Z");

const record = (atMs: number, model: string, tokens: number) => ({
  timestampMs: atMs,
  model,
  totals: {
    uncachedInputTokens: tokens,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  },
});

// The shape Antigravity writes into the error step for a Google account.
const errorPayload = (input: { model: string; date: string; reset: string }) =>
  `Individual quota reached. Resets in 82h9m44s.
RESOURCE_EXHAUSTED (code 429): Individual quota reached.
Headers: {"Content-Type":["text/event-stream"],"Date":["${input.date}"],"Server":["ESF"]}
{
  "error": {
    "code": 429,
    "details": [
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        "domain": "cloudcode-pa.googleapis.com",
        "metadata": {
          "model": "${input.model}",
          "quotaResetDelay": "82h9m44.476769017s",
          "quotaResetTimeStamp": "${input.reset}"
        },
        "reason": "QUOTA_EXHAUSTED"
      }
    ],
    "status": "RESOURCE_EXHAUSTED"
  }
}`;

describe("parseAntigravityQuotaExhaustion", () => {
  it("reads the pool, when it ran out and its reset", () => {
    assert.deepStrictEqual(
      parseAntigravityQuotaExhaustion(
        errorPayload({
          model: "gemini-4-hydrogen-high",
          date: "Mon, 30 Nov 2026 04:33:27 GMT",
          reset: "2026-12-03T14:43:12Z",
        }),
      ),
      {
        pool: "gemini",
        atMs: Date.parse("2026-11-30T04:33:27Z"),
        resetsAtMs: Date.parse("2026-12-03T14:43:12Z"),
      },
    );
  });

  it("puts Claude and GPT in the third-party pool", () => {
    assert.strictEqual(
      parseAntigravityQuotaExhaustion(
        errorPayload({
          model: "claude-opus-4-6-thinking",
          date: "Mon, 30 Nov 2026 09:44:01 GMT",
          reset: "2026-12-06T05:27:15Z",
        }),
      )?.pool,
      "third-party",
    );
  });

  it("dates an error without a response date by its reset delay", () => {
    const parsed = parseAntigravityQuotaExhaustion(
      "Error 429, Message: quota, Status: RESOURCE_EXHAUSTED [reason:QUOTA_EXHAUSTED model:gemini-4-neon quotaResetDelay:2h quotaResetTimeStamp:2026-12-03T14:00:00Z]",
    );
    assert.strictEqual(parsed?.atMs, Date.parse("2026-12-03T12:00:00Z"));
  });

  it("reads millisecond and microsecond reset delays", () => {
    const parsed = parseAntigravityQuotaExhaustion(
      "[reason:QUOTA_EXHAUSTED model:models/gemini-4-neon quotaResetDelay:1s500ms250μs quotaResetTimeStamp:2026-12-03T14:00:00Z]",
    );
    assert.strictEqual(parsed?.pool, "gemini");
    assert.strictEqual(parsed?.atMs, Date.parse("2026-12-03T14:00:00Z") - 1_500.25);
  });

  it("ignores rate limits that are not a spent quota", () => {
    assert.strictEqual(
      parseAntigravityQuotaExhaustion(
        'RESOURCE_EXHAUSTED (code 429): Too many requests. "model": "gemini-4-neon"',
      ),
      undefined,
    );
  });
});

describe("estimateAntigravityUsageLimits", () => {
  // A window of 1,000 tokens that ran out on day 2 and resets on day 7.
  const calibrated = {
    records: [record(T0, "gemini-4-hydrogen", 600), record(T0 + 2 * DAY, "gemini-4-hydrogen", 400)],
    exhaustions: [{ pool: "gemini" as const, atMs: T0 + 2 * DAY, resetsAtMs: T0 + 7 * DAY }],
  };

  it("reports no limits before any quota has run out", () => {
    const limits = estimateAntigravityUsageLimits({
      records: calibrated.records,
      exhaustions: [],
      nowMs: T0 + 3 * DAY,
    });
    assert.deepStrictEqual(limits.windows, []);
  });

  it("shows a spent quota until Google's stated reset", () => {
    const [window] = estimateAntigravityUsageLimits({ ...calibrated, nowMs: T0 + 3 * DAY }).windows;
    assert.strictEqual(window?.usedPercent, 100);
    assert.strictEqual(window?.resetsAt, iso(T0 + 7 * DAY));
  });

  it("estimates the next window against the tokens the spent one held", () => {
    const start = T0 + 8 * DAY;
    const [window] = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [...calibrated.records, record(start, "gemini-4-neon", 250)],
      nowMs: start + HOUR,
    }).windows;
    assert.strictEqual(window?.id, "gemini-weekly");
    assert.strictEqual(window?.usedPercent, 25);
    assert.strictEqual(window?.resetsAt, iso(start + 7 * DAY));
  });

  it("never estimates a quota as spent", () => {
    const start = T0 + 8 * DAY;
    const [window] = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [...calibrated.records, record(start, "gemini-4-neon", 1_000)],
      nowMs: start + HOUR,
    }).windows;
    assert.strictEqual(window?.usedPercent, 99);
  });

  it("drops the estimate once a window outgrows the calibration, as after a plan upgrade", () => {
    const start = T0 + 8 * DAY;
    const limits = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [...calibrated.records, record(start, "gemini-4-neon", 5_000)],
      nowMs: start + HOUR,
    });
    assert.deepStrictEqual(limits.windows, []);
  });

  it("stays dropped in later windows after one outgrew the calibration", () => {
    const first = T0 + 8 * DAY;
    const second = first + 8 * DAY;
    const limits = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [
        ...calibrated.records,
        record(first, "gemini-4-neon", 5_000),
        record(second, "gemini-4-neon", 100),
      ],
      nowMs: second + HOUR,
    });
    assert.deepStrictEqual(limits.windows, []);
  });

  it("keeps a quota spent while retries of the same window still fail", () => {
    const [window] = estimateAntigravityUsageLimits({
      records: [...calibrated.records, record(T0 + 2 * DAY + 30 * 60_000, "gemini-4-neon", 10)],
      exhaustions: [
        ...calibrated.exhaustions,
        { pool: "gemini", atMs: T0 + 2 * DAY + HOUR, resetsAtMs: T0 + 7 * DAY + 1_000 },
      ],
      nowMs: T0 + 3 * DAY,
    }).windows;
    assert.strictEqual(window?.usedPercent, 100);
    assert.strictEqual(window?.label, "Gemini weekly");
  });

  it("treats requests that succeed before the reset as an early reset", () => {
    const resumed = T0 + 3 * DAY;
    const [window] = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [...calibrated.records, record(resumed, "gemini-4-hydrogen", 100)],
      nowMs: resumed + HOUR,
    }).windows;
    assert.strictEqual(window?.usedPercent, 10);
    assert.strictEqual(window?.resetsAt, iso(resumed + 7 * DAY));
  });

  it("starts a new window at the first request after one lapses", () => {
    const first = T0 + 8 * DAY;
    const second = first + 9 * DAY;
    const [window] = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [
        ...calibrated.records,
        record(first, "gemini-4-neon", 700),
        record(second, "gemini-4-neon", 200),
      ],
      nowMs: second + HOUR,
    }).windows;
    assert.strictEqual(window?.usedPercent, 20);
    assert.strictEqual(window?.resetsAt, iso(second + 7 * DAY));
  });

  it("keeps the Gemini and third-party pools apart", () => {
    const limits = estimateAntigravityUsageLimits({
      ...calibrated,
      records: [...calibrated.records, record(T0 + 3 * DAY, "claude-sonnet-4-6", 50)],
      nowMs: T0 + 3 * DAY + HOUR,
    });
    assert.deepStrictEqual(
      limits.windows.map((window) => [window.id, window.usedPercent]),
      [["gemini-weekly", 100]],
    );
  });

  it("measures a limit several subagents hit together from the first error", () => {
    const [window] = estimateAntigravityUsageLimits({
      records: [
        record(T0, "gemini-4-hydrogen", 1_000),
        record(T0 + 2 * DAY + 30_000, "gemini-4-hydrogen", 9_000),
        record(T0 + 8 * DAY, "gemini-4-hydrogen", 500),
      ],
      exhaustions: [
        { pool: "gemini", atMs: T0 + 2 * DAY + 60_000, resetsAtMs: T0 + 7 * DAY },
        { pool: "gemini", atMs: T0 + 2 * DAY, resetsAtMs: T0 + 7 * DAY },
      ],
      nowMs: T0 + 8 * DAY + HOUR,
    }).windows;
    assert.strictEqual(window?.usedPercent, 50);
  });
});

describe("5-hour windows", () => {
  // Pro: a window opened at 08:43 ran out at 12:23 after 800 tokens and reset at 13:43.
  const opened = Date.parse("2026-12-06T08:43:21Z");
  const resetsAtMs = Date.parse("2026-12-06T13:43:13Z");
  const session = {
    records: [
      record(opened, "gemini-4-neon", 500),
      record(opened + 3 * HOUR, "gemini-4-neon", 300),
    ],
    exhaustions: [
      { pool: "gemini" as const, atMs: Date.parse("2026-12-06T12:23:44Z"), resetsAtMs },
    ],
  };

  it("tells a 5-hour window from a weekly one by the request that opened it", () => {
    const [window] = estimateAntigravityUsageLimits({
      ...session,
      nowMs: resetsAtMs - HOUR,
    }).windows;
    assert.deepStrictEqual(
      [window?.id, window?.kind, window?.label, window?.usedPercent, window?.resetsAt],
      ["gemini-session", "session", "Gemini 5-hour", 100, iso(resetsAtMs)],
    );
  });

  it("estimates the next 5-hour window from the first request after the reset", () => {
    const next = resetsAtMs + 30_000;
    const [window] = estimateAntigravityUsageLimits({
      ...session,
      records: [...session.records, record(next, "gemini-4-neon", 200)],
      nowMs: next + HOUR,
    }).windows;
    assert.deepStrictEqual(
      [window?.id, window?.usedPercent, window?.resetsAt],
      ["gemini-session", 25, iso(next + 5 * HOUR)],
    );
  });

  it("keeps the weekly estimate beside the 5-hour one", () => {
    const limits = estimateAntigravityUsageLimits({
      records: [record(T0, "gemini-4-hydrogen", 10_000), ...session.records],
      exhaustions: [
        { pool: "gemini", atMs: T0 + HOUR, resetsAtMs: T0 + 7 * DAY },
        ...session.exhaustions,
      ],
      nowMs: resetsAtMs - HOUR,
    });
    assert.deepStrictEqual(
      limits.windows.map((window) => [window.id, window.usedPercent]),
      [
        ["gemini-session", 100],
        ["gemini-weekly", 8],
      ],
    );
  });
});

describe("readAntigravityQuotaExhaustions", () => {
  it.effect("finds quota errors in conversation databases and rereads only changed ones", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "antigravity-quota-" });
      const file = path.join(dir, "conversation.db");
      const database = new NodeSqlite.DatabaseSync(file);
      database.exec(
        "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, step_payload BLOB)",
      );
      const insert = database.prepare("INSERT INTO steps (step_type, step_payload) VALUES (?, ?)");
      insert.run(15, new TextEncoder().encode("QUOTA_EXHAUSTED quoted in a model answer"));
      insert.run(
        17,
        new TextEncoder().encode(
          errorPayload({
            model: "gemini-4-hydrogen-high",
            date: "Wed, 25 Nov 2026 12:30:16 GMT",
            reset: "2026-12-01T11:48:32Z",
          }),
        ),
      );
      database.close();
      yield* fileSystem.writeFileString(path.join(dir, "notes.txt"), "not a database");

      const cache = makeAntigravityExhaustionCache();
      const found = yield* readAntigravityQuotaExhaustions([dir], cache);
      assert.deepStrictEqual(found, [
        {
          pool: "gemini",
          atMs: Date.parse("2026-11-25T12:30:16Z"),
          resetsAtMs: Date.parse("2026-12-01T11:48:32Z"),
        },
      ]);
      const cached = cache.get(file);
      assert.deepStrictEqual(yield* readAntigravityQuotaExhaustions([dir], cache), found);
      assert.strictEqual(cache.get(file), cached);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
