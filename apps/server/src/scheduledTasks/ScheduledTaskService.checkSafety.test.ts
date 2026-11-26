import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ScheduledTaskUpsertInput, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
const BOUND_THREAD = ThreadId.make("thread-bound");
const CHILD_THREAD = ThreadId.make("thread-bound-child");

/** `checkStarted` resolves when a check looks up its project folder, just before it spawns. */
const withService = <A, E>(
  body: (input: {
    readonly service: ScheduledTaskService.ScheduledTaskService["Service"];
    readonly launches: Array<string>;
    readonly workspaceRoot: string;
    readonly checkStarted: Deferred.Deferred<void>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-check-safety-" });
    const launches: Array<string> = [];
    const checkStarted = yield* Deferred.make<void>();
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
            getThreadShell: (threadId) =>
              Effect.succeed(
                threadId === BOUND_THREAD || threadId === CHILD_THREAD
                  ? ({
                      id: threadId,
                      projectId: ProjectId.make("project-check"),
                      deletedAt: null,
                      archivedAt: null,
                    } as never)
                  : null,
              ),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ProjectService.ProjectService)({
            getById: () =>
              Deferred.succeed(checkStarted, undefined).pipe(
                Effect.as({ _tag: "Some", value: { workspaceRoot } } as never),
              ),
          }),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      return yield* body({
        service: yield* ScheduledTaskService.ScheduledTaskService,
        launches,
        workspaceRoot,
        checkStarted,
      });
    }).pipe(Effect.provide(layer));
  }).pipe(
    Effect.scoped,
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(Layer.merge(SqlitePersistence.layerMemory, NodeServices.layer)),
  );

// The check waits for a `go` file, so the test decides when it finishes.
const WAITING_CHECK =
  "i=0; while [ ! -f go ] && [ $i -lt 400 ]; do sleep 0.05; i=$((i+1)); done; ls";

it.live("does not send the prompt when the task is paused while its check runs", () =>
  withService(({ service, launches, workspaceRoot, checkStarted }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const created = yield* service.upsert(
        yield* decodeInput({ ...baseInput, checkCommand: WAITING_CHECK }),
      );
      const run = yield* Effect.forkChild(service.runNow({ id: created.task.id }));
      yield* Deferred.await(checkStarted);
      yield* service.setEnabled({ id: created.task.id, enabled: false });
      yield* fs.writeFileString(`${workspaceRoot}/go`, "");

      const error = yield* Fiber.join(run).pipe(Effect.flip);
      expect(error.message).toBe(
        "The task changed while its check command ran, so it did not run.",
      );
      expect(launches).toEqual([]);
      const [task] = (yield* service.list()).tasks;
      expect(task?.enabled).toBe(false);
      expect(task?.lastRunStatus).toBe("never");
      expect(task?.recentChecks?.[0]?.outcome).toBe("run");
    }),
  ),
);

it.live("does not send the prompt when the task is deleted while its check runs", () =>
  withService(({ service, launches, workspaceRoot, checkStarted }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const created = yield* service.upsert(
        yield* decodeInput({ ...baseInput, checkCommand: WAITING_CHECK }),
      );
      const run = yield* Effect.forkChild(service.runNow({ id: created.task.id }));
      yield* Deferred.await(checkStarted);
      yield* service.delete({ id: created.task.id });
      yield* fs.writeFileString(`${workspaceRoot}/go`, "");

      yield* Fiber.join(run).pipe(Effect.flip);
      expect(launches).toEqual([]);
    }),
  ),
);

it.live("pauses moved tasks that run a check command and reports them", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const withCheck = yield* service.upsert(
        yield* decodeInput({ ...baseInput, threadId: BOUND_THREAD, checkCommand: "ls" }),
      );
      const plain = yield* service.upsert(
        yield* decodeInput({ ...baseInput, title: "Plain", threadId: BOUND_THREAD }),
      );

      const result = yield* service.moveThreadTasks({
        threadIds: [BOUND_THREAD],
        projectId: ProjectId.make("project-other"),
        pauseTasksWithChecks: true,
      });

      expect(result.pausedTasks).toEqual([{ id: withCheck.task.id, title: "Inbox notes" }]);
      const tasks = (yield* service.list()).tasks;
      const moved = (id: string) => tasks.find((task) => task.id === id);
      expect(moved(withCheck.task.id)).toMatchObject({
        projectId: "project-other",
        enabled: false,
        nextRunAt: null,
      });
      expect(moved(plain.task.id)).toMatchObject({ projectId: "project-other", enabled: true });
    }),
  ),
);

it.live("still reports tasks paused by an earlier move that failed before the thread moved", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const withCheck = yield* service.upsert(
        yield* decodeInput({ ...baseInput, threadId: BOUND_THREAD, checkCommand: "ls" }),
      );
      const move = {
        threadIds: [BOUND_THREAD],
        projectId: ProjectId.make("project-other"),
        pauseTasksWithChecks: true,
      };

      const first = yield* service.moveThreadTasks(move);
      // The thread itself failed to move, so the caller retries with the same thread.
      const retry = yield* service.moveThreadTasks(move);

      expect(first.pausedTasks).toEqual([{ id: withCheck.task.id, title: "Inbox notes" }]);
      expect(retry.pausedTasks).toEqual([{ id: withCheck.task.id, title: "Inbox notes" }]);
    }),
  ),
);

it.live("a retry still reports tasks a subagent's earlier, completed move paused", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const childTask = yield* service.upsert(
        yield* decodeInput({ ...baseInput, threadId: CHILD_THREAD, checkCommand: "ls" }),
      );
      const target = ProjectId.make("project-other");

      yield* service.moveThreadTasks({
        threadIds: [CHILD_THREAD, BOUND_THREAD],
        projectId: target,
        pauseTasksWithChecks: true,
      });
      // The subagent moved; its parent did not, so the retry moves only the parent.
      const retry = yield* service.moveThreadTasks({
        threadIds: [BOUND_THREAD],
        projectId: target,
        pauseTasksWithChecks: true,
        familyThreadIds: [BOUND_THREAD, CHILD_THREAD],
      });

      expect(retry.pausedTasks).toEqual([{ id: childTask.task.id, title: "Inbox notes" }]);
    }),
  ),
);

it.live("a retry into another project still reports tasks the failed move paused", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const withCheck = yield* service.upsert(
        yield* decodeInput({ ...baseInput, threadId: BOUND_THREAD, checkCommand: "ls" }),
      );
      const move = { threadIds: [BOUND_THREAD], pauseTasksWithChecks: true };

      yield* service.moveThreadTasks({ ...move, projectId: ProjectId.make("project-b") });
      const retry = yield* service.moveThreadTasks({
        ...move,
        projectId: ProjectId.make("project-c"),
      });

      expect(retry.pausedTasks).toEqual([{ id: withCheck.task.id, title: "Inbox notes" }]);
      const tasks = (yield* service.list()).tasks;
      expect(tasks.find((task) => task.id === withCheck.task.id)).toMatchObject({
        projectId: "project-c",
        enabled: false,
      });
    }),
  ),
);

it.live("does not report tasks paused by hand or re-enabled after a move", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const byHand = yield* service.upsert(
        yield* decodeInput({
          ...baseInput,
          title: "Paused by hand",
          enabled: false,
          threadId: BOUND_THREAD,
          checkCommand: "ls",
        }),
      );
      const reenabled = yield* service.upsert(
        yield* decodeInput({ ...baseInput, threadId: BOUND_THREAD, checkCommand: "ls" }),
      );
      const move = { threadIds: [BOUND_THREAD], pauseTasksWithChecks: true };
      yield* service.moveThreadTasks({ ...move, projectId: ProjectId.make("project-b") });
      yield* service.setEnabled({ id: reenabled.task.id, enabled: true });
      yield* service.setEnabled({ id: reenabled.task.id, enabled: false });

      const retry = yield* service.moveThreadTasks({
        ...move,
        projectId: ProjectId.make("project-c"),
      });

      expect(byHand.task.enabled).toBe(false);
      expect(retry.pausedTasks).toEqual([]);
    }),
  ),
);
