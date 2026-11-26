import {
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  type ScheduledTask,
  type ScheduledTaskCheckRecord,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProcessRunner from "../processRunner.ts";

// Fork-only tables, created here instead of in a numbered migration so upstream
// migrations keep their numbers and the official app can still open the database.
export const ensureCheckTables = Effect.fn("ScheduledTaskChecks.ensureTables")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_scheduled_task_check_commands (
      task_id TEXT PRIMARY KEY,
      command TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_scheduled_task_check_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      outcome TEXT NOT NULL,
      exit_code INTEGER,
      output TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_scheduled_task_check_runs_task
    ON fork_scheduled_task_check_runs (task_id, id)
  `;
  // Tasks a thread move paused, so a retried move still reports them; cleared when re-enabled.
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_scheduled_task_move_pauses (task_id TEXT PRIMARY KEY)
  `;
});

export const clearMovePause = Effect.fn("ScheduledTaskChecks.clearMovePause")(function* (
  sql: SqlClient.SqlClient,
  taskId: string,
) {
  yield* sql`DELETE FROM fork_scheduled_task_move_pauses WHERE task_id = ${taskId}`;
});

const KEPT_CHECKS_PER_TASK = 20;
const SHOWN_CHECKS_PER_TASK = 5;
const STORED_OUTPUT_CHARS = 400;
const PROMPT_OUTPUT_CHARS = 16_000;
const CHECK_TIMEOUT = "2 minutes";

export interface TaskChecks {
  readonly command: string;
  readonly recent: ReadonlyArray<ScheduledTaskCheckRecord>;
}

/** Check commands and their latest results, by task id. */
export const readChecks = Effect.fn("ScheduledTaskChecks.read")(function* (
  sql: SqlClient.SqlClient,
  taskId?: string,
) {
  const commands = yield* sql<{ task_id: string; command: string }>`
    SELECT task_id, command FROM fork_scheduled_task_check_commands
    ${taskId === undefined ? sql`` : sql`WHERE task_id = ${taskId}`}
  `;
  const runs = yield* sql<{
    task_id: string;
    checked_at: string;
    outcome: string;
    exit_code: number | null;
    output: string;
  }>`
    SELECT task_id, checked_at, outcome, exit_code, output FROM fork_scheduled_task_check_runs
    ${taskId === undefined ? sql`` : sql`WHERE task_id = ${taskId}`}
    ORDER BY id DESC
  `;
  const recent = new Map<string, ScheduledTaskCheckRecord[]>();
  for (const run of runs) {
    const list = recent.get(run.task_id) ?? [];
    if (list.length >= SHOWN_CHECKS_PER_TASK) continue;
    list.push({
      checkedAt: run.checked_at,
      outcome: run.outcome,
      exitCode: run.exit_code,
      output: run.output,
    });
    recent.set(run.task_id, list);
  }
  return new Map<string, TaskChecks>(
    commands.map((row) => [
      row.task_id,
      { command: row.command, recent: recent.get(row.task_id) ?? [] },
    ]),
  );
});

export function withChecks(
  task: ScheduledTask,
  checks: ReadonlyMap<string, TaskChecks>,
): ScheduledTask {
  const entry = checks.get(task.id);
  return entry === undefined
    ? task
    : { ...task, checkCommand: entry.command, recentChecks: entry.recent };
}

/**
 * The command and what it printed can carry anything the host's shell can read, so only a
 * client that may run a terminal sees them; others keep each check's outcome and time.
 */
export function withCheckDetailsFor(
  task: ScheduledTask,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
): ScheduledTask {
  if (scopes.includes(AuthTerminalOperateScope)) return task;
  const { checkCommand: _command, recentChecks, ...rest } = task;
  return recentChecks === undefined
    ? rest
    : { ...rest, recentChecks: recentChecks.map((record) => ({ ...record, output: "" })) };
}

export const saveCheckCommand = Effect.fn("ScheduledTaskChecks.saveCommand")(function* (
  sql: SqlClient.SqlClient,
  taskId: string,
  command: string | null,
) {
  const trimmed = command?.trim() ?? "";
  if (trimmed === "") {
    yield* sql`DELETE FROM fork_scheduled_task_check_commands WHERE task_id = ${taskId}`;
    return;
  }
  yield* sql`
    INSERT INTO fork_scheduled_task_check_commands (task_id, command) VALUES (${taskId}, ${trimmed})
    ON CONFLICT (task_id) DO UPDATE SET command = excluded.command
  `;
});

export const deleteChecks = Effect.fn("ScheduledTaskChecks.delete")(function* (
  sql: SqlClient.SqlClient,
  taskId: string,
) {
  yield* sql`DELETE FROM fork_scheduled_task_check_commands WHERE task_id = ${taskId}`;
  yield* sql`DELETE FROM fork_scheduled_task_check_runs WHERE task_id = ${taskId}`;
  yield* clearMovePause(sql, taskId);
});

export interface CheckResult {
  readonly outcome: "run" | "skip" | "error";
  readonly exitCode: number | null;
  readonly stdout: string;
  /** What the history shows: stdout for a run, the tail of stdout and stderr otherwise. */
  readonly excerpt: string;
}

/** Exit 0 runs the task, exit 1 skips this occurrence, anything else is an error. */
function classifyCheck(output: {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}): CheckResult {
  const stdout = output.stdout.trim();
  const combined = [stdout, output.stderr.trim()].filter(Boolean).join("\n");
  if (output.timedOut) {
    return {
      outcome: "error",
      exitCode: null,
      stdout,
      excerpt: `Timed out after ${CHECK_TIMEOUT}.`,
    };
  }
  const outcome = output.code === 0 ? "run" : output.code === 1 ? "skip" : "error";
  return {
    outcome,
    exitCode: output.code,
    stdout,
    excerpt:
      outcome === "run"
        ? stdout.slice(0, STORED_OUTPUT_CHARS)
        : combined.slice(-STORED_OUTPUT_CHARS),
  };
}

export const runCheckCommand = Effect.fn("ScheduledTaskChecks.run")(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly command: string;
  readonly cwd: string | undefined;
  readonly platform: NodeJS.Platform;
}) {
  const runner = yield* ProcessRunner.make().pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
  );
  return yield* runner
    .run({
      ...(input.platform === "win32"
        ? { command: "cmd.exe", args: ["/d", "/s", "/c", input.command] }
        : { command: "/bin/sh", args: ["-c", input.command] }),
      cwd: input.cwd,
      timeout: CHECK_TIMEOUT,
      timeoutBehavior: "timedOutResult",
      outputMode: "truncate",
      maxOutputBytes: 256 * 1024,
    })
    .pipe(
      Effect.map((output) =>
        classifyCheck({
          code: output.code === null ? null : Number(output.code),
          timedOut: output.timedOut,
          stdout: output.stdout,
          stderr: output.stderr,
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed<CheckResult>({
          outcome: "error",
          exitCode: null,
          stdout: "",
          excerpt: error.message.slice(0, STORED_OUTPUT_CHARS),
        }),
      ),
    );
});

export const recordCheck = Effect.fn("ScheduledTaskChecks.record")(function* (
  sql: SqlClient.SqlClient,
  taskId: string,
  checkedAtIso: string,
  result: CheckResult,
) {
  yield* sql`
    INSERT INTO fork_scheduled_task_check_runs (task_id, checked_at, outcome, exit_code, output)
    VALUES (${taskId}, ${checkedAtIso}, ${result.outcome}, ${result.exitCode}, ${result.excerpt})
  `;
  yield* sql`
    DELETE FROM fork_scheduled_task_check_runs
    WHERE task_id = ${taskId} AND id NOT IN (
      SELECT id FROM fork_scheduled_task_check_runs WHERE task_id = ${taskId}
      ORDER BY id DESC LIMIT ${KEPT_CHECKS_PER_TASK}
    )
  `;
});

export function checkErrorMessage(result: CheckResult): string {
  const status =
    result.exitCode === null ? "did not finish" : `exited with code ${result.exitCode}`;
  // No excerpt: this becomes the task's last error, which every reader of the list sees.
  return `The check command ${status}.`;
}

/**
 * The agent sees what the check found, so the prompt can say "handle the files listed below".
 * The command itself stays out: only clients that may run a terminal are shown it.
 */
export function promptWithCheckOutput(prompt: string, stdout: string): string {
  if (stdout === "") return prompt;
  const output =
    stdout.length > PROMPT_OUTPUT_CHARS
      ? `${stdout.slice(0, PROMPT_OUTPUT_CHARS)}\n[output truncated]`
      : stdout;
  return `${prompt}\n\nOutput of the check command:\n\`\`\`\n${output}\n\`\`\``;
}
