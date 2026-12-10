import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { isMissedFixedTimeRun, isSameSchedule, nextScheduledRunAt } from "./Schedule.ts";

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
  });

  describe("cron rules", () => {
    const shanghai = (day: number, hour: number, minute = 0) =>
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 11, day, hour, minute, second: 0, millisecond: 0 },
        { timeZone: "Asia/Shanghai", adjustForTimeZone: true },
      );
    const nextIso = (expression: string, from: DateTime.DateTime) => {
      const next = nextScheduledRunAt({ type: "cron", expression }, from);
      return next === null ? null : DateTime.formatIso(next);
    };

    it("runs on the next weekday at 9:00 in the server's zone", () => {
      // 2026-11-27 is a Friday; 9:00 in Shanghai is 01:00 UTC.
      expect(nextIso("0 9 * * 1-5", shanghai(27, 10))).toBe("2026-11-30T01:00:00.000Z");
      expect(nextIso("0 9 * * 1-5", shanghai(26, 8, 59))).toBe("2026-11-26T01:00:00.000Z");
    });

    it("runs at each listed time, strictly after the current one", () => {
      expect(nextIso("0 9,19 * * *", shanghai(25, 10))).toBe("2026-11-25T11:00:00.000Z");
      expect(nextIso("0 9,19 * * *", shanghai(25, 19))).toBe("2026-11-26T01:00:00.000Z");
    });

    it("has no next run for an expression that does not parse", () => {
      expect(nextIso("not a cron", shanghai(25, 10))).toBeNull();
    });

    it("treats spacing-only edits as the same rule", () => {
      expect(
        isSameSchedule(
          { type: "cron", expression: "0 9 * * 1-5" },
          { type: "cron", expression: " 0  9 * *   1-5" },
        ),
      ).toBe(true);
      expect(
        isSameSchedule(
          { type: "cron", expression: "0 9 * * 1-5" },
          { type: "cron", expression: "0 9 * * *" },
        ),
      ).toBe(false);
    });

    it("skips an occurrence missed while the server was off, like fixed times", () => {
      const schedule = { type: "cron", expression: "0 9 * * *" } as const;
      expect(isMissedFixedTimeRun(schedule, shanghai(25, 9), shanghai(25, 9, 5))).toBe(false);
      expect(isMissedFixedTimeRun(schedule, shanghai(25, 9), shanghai(25, 9, 30))).toBe(true);
    });
  });
});
