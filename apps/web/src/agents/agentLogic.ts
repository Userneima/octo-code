import { agentAttentionKind } from "@t3tools/client-runtime/state/agents";
export {
  agentAttentionKind,
  type AgentAttentionKind,
  type GroupMentionParseResult,
  parseGroupMentions,
  toggleMemberMention,
  resolveDefaultAgentModelSelection,
} from "@t3tools/client-runtime/state/agents";
import {
  type AgentDocumentName,
  type AgentFilesSnapshot,
  type AgentIconId,
  type AgentPresetId,
} from "@t3tools/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  resolveProjectFolderDot,
  type ProjectFolderDot,
} from "@t3tools/client-runtime/state/thread-list";
import { msg } from "gt-react";
import type { MessageResolver } from "../i18n/messages";

export const LEGACY_AGENT_ROOMS_STORAGE_KEY = "t3code:agent-rooms:v1";
const LEGACY_AGENT_NOTICE_DISMISSED_KEY = "t3code:agents:legacy-v1-dismissed";

export interface AgentPresetCardDefinition {
  readonly id: AgentPresetId;
  readonly icon: AgentIconId;
  readonly name: string;
  readonly description: string;
  readonly starters: ReadonlyArray<string>;
}

export const AGENT_PRESET_CARDS: ReadonlyArray<AgentPresetCardDefinition> = [
  {
    id: "research-analyst",
    icon: "compass",
    name: msg("Research Analyst"),
    description: msg("Product discovery, competitive research, and crisp decision memos."),
    starters: [
      msg("Compare two approaches to a decision I am weighing and lay out the trade-offs."),
      msg("Help me structure a concise research brief on a new topic."),
      msg("Review our notes and capture my preferred memo format in MEMORY.md."),
    ],
  },
  {
    id: "code-reviewer",
    icon: "code-2",
    name: msg("Code Reviewer"),
    description: msg("Architecture feedback, regression hunting, and pragmatic code review."),
    starters: [
      msg("Review my latest plan or diff for correctness risks and edge cases."),
      msg("Let's record our team's key engineering standards in MEMORY.md."),
      msg("Audit a tricky module and suggest the smallest clean refactor."),
    ],
  },
  {
    id: "repo-maintainer",
    icon: "wrench",
    name: msg("Repo Maintainer"),
    description: msg("Personal fork workflows, release checklists, and ongoing fixes."),
    starters: [
      msg("Save my primary repositories, build commands, and release rules into MEMORY.md."),
      msg("Draft a concise pre-release verification checklist for my fork."),
      msg("Help triage a recurring maintenance issue and document the playbook."),
    ],
  },
  {
    id: "study-notes",
    icon: "book-open",
    name: msg("Study & Notes"),
    description: msg("Distills papers, articles, and concepts into lasting personal notes."),
    starters: [
      msg("Explain a complex concept clearly and save a summary note in your folder."),
      msg("Help me build a reading plan and track my background in MEMORY.md."),
      msg("Turn raw notes into a crisp mental model with concrete examples."),
    ],
  },
  {
    id: "daily-chief",
    icon: "calendar-check",
    name: msg("Daily Chief of Staff"),
    description: msg("Daily planning, blocker triage, and recurring check-ins via schedules."),
    starters: [
      msg("Help me prioritize today's top 3 actions and clear open loops."),
      msg("Set up a weekday morning check-in schedule using scheduled tasks."),
      msg("Record my weekly rhythm and working preferences in MEMORY.md."),
    ],
  },
];

const SCRATCH_AGENT_STARTERS: ReadonlyArray<string> = [
  msg("Let's figure out your role together: ask me what I want to work on first."),
  msg("Help me with a quick first task, then write your own SOUL.md."),
  msg("Here are my working preferences. Please save them to MEMORY.md."),
];

export const AGENT_ICON_OPTIONS: ReadonlyArray<{
  readonly id: AgentIconId;
  readonly label: string;
}> = [
  { id: "bot", label: msg("Bot") },
  { id: "compass", label: msg("Compass") },
  { id: "code-2", label: msg("Code") },
  { id: "wrench", label: msg("Wrench") },
  { id: "book-open", label: msg("Book") },
  { id: "calendar-check", label: msg("Calendar") },
  { id: "brain", label: msg("Brain") },
  { id: "terminal", label: msg("Terminal") },
];

export function resolvePresetStarters(
  presetId: AgentPresetId | null,
  onboardingPending: boolean,
  resolve: MessageResolver,
): ReadonlyArray<string> {
  if (onboardingPending || presetId === null) {
    return SCRATCH_AGENT_STARTERS.map((entry) => resolve(entry));
  }
  const preset = AGENT_PRESET_CARDS.find((card) => card.id === presetId);
  if (!preset) return SCRATCH_AGENT_STARTERS.map((entry) => resolve(entry));
  return preset.starters.map((entry) => resolve(entry));
}

export type AgentStatusTone = "needs-you" | "working" | "idle" | "missing";

export function agentStatusTone(
  thread: EnvironmentThreadShell | null | undefined,
): AgentStatusTone {
  if (!thread || thread.deletedAt || thread.archivedAt) return "missing";
  if (agentAttentionKind(thread) !== null) return "needs-you";
  if (threadRuntimeIsActive(thread.runtime)) return "working";
  return "idle";
}

/** Folder dots do not count a plan waiting for approval; an agent's row has to. */
export function agentThreadsDot(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ProjectFolderDot | null {
  return threads.some((thread) => agentAttentionKind(thread) === "plan")
    ? "attention"
    : resolveProjectFolderDot(threads);
}

function mergeDocSnapshots(
  current: AgentFilesSnapshot | null,
  fresh: AgentFilesSnapshot,
  replacedDoc: AgentDocumentName,
  drafts: { readonly soul: string; readonly memory: string },
): {
  readonly files: AgentFilesSnapshot;
  readonly soulDraft: string;
  readonly memoryDraft: string;
} {
  const soulDirty = current !== null && drafts.soul !== current.soul.content;
  const memoryDirty = current !== null && drafts.memory !== current.memory.content;
  const keepSoul = replacedDoc !== "SOUL.md" && soulDirty;
  const keepMemory = replacedDoc !== "MEMORY.md" && memoryDirty;

  return {
    files: {
      ...fresh,
      soul: keepSoul ? current.soul : fresh.soul,
      memory: keepMemory ? current.memory : fresh.memory,
    },
    soulDraft: keepSoul ? drafts.soul : fresh.soul.content,
    memoryDraft: keepMemory ? drafts.memory : fresh.memory.content,
  };
}

export function mergeSavedAgentFiles(
  current: AgentFilesSnapshot | null,
  updated: AgentFilesSnapshot,
  savedDoc: AgentDocumentName,
  drafts: { readonly soul: string; readonly memory: string },
): {
  readonly files: AgentFilesSnapshot;
  readonly soulDraft: string;
  readonly memoryDraft: string;
} {
  return mergeDocSnapshots(current, updated, savedDoc, drafts);
}

export function mergeReloadedAgentFiles(
  current: AgentFilesSnapshot | null,
  fresh: AgentFilesSnapshot,
  targetDoc: AgentDocumentName,
  drafts: { readonly soul: string; readonly memory: string },
): {
  readonly files: AgentFilesSnapshot;
  readonly soulDraft: string;
  readonly memoryDraft: string;
} {
  return mergeDocSnapshots(current, fresh, targetDoc, drafts);
}

export interface LegacyAgentRoomsSummary {
  readonly agentNames: ReadonlyArray<string>;
  readonly roomNames: ReadonlyArray<string>;
}

export function readLegacyAgentRoomsSummary(): LegacyAgentRoomsSummary | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LEGACY_AGENT_ROOMS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const agents =
      "agents" in parsed && Array.isArray(parsed.agents)
        ? parsed.agents
            .map((entry) =>
              typeof entry === "object" &&
              entry !== null &&
              "name" in entry &&
              typeof entry.name === "string"
                ? entry.name.trim()
                : "",
            )
            .filter((name) => name.length > 0)
        : [];
    const rooms =
      "rooms" in parsed && Array.isArray(parsed.rooms)
        ? parsed.rooms
            .map((entry) =>
              typeof entry === "object" &&
              entry !== null &&
              "name" in entry &&
              typeof entry.name === "string"
                ? entry.name.trim()
                : "",
            )
            .filter((name) => name.length > 0)
        : [];
    if (agents.length === 0 && rooms.length === 0) return null;
    return { agentNames: agents, roomNames: rooms };
  } catch {
    return null;
  }
}

export function clearLegacyAgentRooms(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LEGACY_AGENT_ROOMS_STORAGE_KEY);
    window.localStorage.setItem(LEGACY_AGENT_NOTICE_DISMISSED_KEY, "1");
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function isLegacyNoticeDismissed(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(LEGACY_AGENT_NOTICE_DISMISSED_KEY) === "1";
  } catch {
    return true;
  }
}

export function dismissLegacyNotice(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LEGACY_AGENT_NOTICE_DISMISSED_KEY, "1");
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}
