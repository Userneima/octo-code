import { assert, describe, it } from "@effect/vitest";

import { parseAntigravityOfficialUsage } from "./antigravityOfficialUsage.ts";

const CHECKED_AT = "2026-12-06T15:20:00.000Z";

// Trimmed from a real `antigravity usage --json` run on a Pro account.
const output = (buckets: ReadonlyArray<Record<string, unknown>>) =>
  JSON.stringify({
    status: "SUCCESS",
    response: "",
    command: {
      name: "usage",
      data: {
        groups: [
          { name: "Gemini Models", buckets: buckets.filter((b) => String(b.id).startsWith("g")) },
          {
            name: "Claude and GPT models",
            buckets: buckets.filter((b) => String(b.id).startsWith("3p")),
          },
        ],
      },
    },
  });

describe("parseAntigravityOfficialUsage", () => {
  it("reports Google's remaining quota per pool and window", () => {
    const limits = parseAntigravityOfficialUsage(
      output([
        {
          id: "gemini-weekly",
          window: "weekly",
          remaining_fraction: 0.75,
          reset_time: "2026-12-13T15:02:32Z",
        },
        {
          id: "gemini-5h",
          window: "5h",
          remaining_fraction: 0,
          reset_time: "2026-12-06T20:02:32Z",
        },
        {
          id: "3p-weekly",
          window: "weekly",
          remaining_fraction: 1,
          reset_time: "1970-01-01T00:00:00Z",
        },
        { id: "3p-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
      ]),
      CHECKED_AT,
    );
    assert.deepStrictEqual(limits, {
      checkedAt: CHECKED_AT,
      windows: [
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Gemini weekly",
          usedPercent: 25,
          windowDurationMins: 10_080,
          resetsAt: "2026-12-13T15:02:32.000Z",
        },
        // A spent window reads 100% so routing moves off the pool until it resets.
        {
          id: "gemini-session",
          kind: "session",
          label: "Gemini 5-hour",
          usedPercent: 100,
          windowDurationMins: 300,
          resetsAt: "2026-12-06T20:02:32.000Z",
        },
        // An unused window has no reset time yet.
        {
          id: "third-party-weekly",
          kind: "weekly",
          label: "Claude & GPT weekly",
          usedPercent: 0,
          windowDurationMins: 10_080,
        },
        {
          id: "third-party-session",
          kind: "session",
          label: "Claude & GPT 5-hour",
          usedPercent: 0,
          windowDurationMins: 300,
        },
      ],
    });
  });

  it("skips buckets it does not know", () => {
    const limits = parseAntigravityOfficialUsage(
      output([
        { id: "gemini-daily", window: "24h", remaining_fraction: 0.5 },
        { id: "gemini-5h", window: "5h", remaining_fraction: 0.5 },
      ]),
      CHECKED_AT,
    );
    assert.deepStrictEqual(
      limits?.windows.map((window) => window.id),
      ["gemini-session"],
    );
  });

  it("returns nothing for an error or an unexpected shape, so the estimate takes over", () => {
    assert.strictEqual(
      parseAntigravityOfficialUsage(
        "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.",
        CHECKED_AT,
      ),
      undefined,
    );
    assert.strictEqual(parseAntigravityOfficialUsage(output([]), CHECKED_AT), undefined);
    assert.strictEqual(
      parseAntigravityOfficialUsage(JSON.stringify({ status: "SUCCESS" }), CHECKED_AT),
      undefined,
    );
  });
});
