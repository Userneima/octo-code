import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import * as entities from "../state/entities";
import { resolveThreadActionProjectRef } from "./newThreadContext";

const environmentId = EnvironmentId.make("local");
const open = { environmentId, projectId: ProjectId.make("open") };
const fallback = { environmentId, projectId: ProjectId.make("fallback") };

it.each([
  { isAgents: undefined, from: "the open thread's project", expected: open },
  { isAgents: true as const, from: "the default one in an agent's chat", expected: fallback },
])("starts a new thread in $from", ({ isAgents, expected }) => {
  using _project = vi
    .spyOn(entities, "readProject")
    .mockReturnValue({ ...open, ...(isAgents ? { isAgents } : {}) } as never);
  for (const context of [
    { activeThread: open, activeDraftThread: null },
    { activeThread: undefined, activeDraftThread: open },
  ]) {
    expect(
      resolveThreadActionProjectRef({
        ...context,
        defaultProjectRef: fallback,
        handleNewThread: vi.fn(),
      }),
    ).toEqual(expected);
  }
});
