import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { parseHolidayCnYear, refreshCnHolidays } from "./CnWorkdays.ts";
import { isSameSchedule, nextScheduledRunAt } from "./Schedule.ts";

const shanghai = (year: number, month: number, day: number, hour: number) =>
  DateTime.makeZonedUnsafe(
    { year, month, day, hour, minute: 0, second: 0, millisecond: 0 },
    { timeZone: "Asia/Shanghai", adjustForTimeZone: true },
  );
const workdaysAt9 = { type: "fixed_time", timeOfDay: "09:00", calendar: "cn_workdays" } as const;
const next = (from: DateTime.DateTime) => {
  const run = nextScheduledRunAt(workdaysAt9, from);
  return run === null ? null : DateTime.formatIso(run);
};

describe("China statutory workdays", () => {
  it("runs on a make-up Saturday", () => {
    // 2026-02-14 is a Saturday worked before the Spring Festival break.
    expect(next(shanghai(2026, 2, 13, 10))).toBe("2026-02-14T01:00:00.000Z");
  });

  it("skips the weekdays of the Spring Festival break", () => {
    // 2026-02-15 to 2026-02-23 are off, Monday to Friday included.
    expect(next(shanghai(2026, 2, 14, 10))).toBe("2026-02-24T01:00:00.000Z");
  });

  it("runs on a make-up Sunday and skips the National Day break", () => {
    expect(next(shanghai(2026, 9, 19, 10))).toBe("2026-09-20T01:00:00.000Z");
    // 2026-10-01 to 2026-10-07 are off; 2026-10-08 is Thursday.
    expect(next(shanghai(2026, 9, 30, 10))).toBe("2026-10-08T01:00:00.000Z");
  });

  it("keeps ordinary weekends off", () => {
    // 2026-11-27 is a Friday; the next workday is Monday 2026-11-30.
    expect(next(shanghai(2026, 11, 27, 10))).toBe("2026-11-30T01:00:00.000Z");
  });

  it("falls back to Monday to Friday for a year with no published notice", () => {
    // 2030-01-04 is a Friday.
    expect(next(shanghai(2030, 1, 4, 10))).toBe("2030-01-07T01:00:00.000Z");
  });

  it("ignores stored weekdays and treats the calendar as part of the rule", () => {
    expect(isSameSchedule(workdaysAt9, { ...workdaysAt9, weekdays: [1, 2, 3, 4, 5] })).toBe(true);
    expect(isSameSchedule(workdaysAt9, { type: "fixed_time", timeOfDay: "09:00" })).toBe(false);
  });

  it("accepts only a holiday-cn file for the requested year", () => {
    const file = { year: 2028, days: [{ name: "元旦", date: "2028-01-01", isOffDay: true }] };
    expect(parseHolidayCnYear(file, 2028)).toEqual(new Map([["2028-01-01", true]]));
    expect(parseHolidayCnYear(file, 2029)).toBeNull();
    expect(parseHolidayCnYear({ year: 2028, days: [{ date: "2028-01-01" }] }, 2028)).toBeNull();
  });

  it.effect("uses a cached year file without downloading", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-holiday-cn-" });
      // A made-up 2031 notice: Friday 2031-01-03 off, Saturday 2031-01-04 worked.
      yield* fs.writeFileString(
        `${dir}/2031.json`,
        JSON.stringify({
          year: 2031,
          days: [
            { name: "元旦", date: "2031-01-03", isOffDay: true },
            { name: "元旦", date: "2031-01-04", isOffDay: false },
          ],
        }),
      );
      expect(next(shanghai(2031, 1, 2, 10))).toBe("2031-01-03T01:00:00.000Z");
      yield* refreshCnHolidays({ dir, now: shanghai(2031, 1, 2, 10), download: false });
      expect(next(shanghai(2031, 1, 2, 10))).toBe("2031-01-04T01:00:00.000Z");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
