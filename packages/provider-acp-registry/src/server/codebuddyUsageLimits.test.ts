import { assert, describe, it } from "@effect/vitest";

import {
  estimateCodebuddyUsageLimits,
  parseCodebuddyQuotaReset,
  parseCodebuddySessionLog,
} from "./codebuddyUsageLimits.ts";

const HOUR = 60 * 60_000;
const T0 = Date.parse("2026-12-07T07:54:35Z");

// Lines trimmed from WorkBuddy 2.190's ~/.codebuddy/projects session logs.
const call = (timestamp: number, totalTokens: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    timestamp,
    type: "function_call",
    providerData: {
      conversationRequestId: "turn-1",
      model: "deepseek-v4.1-flash",
      requestModelName: "DeepSeek-V4.1-Flash",
      rawUsage: { total_tokens: totalTokens, credit: 0.3, quota: null, ...extra },
    },
  });
const quotaError = (timestamp: number, reset: string) =>
  JSON.stringify({
    timestamp,
    type: "message",
    role: "assistant",
    status: "incomplete",
    providerData: {
      conversationRequestId: "turn-1",
      skipRun: true,
      error: {
        code: 6004,
        status: 429,
        message: `429 您的使用量已超出频率限制，将在 ${reset} UTC+8 重置，您也可以切换其他模型继续使用。 (req/session)`,
      },
    },
  });

// The window opened at T0 held 200M tokens before the error; its reset is T0 + 24h.
const exhaustedDay = [
  call(T0, 120_000_000),
  call(T0 + 10 * HOUR, 80_000_000),
  quotaError(T0 + 19 * HOUR, "2026-12-08 15:54:35"),
];

describe("parseCodebuddyQuotaReset", () => {
  it("reads the Beijing-time reset in the 429 sentence", () => {
    assert.strictEqual(
      parseCodebuddyQuotaReset("将在 2026-12-08 15:54:35 UTC+8 重置"),
      Date.parse("2026-12-08T07:54:35Z"),
    );
    assert.strictEqual(parseCodebuddyQuotaReset("Quota exceeded: model overloaded"), undefined);
  });
});

describe("parseCodebuddySessionLog", () => {
  it("counts total tokens per call and gives an error the model of its turn", () => {
    const log = parseCodebuddySessionLog(
      [...exhaustedDay, '{"type":"reasoning"}', "not json"].join("\n"),
    );
    assert.deepStrictEqual(
      log.records.map((record) => record.tokens),
      [120_000_000, 80_000_000],
    );
    assert.deepStrictEqual(log.exhaustions, [
      {
        model: "deepseek-v4.1-flash",
        atMs: T0 + 19 * HOUR,
        resetsAtMs: T0 + 24 * HOUR,
      },
    ]);
    assert.strictEqual(log.modelNames.get("deepseek-v4.1-flash"), "DeepSeek-V4.1-Flash");
  });
});

describe("estimateCodebuddyUsageLimits", () => {
  const estimate = (lines: ReadonlyArray<string>, nowMs: number) =>
    estimateCodebuddyUsageLimits({ log: parseCodebuddySessionLog(lines.join("\n")), nowMs });

  it("shows a spent quota until WorkBuddy's stated reset", () => {
    const window = estimate(exhaustedDay, T0 + 20 * HOUR)?.windows[0];
    assert.deepStrictEqual(window, {
      id: "deepseek-v4.1-flash-24h",
      kind: "other",
      modelIds: ["deepseek-v4.1-flash"],
      windowDurationMins: 24 * 60,
      label: "DeepSeek-V4.1-Flash 24-hour",
      usedPercent: 100,
      resetsAt: "2026-12-08T07:54:35.000Z",
    });
  });

  it("estimates the next window from the tokens the spent one held", () => {
    const nextStart = T0 + 30 * HOUR;
    const window = estimate(
      [...exhaustedDay, call(nextStart, 50_000_000), call(nextStart + HOUR, 20_000_000)],
      nextStart + 2 * HOUR,
    )?.windows[0];
    assert.strictEqual(window?.label, "DeepSeek-V4.1-Flash 24-hour (estimated)");
    assert.strictEqual(window?.usedPercent, 35);
    assert.strictEqual(window?.resetsAt, "2026-12-09T13:54:35.000Z");
  });

  it("never estimates a quota as spent", () => {
    const nextStart = T0 + 30 * HOUR;
    const window = estimate([...exhaustedDay, call(nextStart, 199_999_999)], nextStart + HOUR)
      ?.windows[0];
    assert.strictEqual(window?.usedPercent, 99);
  });

  it("drops the estimate once a later window outgrows the calibration", () => {
    const nextStart = T0 + 30 * HOUR;
    const limits = estimate(
      [...exhaustedDay, call(nextStart, 150_000_000), call(nextStart + HOUR, 60_000_000)],
      nextStart + 2 * HOUR,
    );
    assert.strictEqual(limits, undefined);
  });

  it("prefers the server's own reading when a call carries one", () => {
    const nextStart = T0 + 30 * HOUR;
    const reset = Math.floor((nextStart + 24 * HOUR) / 1000);
    const window = estimate(
      [
        ...exhaustedDay,
        call(nextStart, 10_000_000, {
          quota: { model: "deepseek-v4.1-flash-economy", percent: 42, reset_at: String(reset) },
        }),
      ],
      nextStart + HOUR,
    )?.windows[0];
    assert.strictEqual(window?.label, "DeepSeek-V4.1-Flash 24-hour");
    assert.strictEqual(window?.usedPercent, 42);
  });

  it("shows nothing for models that never ran out", () => {
    assert.strictEqual(estimate([call(T0, 1_000)], T0 + HOUR), undefined);
  });
});
