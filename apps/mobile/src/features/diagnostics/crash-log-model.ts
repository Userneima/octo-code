export interface UpdatesLogEntryLike {
  readonly timestamp: number;
  readonly message: string;
  readonly code: string;
  readonly level: string;
}

export interface CrashRecord {
  readonly timestamp: number;
  /** iOS dates a native crash only to a window, often a day, that ends at `timestamp`. */
  readonly windowStart?: number;
  readonly description: string;
  readonly frames: ReadonlyArray<string>;
  readonly detail: string;
}

/** What Observe stores about a session that ended, narrowed to the fields a crash report needs. */
export interface EndedSessionLike {
  readonly logs?: ReadonlyArray<{
    readonly name: string;
    readonly severity: string;
    readonly timestamp: string;
    readonly attributes?: Readonly<Record<string, unknown>> | null;
  }> | null;
  readonly crashReport?: {
    readonly timestampBegin: string;
    readonly timestampEnd?: string | null;
    readonly signal?: number | null;
    readonly terminationReason?: string | null;
    /** An object on iOS, text on Android. */
    readonly exceptionReason?: { readonly composedMessage?: string } | string | null;
  } | null;
  readonly app?: { readonly updatesInfo?: { readonly updateId?: string | null } | null } | null;
}

const FATAL_PREFIX = "ErrorRecovery fatal exception: ";
const DESCRIPTION_PREFIX = "Description: ";
const UNHANDLED_PREFIX = "Unhandled JS Exception: ";

export function parseStartupCrashRecords(
  entries: ReadonlyArray<UpdatesLogEntryLike>,
): ReadonlyArray<CrashRecord> {
  const records: CrashRecord[] = [];
  for (const entry of entries) {
    if (entry.code !== "JSRuntimeError" || !entry.message.startsWith(FATAL_PREFIX)) continue;
    const body = entry.message.slice(FATAL_PREFIX.length);
    const lines = body.split("\n");
    const descriptionLine = lines.find((line) => line.startsWith(DESCRIPTION_PREFIX));
    if (descriptionLine === undefined) continue;
    let description = descriptionLine.slice(DESCRIPTION_PREFIX.length).trim();
    if (description.startsWith(UNHANDLED_PREFIX)) {
      description = description.slice(UNHANDLED_PREFIX.length);
    }
    records.push({
      timestamp: entry.timestamp,
      description,
      frames: stackFrames(body),
      detail: body.trim(),
    });
  }
  return records.sort((left, right) => right.timestamp - left.timestamp);
}

/** expo-updates stops recording errors ten seconds after launch; Observe keeps the later ones. */
export function parseEndedSessionCrashes(
  sessions: ReadonlyArray<EndedSessionLike>,
): ReadonlyArray<CrashRecord> {
  return sessions.flatMap((session) => {
    const updateId = session.app?.updatesInfo?.updateId;
    const record = (time: string, description: string, stack: string): CrashRecord => ({
      timestamp: Date.parse(time),
      description,
      frames: stackFrames(stack),
      detail: [updateId ? `Update: ${updateId}` : "", description, stack]
        .filter((line) => line !== "")
        .join("\n"),
    });
    const errors = (session.logs ?? [])
      .filter((log) => log.name === "js.exception" && log.severity === "fatal")
      .map((log) => {
        const type = text(log.attributes?.["exception.type"]);
        const message = text(log.attributes?.["exception.message"]);
        return record(
          log.timestamp,
          type && !message.startsWith(type) ? `${type}: ${message}` : message,
          text(log.attributes?.["exception.stacktrace"]),
        );
      });
    const crash = session.crashReport;
    // A fatal JavaScript error also ends in a native crash report, which says less.
    if (!crash || errors.length > 0) return errors;
    const reason = crash.exceptionReason;
    const description =
      text(typeof reason === "string" ? reason : reason?.composedMessage) ||
      text(crash.terminationReason) ||
      `Native crash (signal ${crash.signal ?? "unknown"})`;
    if (!crash.timestampEnd) return [record(crash.timestampBegin, description, "")];
    return [
      {
        ...record(crash.timestampEnd, description, ""),
        windowStart: Date.parse(crash.timestampBegin),
      },
    ];
  });
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Both stores record a crash during launch, a moment apart. */
export function mergeCrashRecords(
  startup: ReadonlyArray<CrashRecord>,
  ended: ReadonlyArray<CrashRecord>,
): ReadonlyArray<CrashRecord> {
  const later = ended.filter(
    (record) =>
      record.windowStart !== undefined ||
      !startup.some((known) => Math.abs(known.timestamp - record.timestamp) < 5_000),
  );
  return [...startup, ...later].sort((left, right) => right.timestamp - left.timestamp);
}

function stackFrames(stack: string): ReadonlyArray<string> {
  return stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .map(compactFrame);
}

function compactFrame(line: string): string {
  const match = /^at (.+?) \((.*)\)$/.exec(line);
  if (!match) return line.slice("at ".length);
  const [, name = "", location = ""] = match;
  const file = location.slice(location.lastIndexOf("/") + 1);
  return location === "<anonymous>" ? name : `${name} (${file})`;
}

export function crashTime(record: CrashRecord, format: (date: Date) => string): string {
  const end = format(new Date(record.timestamp));
  return record.windowStart === undefined
    ? end
    : `${format(new Date(record.windowStart))} – ${end}`;
}

export function formatCrashReport(
  records: ReadonlyArray<CrashRecord>,
  app: { readonly version: string; readonly build: string },
): string {
  const header = `yuchao-code ${app.version} (${app.build})`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- crash report text shared with maintainers
  if (records.length === 0) return `${header}\nNo crashes recorded.`;
  return [
    header,
    ...records.map(
      (record) => `\n--- ${crashTime(record, (date) => date.toISOString())} ---\n${record.detail}`,
    ),
  ].join("\n");
}
