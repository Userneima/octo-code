import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts";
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

const serviceLayer = ScheduledTaskService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeCrypto.layer,
      Scheduler.layer,
      ManagedPolicy.layerTest(),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        isNonGitProject: () => Effect.succeed(false),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(false),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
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
