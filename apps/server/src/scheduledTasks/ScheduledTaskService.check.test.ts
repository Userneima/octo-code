import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const baseInput = {
  title: "Inbox notes",
  prompt: "Turn the new files into notes.",
  enabled: true,
  projectId: "project-check",
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

/** Runs `body` against a service whose launches are recorded instead of started. */
const withService = <A, E>(
  body: (
    service: ScheduledTaskService.ScheduledTaskService["Service"],
    launches: Array<string>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-check-" });
    const launches: Array<string> = [];
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeCrypto.layer,
          Scheduler.layer,
          ManagedPolicy.layerTest(),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (input) =>
              Effect.sync(() => {
                launches.push(input.initialMessage?.text ?? "");
                return { threadId: ThreadId.make(`thread-${launches.length}`) } as never;
              }),
            isNonGitProject: () => Effect.succeed(false),
          }),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () => Effect.succeed(null),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ProjectService.ProjectService)({
            getById: () => Effect.succeedSome({ workspaceRoot } as never),
          }),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      return yield* body(yield* ScheduledTaskService.ScheduledTaskService, launches);
    }).pipe(Effect.provide(layer));
  }).pipe(
    Effect.scoped,
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(Layer.merge(SqlitePersistence.layerMemory, NodeServices.layer)),
  );

it.effect("skips the run without starting an agent when the check exits 1", () =>
  withService((service, launches) =>
    Effect.gen(function* () {
      const created = yield* service.upsert(
        yield* decodeInput({ ...baseInput, checkCommand: "echo nothing new; exit 1" }),
      );
      expect(created.task.checkCommand).toBe("echo nothing new; exit 1");

      const result = yield* service.runNow({ id: created.task.id });
      expect(launches).toEqual([]);
      expect(result.threadId).toBeNull();
      expect(result.task.lastRunStatus).toBe("never");
      expect(result.task.runCount).toBe(0);
      expect(result.task.recentChecks?.map(({ outcome, output }) => ({ outcome, output }))).toEqual(
        [{ outcome: "skip", output: "nothing new" }],
      );
    }),
  ),
);

it.effect("runs in the project folder and hands the check output to the agent on exit 0", () =>
  withService((service, launches) =>
    Effect.gen(function* () {
      const created = yield* service.upsert(
        yield* decodeInput({ ...baseInput, checkCommand: "touch new.md && ls" }),
      );
      yield* service.runNow({ id: created.task.id });
      expect(launches).toHaveLength(1);
      expect(launches[0]).toContain("Turn the new files into notes.");
      expect(launches[0]).toContain("new.md");
      const [task] = (yield* service.list()).tasks;
      expect(task?.recentChecks?.[0]?.outcome).toBe("run");
    }),
  ),
);

it.effect("reports a failed check instead of running the agent", () =>
  withService((service, launches) =>
    Effect.gen(function* () {
      const created = yield* service.upsert(
        yield* decodeInput({ ...baseInput, checkCommand: "echo broken >&2; exit 3" }),
      );
      const error = yield* service.runNow({ id: created.task.id }).pipe(Effect.flip);
      // The message becomes the task's last error, which read-only clients see.
      expect(error.message).toBe("The check command exited with code 3.");
      expect(launches).toEqual([]);
      const [task] = (yield* service.list()).tasks;
      expect(task?.recentChecks?.[0]).toMatchObject({ outcome: "error", output: "broken" });
    }),
  ),
);

it.effect("keeps the command on unrelated saves and removes it when cleared", () =>
  withService((service) =>
    Effect.gen(function* () {
      const created = yield* service.upsert(
        yield* decodeInput({ ...baseInput, checkCommand: "exit 1" }),
      );
      const kept = yield* service.upsert(
        yield* decodeInput({ ...baseInput, id: created.task.id, title: "Renamed" }),
      );
      expect(kept.task.checkCommand).toBe("exit 1");
      const cleared = yield* service.upsert(
        yield* decodeInput({ ...baseInput, id: created.task.id, checkCommand: null }),
      );
      expect(cleared.task.checkCommand).toBeUndefined();
    }),
  ),
);
