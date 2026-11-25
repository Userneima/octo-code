import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, vi } from "vite-plus/test";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

afterEach(() => vi.unstubAllEnvs());

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const launches: Array<string> = [];
afterEach(() => {
  launches.length = 0;
});

const serviceLayer = ScheduledTaskService.layer.pipe(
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
    ),
  ),
);

// The real case: a Monday/Thursday 10:00 task saved while the server still ran in a
// UTC-5 zone landed at 23:00 Beijing time after the Mac switched to Asia/Shanghai.
it.effect("moves pending clock-time runs to the machine's new time zone", () =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    // Wednesday 2026-11-25 17:03 in Beijing.
    yield* TestClock.setTime(Date.parse("2026-11-25T09:03:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const created = yield* service.upsert(
        yield* decodeInput({
          title: "Sync upstream",
          prompt: "Check for a new release.",
          enabled: true,
          schedule: { type: "fixed_time", timeOfDay: "10:00", weekdays: [1, 4] },
          projectId: "project-zone",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      expect(created.task.nextRunAt).toBe("2026-11-26T15:00:00.000Z");

      vi.stubEnv("TZ", "Asia/Shanghai");
      yield* TestClock.adjust("6 seconds");
      const [task] = (yield* service.list()).tasks;
      expect(task?.nextRunAt).toBe("2026-11-26T02:00:00.000Z");
      expect((yield* service.list()).timeZone).toBe("Asia/Shanghai");
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const taskInput = (schedule: unknown) =>
  decodeInput({
    title: "Sync upstream",
    prompt: "Check for a new release.",
    enabled: true,
    schedule,
    projectId: "project-zone",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });

// The switch lands at 10:03 in the new zone; its 10:00 run is inside the missed-run grace.
it.effect("runs a wall time the new time zone passed moments before the switch", () =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    // Wednesday 2026-11-25 15:00 in New York.
    yield* TestClock.setTime(Date.parse("2026-11-25T20:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const created = yield* service.upsert(
        yield* taskInput({ type: "fixed_time", timeOfDay: "10:00", weekdays: [4] }),
      );
      expect(created.task.nextRunAt).toBe("2026-11-26T15:00:00.000Z");
      yield* TestClock.adjust("6 seconds");
      // Thursday 2026-11-26 10:03 in Beijing, still 21:03 Wednesday in New York.
      yield* TestClock.setTime(Date.parse("2026-11-26T02:03:00.000Z"));
      expect(launches).toEqual([]);

      vi.stubEnv("TZ", "Asia/Shanghai");
      yield* TestClock.adjust("6 seconds");
      expect(launches).toHaveLength(1);
      const [task] = (yield* service.list()).tasks;
      expect(task?.nextRunAt).toBe("2026-12-03T02:00:00.000Z");
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("refuses a cron rule that no date matches", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-25T09:03:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const error = yield* service
        .upsert(yield* taskInput({ type: "cron", expression: "0 9 31 2 *" }))
        .pipe(Effect.flip);
      expect(error.message).toBe(
        "No date matches this cron rule, such as February 31. Change the day or month.",
      );
      const paused = yield* service.upsert({
        ...(yield* taskInput({ type: "cron", expression: "0 9 31 2 *" })),
        enabled: false,
      });
      const resumed = yield* service
        .setEnabled({ id: paused.task.id, enabled: true })
        .pipe(Effect.flip);
      expect(resumed.message).toBe(error.message);
      expect((yield* service.list()).tasks).toHaveLength(1);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
