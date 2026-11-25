import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  type ScheduledTask,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { withCheckDetailsFor } from "./CheckCommand.ts";

const task = {
  id: "task-1",
  title: "Inbox notes",
  checkCommand: "cat ~/.config/token",
  recentChecks: [
    { checkedAt: "2026-11-25T01:00:00.000Z", outcome: "run", exitCode: 0, output: "secret-value" },
  ],
} as unknown as ScheduledTask;

describe("withCheckDetailsFor", () => {
  it("hides the command and its output from clients that cannot run a terminal", () => {
    for (const scopes of [
      [AuthOrchestrationReadScope],
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    ]) {
      const visible = withCheckDetailsFor(task, scopes);
      expect(visible).not.toHaveProperty("checkCommand");
      expect(JSON.stringify(visible)).not.toContain("secret-value");
      expect(visible.recentChecks).toEqual([
        { checkedAt: "2026-11-25T01:00:00.000Z", outcome: "run", exitCode: 0, output: "" },
      ]);
    }
  });

  it("shows both to a client that may run a terminal", () => {
    expect(
      withCheckDetailsFor(task, [AuthOrchestrationReadScope, AuthTerminalOperateScope]),
    ).toEqual(task);
  });
});
