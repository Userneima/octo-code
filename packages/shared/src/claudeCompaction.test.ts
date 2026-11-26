import { describe, expect, it } from "vite-plus/test";

import { compactionThresholdTokens } from "./claudeCompaction.ts";

describe("compactionThresholdTokens", () => {
  it("keeps 200K for large windows and compacts a smaller window at 80%", () => {
    expect(compactionThresholdTokens(400_000)).toBe(200_000);
    expect(compactionThresholdTokens(1_000_000)).toBe(200_000);
    expect(compactionThresholdTokens(200_000)).toBe(160_000);
    expect(compactionThresholdTokens(128_000)).toBe(102_400);
    expect(compactionThresholdTokens(null)).toBe(200_000);
    expect(compactionThresholdTokens(undefined)).toBe(200_000);
    expect(compactionThresholdTokens(0)).toBe(200_000);
  });
});
