import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  AUTO_INSTALL_MARKER_FILE,
  isServerQuiet,
  isThreadBusy,
  runForkAutoInstall,
} from "./forkAutoInstall.ts";
import { ServerSelfUpdate } from "./selfUpdate.ts";

const idle = {
  activeRunId: null,
  activityRunStatus: null,
  status: "idle" as const,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
};

it("treats a live run, an activity status or a live shell as busy", () => {
  expect(isThreadBusy(idle)).toBe(false);
  expect(isThreadBusy({ ...idle, activeRunId: "run-1" as never })).toBe(true);
  expect(isThreadBusy({ ...idle, activityRunStatus: "running" })).toBe(true);
  expect(isThreadBusy({ ...idle, status: "waiting" })).toBe(true);
  // A turn that ended while its background command still runs is not idle time: a restart kills it.
  expect(
    isThreadBusy({
      ...idle,
      pendingBackgroundTasks: [{ id: "task-1" } as never],
    }),
  ).toBe(true);
  expect(isThreadBusy({ ...idle, pendingRuntimeRequest: { id: "request-1" } as never })).toBe(true);
  expect(
    isServerQuiet({ threads: [idle], archivedThreads: [{ ...idle, status: "running" }] }),
  ).toBe(false);
  expect(isServerQuiet({ threads: [idle], archivedThreads: [] })).toBe(true);
});

interface HarnessOptions {
  readonly found: { readonly version: string } | null;
  readonly threads?: ReadonlyArray<{
    activeRunId: unknown;
    activityRunStatus: "running" | null;
    status: "idle";
    pendingRuntimeRequest: unknown;
    pendingBackgroundTasks: ReadonlyArray<unknown>;
  }>;
  readonly serverVersion?: string;
  readonly installFails?: boolean;
  readonly snapshotFails?: boolean;
  readonly baseDirIsUnwritable?: boolean;
}

/** One temp base dir per test; run twice against the same base dir to exercise the record. */
const runInstall = (baseDir: string, installs: Ref.Ref<number>, options: HarnessOptions) =>
  Effect.gen(function* () {
    const selfUpdate = {
      findForkLocalBuild: () => Effect.succeed(options.found),
      update: (input: { readonly stageOnly?: boolean }) =>
        Effect.gen(function* () {
          // The stage step only prepares; the swap is what counts as an install.
          if (input.stageOnly === true) {
            return { targetVersion: options.found?.version, method: "boot-service" } as never;
          }
          yield* Ref.update(installs, (count) => count + 1);
          if (options.installFails === true) return yield* Effect.fail({ message: "no" } as never);
          return { targetVersion: options.found?.version, method: "boot-service" } as never;
        }),
    } as unknown as ServerSelfUpdate["Service"];
    const orchestrator = {
      getShellSnapshot: () =>
        options.snapshotFails === true
          ? Effect.fail({ message: "no snapshot" } as never)
          : Effect.succeed({ threads: options.threads ?? [], archivedThreads: [] }),
    } as unknown as OrchestratorV2["Service"];
    const config = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
    );
    const result = yield* runForkAutoInstall({
      serverVersion: options.serverVersion ?? "0.1.13-fork.93",
      waitMs: 0,
      pollMs: 1,
      startupDelayMs: 0,
    }).pipe(
      Effect.provideService(ServerSelfUpdate, selfUpdate),
      Effect.provideService(OrchestratorV2, orchestrator),
      Effect.provideService(ServerConfig.ServerConfig, config),
    );
    const markerPath = (yield* Path.Path).join(baseDir, "runtime", AUTO_INSTALL_MARKER_FILE);
    const markerExists = yield* (yield* FileSystem.FileSystem)
      .exists(markerPath)
      .pipe(Effect.orElseSucceed(() => false));
    return { result, installs: yield* Ref.get(installs), markerExists, markerPath };
  });

const withHarness = <A, E, R>(
  body: (baseDir: string, installs: Ref.Ref<number>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped();
    const installs = yield* Ref.make(0);
    return yield* body(baseDir, installs);
  }).pipe(Effect.provide(NodeServices.layer));

it.effect("installs a newer local fork build once, then leaves that version alone", () =>
  withHarness((baseDir, installs) =>
    Effect.gen(function* () {
      const first = yield* runInstall(baseDir, installs, { found: { version: "0.1.13-fork.120" } });
      expect(first.result).toEqual({ status: "installing", version: "0.1.13-fork.120" });
      expect(first.installs).toBe(1);
      expect(first.markerExists).toBe(true);

      // A failed start rolls the launcher back to this version; the next boot must not retry it.
      const second = yield* runInstall(baseDir, installs, {
        found: { version: "0.1.13-fork.120" },
      });
      expect(second.result).toEqual({ status: "already-attempted", version: "0.1.13-fork.120" });
      expect(second.installs).toBe(1);
    }),
  ),
);

it.effect("does not install while a run is still going", () =>
  withHarness((baseDir, installs) =>
    Effect.gen(function* () {
      const result = yield* runInstall(baseDir, installs, {
        found: { version: "0.1.13-fork.120" },
        threads: [
          {
            activeRunId: "run-1",
            activityRunStatus: "running",
            status: "idle",
            pendingRuntimeRequest: null,
            pendingBackgroundTasks: [],
          },
        ],
      });
      expect(result.result).toEqual({ status: "busy" });
      expect(result.installs).toBe(0);
      expect(result.markerExists).toBe(false);
    }),
  ),
);

it.effect("does nothing when no newer build exists or this is not a fork build", () =>
  withHarness((baseDir, installs) =>
    Effect.gen(function* () {
      const none = yield* runInstall(baseDir, installs, { found: null });
      expect(none.result).toEqual({ status: "nothing-newer" });
      const official = yield* runInstall(baseDir, installs, {
        found: { version: "0.1.14-fork.1" },
        serverVersion: "0.1.13",
      });
      expect(official.result).toEqual({ status: "not-a-fork-build" });
      expect(official.installs).toBe(0);
    }),
  ),
);

it.effect("a failed install clears the record so the next boot retries", () =>
  withHarness((baseDir, installs) =>
    Effect.gen(function* () {
      const result = yield* runInstall(baseDir, installs, {
        found: { version: "0.1.13-fork.120" },
        installFails: true,
      });
      expect(result.result).toEqual({ status: "failed", version: "0.1.13-fork.120" });
      expect(result.installs).toBe(1);
      expect(result.markerExists).toBe(false);
    }),
  ),
);

it.effect("counts a snapshot it cannot read as busy instead of swapping", () =>
  withHarness((baseDir, installs) =>
    Effect.gen(function* () {
      const result = yield* runInstall(baseDir, installs, {
        found: { version: "0.1.13-fork.120" },
        snapshotFails: true,
      });
      expect(result.result).toEqual({ status: "busy" });
      expect(result.installs).toBe(0);
    }),
  ),
);

it.effect("does not install when it cannot record the attempt", () =>
  withHarness((baseDir, installs) =>
    Effect.gen(function* () {
      // A plain file named `runtime` makes both the directory and the record unwritable.
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString((yield* Path.Path).join(baseDir, "runtime"), "not a directory");
      const result = yield* runInstall(baseDir, installs, {
        found: { version: "0.1.13-fork.120" },
      });
      expect(result.result).toEqual({ status: "failed", version: "0.1.13-fork.120" });
      expect(result.installs).toBe(0);
    }),
  ),
);
