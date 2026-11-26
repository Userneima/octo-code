import { cliArchiveFileName, cliArchivePlatformKey } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { PINNED_RUNTIME_STAGING_PREFIX, pinnedRuntimePaths } from "./pinnedRuntime.ts";
import { compareExactServiceVersions, isExactServiceVersion } from "./serviceProtocol.ts";

/**
 * Private fork builds (`-fork.N`) never come from a release server: fork/scripts/build-mac.sh
 * leaves them under `release/fork/<version>/` in the fork's checkout, and they update from there.
 */
const FORK_RELEASE_DIR_ENV = "T3CODE_FORK_RELEASE_DIR";

export class ForkLocalBuildError extends Schema.TaggedError<ForkLocalBuildError>()(
  "ForkLocalBuildError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export const isForkBuildVersion = (version: string) => /-fork\.\d+$/.test(version);

export const forkReleaseDir = Effect.gen(function* () {
  const configured = yield* Config.String(FORK_RELEASE_DIR_ENV).pipe(Config.option);
  if (Option.isSome(configured) && configured.value.trim() !== "") return configured.value.trim();
  const path = yield* Path.Path;
  return path.join(yield* HostProcess.HomeDirectory, "Developer", "t3code", "release", "fork");
});

/** The newest fork build archived in `releaseDir` for this machine that is newer than `currentVersion`. */
export const findNewestLocalForkBuild = Effect.fn("cloud.fork_local_build.find")(function* (input: {
  readonly releaseDir: string;
  readonly currentVersion: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platformKey = cliArchivePlatformKey(
    yield* HostProcess.Platform,
    yield* HostProcess.Architecture,
  );
  if (platformKey === undefined) return undefined;
  const entries = yield* fs.readDirectory(input.releaseDir).pipe(Effect.orElseSucceed(() => []));
  let newest: string | undefined;
  for (const version of entries) {
    if (!isExactServiceVersion(version) || !isForkBuildVersion(version)) continue;
    if (compareExactServiceVersions(version, input.currentVersion) <= 0) continue;
    if (newest !== undefined && compareExactServiceVersions(version, newest) <= 0) continue;
    const archive = path.join(input.releaseDir, version, cliArchiveFileName(version, platformKey));
    if (yield* fs.exists(archive).pipe(Effect.orElseSucceed(() => false))) newest = version;
  }
  return newest;
});

const runtimeReady = Effect.fn("cloud.fork_local_build.runtime_ready")(function* (
  baseDir: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = pinnedRuntimePaths(path, baseDir, version, yield* HostProcess.Platform);
  const sentinel = yield* fs.readFileString(paths.sentinelPath).pipe(Effect.option);
  const entryExists = yield* fs.exists(paths.entryPath).pipe(Effect.orElseSucceed(() => false));
  return entryExists && Option.isSome(sentinel) && sentinel.value.trim() === version;
});

/**
 * Unpacks fork build `version` from `releaseDir` into this home's runtimes, with the same layout
 * and completion marker a downloaded release gets, so the update that follows finds it in place
 * and downloads nothing. Returns whether the runtime is complete afterwards.
 */
export const stageLocalForkBuild = Effect.fn("cloud.fork_local_build.stage")(function* (input: {
  readonly baseDir: string;
  readonly releaseDir: string;
  readonly version: string;
}) {
  if (!isExactServiceVersion(input.version) || !isForkBuildVersion(input.version)) return false;
  if (yield* runtimeReady(input.baseDir, input.version)) return true;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const platformKey = cliArchivePlatformKey(platform, yield* HostProcess.Architecture);
  if (platformKey === undefined) return false;
  const archive = path.join(
    input.releaseDir,
    input.version,
    cliArchiveFileName(input.version, platformKey),
  );
  if (!(yield* fs.exists(archive).pipe(Effect.orElseSucceed(() => false)))) return false;

  const paths = pinnedRuntimePaths(path, input.baseDir, input.version, platform);
  const versionsDir = path.dirname(paths.versionDir);
  yield* fs.makeDirectory(versionsDir, { recursive: true });
  const stagingDir = yield* fs.makeTempDirectory({
    directory: versionsDir,
    prefix: PINNED_RUNTIME_STAGING_PREFIX,
  });
  yield* Effect.gen(function* () {
    // build-cli-archive.ts wraps the runtime in one `t3-<version>-<platform>/` folder.
    const extracted = yield* runner.run({
      command: "tar",
      args: ["-xzf", archive, "-C", stagingDir, "--strip-components=1"],
      timeout: Duration.minutes(5),
    });
    if (extracted.code !== 0) {
      return yield* new ForkLocalBuildError({
        reason: `tar exited with ${extracted.code} unpacking ${archive}`,
      });
    }
    yield* fs.writeFileString(path.join(stagingDir, ".install-complete"), `${input.version}\n`);
    yield* fs.remove(paths.versionDir, { recursive: true, force: true });
    yield* fs.rename(stagingDir, paths.versionDir);
  }).pipe(
    Effect.onError(() =>
      fs.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore),
    ),
  );
  return yield* runtimeReady(input.baseDir, input.version);
});
