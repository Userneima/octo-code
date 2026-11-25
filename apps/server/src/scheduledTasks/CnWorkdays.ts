import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import { BUNDLED_CN_HOLIDAYS } from "./cnHolidaysBundled.ts";

/** Year -> date (YYYY-MM-DD) -> true for a day off, false for a make-up workday. */
export type CnHolidays = ReadonlyMap<number, ReadonlyMap<string, boolean>>;

const fromRecord = (record: Readonly<Record<string, boolean>>) => new Map(Object.entries(record));

let current: CnHolidays = new Map(
  Object.entries(BUNDLED_CN_HOLIDAYS).map(([year, days]) => [Number(year), fromRecord(days)]),
);

// One process-wide calendar: schedule math is synchronous and runs in many places.
export const currentCnHolidays = (): CnHolidays => current;

const setYear = (year: number, days: ReadonlyMap<string, boolean>) => {
  const next = new Map(current);
  next.set(year, days);
  current = next;
};

/**
 * A statutory workday in mainland China: listed days follow the State Council notice
 * (holidays off, make-up Saturdays and Sundays on); unlisted days are Monday to Friday.
 * A year with no published notice falls back to Monday to Friday.
 */
export function isCnWorkday(
  parts: {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly weekDay: number;
  },
  holidays: CnHolidays = current,
): boolean {
  const date = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const off = holidays.get(parts.year)?.get(date);
  return off === undefined ? parts.weekDay >= 1 && parts.weekDay <= 5 : !off;
}

/** Reads one holiday-cn year file; null when it is not that year's data. */
export function parseHolidayCnYear(
  json: unknown,
  year: number,
): ReadonlyMap<string, boolean> | null {
  if (typeof json !== "object" || json === null) return null;
  const { year: fileYear, days } = json as { year?: unknown; days?: unknown };
  if (fileYear !== year || !Array.isArray(days)) return null;
  const parsed = new Map<string, boolean>();
  for (const entry of days) {
    const { date, isOffDay } = (entry ?? {}) as { date?: unknown; isOffDay?: unknown };
    if (typeof date !== "string" || !date.startsWith(`${year}-`) || typeof isOffDay !== "boolean")
      return null;
    parsed.set(date, isOffDay);
  }
  return parsed;
}

const SOURCES = [
  "https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master",
  "https://raw.githubusercontent.com/NateScarlet/holiday-cn/master",
];
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Loads cached years from `dir`, then downloads this year and next year when their
 * cache is missing or a week old. A failed download keeps what is already known.
 */
export const refreshCnHolidays = Effect.fn("CnWorkdays.refresh")(function* (input: {
  readonly dir: string;
  readonly now: DateTime.DateTime;
  readonly download: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const thisYear = DateTime.toParts(input.now).year;
  const nowMs = DateTime.toEpochMillis(input.now);
  for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
    const file = path.join(input.dir, `${year}.json`);
    const cached = yield* fs.readFileString(file).pipe(
      Effect.map((text) => parseHolidayCnYear(JSON.parse(text), year)),
      Effect.orElseSucceed(() => null),
    );
    if (cached !== null) setYear(year, cached);
    if (!input.download || year < thisYear) continue;
    const modifiedMs = yield* fs.stat(file).pipe(
      Effect.map((info) =>
        Option.match(info.mtime, { onNone: () => 0, onSome: (d) => d.getTime() }),
      ),
      Effect.orElseSucceed(() => 0),
    );
    if (cached !== null && nowMs - modifiedMs < REFRESH_AFTER_MS) continue;
    for (const source of SOURCES) {
      const text = yield* HttpClient.get(`${source}/${year}.json`).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.text),
        Effect.timeout("15 seconds"),
        Effect.provide(FetchHttpClient.layer),
        Effect.orElseSucceed(() => null),
      );
      const parsed = text === null ? null : parseHolidayCnYear(safeJson(text), year);
      if (parsed === null) continue;
      setYear(year, parsed);
      yield* fs.makeDirectory(input.dir, { recursive: true }).pipe(Effect.ignore);
      yield* fs.writeFileString(file, text ?? "").pipe(Effect.ignore);
      break;
    }
  }
});

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
