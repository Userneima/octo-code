import {
  type AgentFilesSnapshot,
  AgentId,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type AgentProfile,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentAttentionKind,
  agentStatusTone,
  clearLegacyAgentRooms,
  LEGACY_AGENT_ROOMS_STORAGE_KEY,
  mergeReloadedAgentFiles,
  mergeSavedAgentFiles,
  parseGroupMentions,
  readLegacyAgentRoomsSummary,
  resolveDefaultAgentModelSelection,
  toggleMemberMention,
} from "./agentLogic";

function makeAgent(id: string, name: string, handle: string): AgentProfile {
  return {
    id: AgentId.make(id),
    name,
    handle,
    slug: handle.toLowerCase(),
    bio: "",
    presetId: null,
    icon: "bot",
    projectId: ProjectId.make("proj:agents"),
    threadId: ThreadId.make(`thread:${id}`),
    folderPath: `/tmp/agents/${handle.toLowerCase()}`,
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    runtimeMode: "full-access",
    onboardingPending: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("agentLogic", () => {
  const reviewer = makeAgent("a1", "Code Reviewer", "Reviewer");
  const maintainer = makeAgent("a2", "Repo Maintainer", "Maintainer");
  const members = [reviewer, maintainer];

  it("parses leading and inline @mentions and detects unknown handles", () => {
    const leading = parseGroupMentions("@Reviewer check the PR", members);
    expect(leading.mentionedMembers.map((m) => m.id)).toEqual([reviewer.id]);
    expect(leading.unknownMentions).toEqual([]);
    expect(leading.strippedBody).toBe("check the PR");

    const inline = parseGroupMentions("Ask @maintainer and @reviewer to sync", members);
    expect(inline.mentionedMembers.map((m) => m.id)).toEqual([reviewer.id, maintainer.id]);
    expect(inline.unknownMentions).toEqual([]);

    const unknown = parseGroupMentions("@ghost hello", members);
    expect(unknown.mentionedMembers).toEqual([]);
    expect(unknown.unknownMentions).toEqual(["ghost"]);

    const chineseBoundary = parseGroupMentions("请看、@reviewer 这条", members);
    expect(chineseBoundary.mentionedMembers.map((m) => m.id)).toEqual([reviewer.id]);
    expect(chineseBoundary.unknownMentions).toEqual([]);

    const emailLike = parseGroupMentions("Send to test@reviewer.com directly", members);
    expect(emailLike.mentionedMembers).toEqual([]);
    expect(emailLike.unknownMentions).toEqual([]);
  });

  it("toggles @handle mentions cleanly", () => {
    expect(toggleMemberMention("hello", "Reviewer")).toBe("@Reviewer hello");
    expect(toggleMemberMention("@Reviewer hello", "Reviewer")).toBe("hello");
    expect(toggleMemberMention("", "Reviewer")).toBe("@Reviewer ");
  });

  it("derives agent attention and status tones from thread shells", () => {
    const base = {
      deletedAt: null,
      archivedAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      pendingSubagentRequest: null,
      runtime: { status: "idle" as const },
    } as never;

    expect(agentAttentionKind(base)).toBeNull();
    expect(agentStatusTone(base)).toBe("idle");
    expect(agentAttentionKind({ ...(base as object), hasPendingApprovals: true } as never)).toBe(
      "approval",
    );
    expect(agentAttentionKind({ ...(base as object), hasPendingUserInput: true } as never)).toBe(
      "question",
    );
    expect(agentStatusTone({ ...(base as object), runtime: { status: "running" } } as never)).toBe(
      "working",
    );
    expect(
      agentAttentionKind({ ...(base as object), runtime: { status: "failed" } } as never),
    ).toBe("error");
    expect(agentStatusTone(undefined)).toBe("missing");
  });

  it("resolves default model selection from settings or ready providers", () => {
    const providers = [
      {
        instanceId: ProviderInstanceId.make("codex"),
        enabled: true,
        status: "ready",
        models: [
          { slug: "gpt-5.4", name: "GPT-5.4", isDefault: true },
          { slug: "gpt-5.3", name: "GPT-5.3", isDefault: false },
        ],
      },
    ] as unknown as ReadonlyArray<ServerProvider>;

    const resolved = resolveDefaultAgentModelSelection(providers, DEFAULT_SERVER_SETTINGS);
    expect(resolved).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    });
  });

  it("reads and clears legacy t3code:agent-rooms:v1 storage entries", () => {
    const store = new Map<string, string>();
    const fakeWindow = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    };
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
    try {
      expect(readLegacyAgentRoomsSummary()).toBeNull();
      store.set(
        LEGACY_AGENT_ROOMS_STORAGE_KEY,
        JSON.stringify({
          agents: [{ name: "OldBot" }],
          rooms: [{ name: "OldRoom" }],
          posts: [],
        }),
      );
      expect(readLegacyAgentRoomsSummary()).toEqual({
        agentNames: ["OldBot"],
        roomNames: ["OldRoom"],
      });
      clearLegacyAgentRooms();
      expect(readLegacyAgentRoomsSummary()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
    }
  });

  it("keeps @mention parse and toggle parity under punctuation", () => {
    const jia = makeAgent("a3", "甲", "甲");
    const parsed = parseGroupMentions("@甲？请看", [jia]);
    expect(parsed.mentionedMembers.map((member) => member.id)).toEqual([jia.id]);
    expect(parsed.strippedBody).toBe("？请看");

    const untoggled = toggleMemberMention("@甲？请看", "甲");
    expect(untoggled).toBe("？请看");
    expect(parseGroupMentions(untoggled, [jia]).mentionedMembers).toEqual([]);
  });

  it("preserves dirty sibling document baseline across save and single-tab reload", () => {
    const agentId = AgentId.make("a1");
    const initial: AgentFilesSnapshot = {
      agentId,
      folderPath: "/tmp/agents/reviewer",
      soul: { content: "S0", exists: true, updatedAt: "2026-01-01T00:00:00.000Z" },
      memory: { content: "M0", exists: true, updatedAt: "2026-01-01T00:00:00.000Z" },
    };
    // Simulate Tab B updating MEMORY.md to M_B while Tab A has unsaved edits to both docs.
    const serverAfterSaveSoul: AgentFilesSnapshot = {
      agentId,
      folderPath: "/tmp/agents/reviewer",
      soul: { content: "S1", exists: true, updatedAt: "2026-01-01T00:01:00.000Z" },
      memory: { content: "M_B", exists: true, updatedAt: "2026-01-01T00:01:00.000Z" },
    };
    const afterSave = mergeSavedAgentFiles(initial, serverAfterSaveSoul, "SOUL.md", {
      soul: "S1",
      memory: "M_A",
    });
    expect(afterSave.files.soul.content).toBe("S1");
    expect(afterSave.soulDraft).toBe("S1");
    expect(afterSave.files.memory.content).toBe("M0");
    expect(afterSave.memoryDraft).toBe("M_A");

    // Reloading MEMORY.md applies M_B to memory while keeping an unsaved SOUL.md draft intact.
    const afterReloadMemory = mergeReloadedAgentFiles(
      afterSave.files,
      serverAfterSaveSoul,
      "MEMORY.md",
      {
        soul: "S2_unsaved",
        memory: "M_A",
      },
    );
    expect(afterReloadMemory.files.memory.content).toBe("M_B");
    expect(afterReloadMemory.memoryDraft).toBe("M_B");
    expect(afterReloadMemory.files.soul.content).toBe("S1");
    expect(afterReloadMemory.soulDraft).toBe("S2_unsaved");
  });
});
