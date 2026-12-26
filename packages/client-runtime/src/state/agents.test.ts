import {
  AgentId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type AgentItem,
  type AgentProfile,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { agentChats, agentNeeds } from "./agents.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("agents");
const agent: AgentProfile = {
  id: AgentId.make("chief"),
  name: "Chief",
  handle: "Chief",
  slug: "chief",
  bio: "",
  presetId: null,
  icon: "bot",
  projectId,
  threadId: ThreadId.make("home"),
  folderPath: "/agents/chief",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  onboardingPending: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const chat = (id: string, overrides: Partial<EnvironmentThreadShell> = {}) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    projectId,
    title: id,
    worktreePath: agent.folderPath,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    latestRun: null,
    latestUserMessageAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    ...overrides,
  }) as EnvironmentThreadShell;

describe("agent chats", () => {
  it("lists the chats in the agent's folder and what they and its items wait on", () => {
    const threads = [
      chat("old", { latestUserMessageAt: "2026-01-02T00:00:00.000Z" }),
      chat("recent", {
        latestUserMessageAt: "2026-01-03T00:00:00.000Z",
        hasPendingUserInput: true,
      }),
      chat("home"),
      chat("quiet", { settledOverride: "settled" }),
      chat("archived", { archivedAt: "2026-01-03T00:00:00.000Z" }),
      chat("another-agent", { worktreePath: "/agents/other" }),
      chat("another-machine", { environmentId: EnvironmentId.make("remote") }),
    ];
    const chats = agentChats(environmentId, agent, threads);
    expect(chats.home?.id).toBe("home");
    expect(chats.active.map((thread) => thread.id)).toEqual(["recent", "old"]);
    expect(chats.settled.map((thread) => thread.id)).toEqual(["quiet"]);

    const item = (number: number, status: AgentItem["status"], threadId: string): AgentItem => ({
      agentId: agent.id,
      number,
      title: `Item ${number}`,
      description: "",
      doneMeans: "",
      status,
      note: "A or B?",
      threadId: ThreadId.make(threadId),
      createdAt: agent.createdAt,
      updatedAt: agent.updatedAt,
    });
    const needs = agentNeeds(
      environmentId,
      {
        agents: [agent],
        items: [
          item(1, "needs_you", "old"),
          item(2, "needs_you", "archived"),
          item(3, "working", "old"),
        ],
      },
      threads,
    );
    expect(
      needs.map((need) =>
        need.type === "chat" ? need.thread.id : [need.item.number, need.threadId],
      ),
    ).toEqual(["recent", [1, "old"], [2, "home"]]);
  });
});
