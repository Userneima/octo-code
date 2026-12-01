/**
 * Installs the newest local fork build at startup, once nothing is running (fork builds come
 * only from `release/fork/`, and Settings → About installed them by hand). Guards: fork builds
 * only, never mid-run, and a version that already failed to start is not retried automatically —
 * the launcher's rollback would otherwise restart-loop through the same broken build.
 */
import { isLiveSubagentShell, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { isForkBuildVersion } from "./forkLocalBuild.ts";
import { ServerSelfUpdate } from "./selfUpdate.ts";

export const AUTO_INSTALL_MARKER_FILE = "auto-install-attempt.json";
const QUIET_WAIT_MS = 10 * 60_000;
const QUIET_POLL_MS = 15_000;
// Resumed turns land a moment after the command gate opens; check only once they are listed.
const STARTUP_DELAY_MS = 30_000;

const AttemptRecord = Schema.Struct({
  version: Schema.String,
  attemptedAt: Schema.String,
});
const AttemptRecordJson = Schema.fromJsonString(AttemptRecord);
const decodeAttemptRecord = Schema.decodeUnknownEffect(AttemptRecordJson);
const encodeAttemptRecord = Schema.encodeSync(AttemptRecordJson);

type QuietCheckableThread = Pick<
  OrchestrationV2ThreadShell,
  | "activeRunId"
  | "activityRunStatus"
  | "status"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
>;

/**
 * Busy covers a live run, a turn waiting on the user, and a background task whose turn already
 * ended: a restart cancels those, so it is not idle time.
 */
export const isThreadBusy = (thread: QuietCheckableThread): boolean =>
  thread.activeRunId !== null || isLiveSubagentShell(thread);

export const isServerQuiet = (snapshot: {
  readonly threads: ReadonlyArray<QuietCheckableThread>;
  readonly archivedThreads: ReadonlyArray<QuietCheckableThread>;
}): boolean => ![...snapshot.threads, ...snapshot.archivedThreads].some(isThreadBusy);

const forkAutoInstallMarkerPath = (baseDir: string, path: Path.Path) =>
  path.join(baseDir, "runtime", AUTO_INSTALL_MARKER_FILE);

const waitForQuiet = Effect.fn("cloud.fork_auto_install.wait_for_quiet")(function* (input: {
  readonly orchestrator: OrchestratorV2["Service"];
  readonly waitMs: number;
  readonly pollMs: number;
}) {
  const deadline = (yield* Clock.currentTimeMillis) + input.waitMs;
  for (;;) {
    const snapshot = yield* input.orchestrator
      .getShellSnapshot()
      .pipe(Effect.orElseSucceed(() => null));
    // A snapshot that will not read counts as busy: never swap while unsure.
    if (snapshot === null) return false;
    if (isServerQuiet(snapshot)) return true;
    if ((yield* Clock.currentTimeMillis) >= deadline) return false;
    yield* Effect.sleep(input.pollMs);
  }
});

/**
 * Runs once at startup. Never fails the server: every outcome is logged and returned.
 */
export const runForkAutoInstall = Effect.fn("cloud.fork_auto_install.run")(function* (
  options: {
    readonly serverVersion?: string;
    readonly waitMs?: number;
    readonly pollMs?: number;
    readonly startupDelayMs?: number;
  } = {},
) {
  const serverVersion = options.serverVersion ?? packageJson.version;
  if (!isForkBuildVersion(serverVersion)) return { status: "not-a-fork-build" } as const;

  const selfUpdate = yield* ServerSelfUpdate;
  const orchestrator = yield* OrchestratorV2;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const found = yield* selfUpdate.findForkLocalBuild();
  if (found === null) return { status: "nothing-newer" } as const;

  const markerPath = forkAutoInstallMarkerPath(config.baseDir, path);
  const attempted = yield* fs.readFileString(markerPath).pipe(
    Effect.flatMap(decodeAttemptRecord),
    Effect.orElseSucceed(() => null),
  );
  if (attempted?.version === found.version) {
    yield* Effect.logWarning(
      "Not installing this fork build automatically again: it already failed to start once. Install it from Settings → About if you want to retry.",
      { version: found.version },
    );
    return { status: "already-attempted", version: found.version } as const;
  }

  const quietOptions = {
    orchestrator,
    waitMs: options.waitMs ?? QUIET_WAIT_MS,
    pollMs: options.pollMs ?? QUIET_POLL_MS,
  };
  const skipWhileBusy = (quiet: boolean) =>
    quiet
      ? Effect.void
      : Effect.logInfo("Skipping the automatic fork build install: a run is still going.", {
          version: found.version,
        });

  yield* Effect.sleep(options.startupDelayMs ?? STARTUP_DELAY_MS);
  let quiet = yield* waitForQuiet(quietOptions);
  yield* skipWhileBusy(quiet);
  if (!quiet) return { status: "busy" } as const;

  // Unpacking and the preflight before the swap take long enough for a scheduled task to start,
  // so prepare first and look for work once more before the launcher is asked to restart.
  const staged = yield* selfUpdate.update({ targetVersion: found.version, stageOnly: true }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!staged) {
    yield* Effect.logWarning("Could not prepare the newer local fork build.", {
      version: found.version,
    });
    return { status: "failed", version: found.version } as const;
  }

  const quietAfterStaging = yield* waitForQuiet({ ...quietOptions, waitMs: 0 });
  yield* skipWhileBusy(quietAfterStaging);
  if (!quietAfterStaging) return { status: "busy" } as const;

  yield* Effect.logInfo("Installing a newer local fork build at startup.", {
    from: serverVersion,
    to: found.version,
  });
  const attemptText = encodeAttemptRecord({
    version: found.version,
    attemptedAt: DateTime.formatIso(yield* DateTime.now),
  } satisfies typeof AttemptRecord.Type);
  // Without the record a build that fails to start would be reinstalled on every boot, which is a
  // restart loop; skip the install instead and leave it to Settings → About.
  const recorded = yield* fs.makeDirectory(path.dirname(markerPath), { recursive: true }).pipe(
    Effect.andThen(fs.writeFileString(markerPath, attemptText)),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!recorded) {
    yield* Effect.logWarning(
      "Not installing the newer local fork build: could not record the attempt. Install it from Settings → About.",
      { version: found.version },
    );
    return { status: "failed", version: found.version } as const;
  }

  return yield* selfUpdate.update({ targetVersion: found.version }).pipe(
    Effect.as({ status: "installing", version: found.version } as const),
    Effect.catch((error) =>
      Effect.gen(function* () {
        // The swap never started, so the next boot may try this version again.
        yield* fs.remove(markerPath).pipe(Effect.orElseSucceed(() => undefined));
        yield* Effect.logWarning("Could not install the newer local fork build.", {
          version: found.version,
          error,
        });
        return { status: "failed", version: found.version } as const;
      }),
    ),
  );
});
