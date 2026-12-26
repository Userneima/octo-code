import type {
  AgentItem,
  AgentItemStatus,
  AgentProfile,
  AgentsSnapshot,
  EnvironmentId,
  ModelSelection,
  ServerProvider,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { isAgentChat } from "@t3tools/shared/agentChats";
import { msg } from "gt-i18n";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadActivityTimestamp } from "./threadSort.ts";

export type AgentAttentionKind = "approval" | "question" | "plan" | "error";

export function agentAttentionKind(
  thread: EnvironmentThreadShell | null | undefined,
): AgentAttentionKind | null {
  if (!thread || thread.deletedAt || thread.archivedAt) return null;
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") return "approval";
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input")
    return "question";
  if (thread.hasActionableProposedPlan) return "plan";
  if (thread.runtime?.status === "failed") return "error";
  return null;
}

export const AGENT_ITEM_STATUS_LABELS = {
  needs_you: msg("Needs you"),
  working: msg("In progress"),
  waiting: msg("Waiting"),
  planned: msg("Planned"),
  done: msg("Done"),
  canceled: msg("Canceled"),
} as const satisfies Record<AgentItemStatus, string>;

/** Servers that report tidy-ups are the ones that can open more chats for an agent. */
export const agentsSupportChats = (snapshot: Pick<AgentsSnapshot, "tidyUps">): boolean =>
  snapshot.tidyUps !== undefined;

/** Whether the agent marked an item as the user's to decide; its row says so. */
export const agentHasItemForUser = (
  snapshot: Pick<AgentsSnapshot, "items">,
  agentId: AgentProfile["id"],
): boolean =>
  (snapshot.items ?? []).some((item) => item.agentId === agentId && item.status === "needs_you");

export interface AgentChats {
  readonly home: EnvironmentThreadShell | undefined;
  /** Chats beside the Home Chat, latest activity first. */
  readonly active: ReadonlyArray<EnvironmentThreadShell>;
  readonly settled: ReadonlyArray<EnvironmentThreadShell>;
}

export function agentChats(
  environmentId: EnvironmentId,
  agent: Pick<AgentProfile, "projectId" | "threadId" | "folderPath">,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): AgentChats {
  const chats = threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      !thread.deletedAt &&
      !thread.archivedAt &&
      isAgentChat(agent, thread),
  );
  const activityAt = (thread: EnvironmentThreadShell) =>
    resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
  const side = chats
    .filter((thread) => thread.id !== agent.threadId)
    .sort((a, b) => activityAt(b).localeCompare(activityAt(a)));
  return {
    home: chats.find((thread) => thread.id === agent.threadId),
    active: side.filter((thread) => thread.settledOverride !== "settled"),
    settled: side.filter((thread) => thread.settledOverride === "settled"),
  };
}

/** A chat nobody has written in yet; "New chat" returns to it instead of adding another. */
export const isUnusedAgentChat = (thread: EnvironmentThreadShell): boolean =>
  thread.latestRun === null && thread.latestUserMessageAt === null;

export type AgentNeed =
  | {
      readonly type: "chat";
      readonly agent: AgentProfile;
      readonly thread: EnvironmentThreadShell;
      readonly kind: AgentAttentionKind;
    }
  | {
      readonly type: "item";
      readonly agent: AgentProfile;
      readonly item: AgentItem;
      readonly threadId: ThreadId;
    };

/** Everything the agents wait on the user for: their chats, then the items marked for the user. */
export function agentNeeds(
  environmentId: EnvironmentId,
  snapshot: Pick<AgentsSnapshot, "agents" | "items">,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<AgentNeed> {
  return snapshot.agents.flatMap((agent): ReadonlyArray<AgentNeed> => {
    const { home, active, settled } = agentChats(environmentId, agent, threads);
    const chats = [...(home ? [home] : []), ...active, ...settled];
    return [
      ...chats.flatMap((thread): ReadonlyArray<AgentNeed> => {
        const kind = agentAttentionKind(thread);
        return kind === null ? [] : [{ type: "chat", agent, thread, kind }];
      }),
      ...(snapshot.items ?? [])
        .filter((item) => item.agentId === agent.id && item.status === "needs_you")
        .map((item): AgentNeed => ({
          type: "item",
          agent,
          item,
          // The chat it came from may be archived by now.
          threadId: chats.find((thread) => thread.id === item.threadId)?.id ?? agent.threadId,
        })),
    ];
  });
}

export interface GroupMentionParseResult {
  readonly mentionedMembers: ReadonlyArray<AgentProfile>;
  readonly unknownMentions: ReadonlyArray<string>;
  readonly strippedBody: string;
}

/**
 * Extracts `@handle` mentions from a group message.
 * Leading `@handle` prefixes are stripped when computing `strippedBody`, while
 * inline `@handle` mentions also route the message to the mentioned members.
 */
export function parseGroupMentions(
  text: string,
  members: ReadonlyArray<AgentProfile>,
): GroupMentionParseResult {
  const byHandleLower = new Map<string, AgentProfile>();
  const byNameLower = new Map<string, AgentProfile>();
  for (const member of members) {
    byHandleLower.set(member.handle.toLowerCase(), member);
    byNameLower.set(member.name.trim().toLowerCase(), member);
  }

  const matched = new Map<string, AgentProfile>();
  const unknown: Array<string> = [];

  // Match `@handle` tokens not preceded by an identifier or email character.
  const mentionPattern = /(^|[^\p{L}\p{N}._%+-])@([\p{L}\p{N}_-]+)/gu;
  let match = mentionPattern.exec(text);
  while (match !== null) {
    const token = match[2];
    if (token) {
      const lower = token.toLowerCase();
      const agent = byHandleLower.get(lower) ?? byNameLower.get(lower);
      if (agent) {
        matched.set(agent.id, agent);
      } else if (!unknown.includes(token)) {
        unknown.push(token);
      }
    }
    match = mentionPattern.exec(text);
  }

  // Strip leading `@known` tokens for emptiness checks.
  let strippedBody = text.trimStart();
  while (strippedBody.startsWith("@")) {
    const leading = /^@([\p{L}\p{N}_-]+)(?=$|[^\p{L}\p{N}_-])/u.exec(strippedBody);
    if (!leading?.[1]) break;
    const lower = leading[1].toLowerCase();
    if (!byHandleLower.has(lower) && !byNameLower.has(lower)) break;
    strippedBody = strippedBody.slice(leading[0].length).replace(/^[\s，,、。；;：:]+/u, "");
  }

  return {
    mentionedMembers: members.filter((member) => matched.has(member.id)),
    unknownMentions: unknown,
    strippedBody: strippedBody.trim(),
  };
}

export function toggleMemberMention(text: string, handle: string): string {
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const leadingPattern = new RegExp(
    `(^|[^\\p{L}\\p{N}._%+-])@${escaped}(?=$|[^\\p{L}\\p{N}_-])`,
    "iu",
  );
  if (leadingPattern.test(text)) {
    return text
      .replace(
        new RegExp(`(^|[^\\p{L}\\p{N}._%+-])@${escaped}(?=$|[^\\p{L}\\p{N}_-])[ \\t]*`, "giu"),
        "$1",
      )
      .replace(/^\s+/, "");
  }
  const trimmed = text.trimStart();
  return trimmed.length === 0 ? `@${handle} ` : `@${handle} ${trimmed}`;
}

export function resolveDefaultAgentModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings,
): ModelSelection | null {
  const readyProviders = providers.filter(
    (provider) => provider.enabled && provider.models.length > 0,
  );
  const candidates = readyProviders.length > 0 ? readyProviders : providers;

  if (settings.defaultModelSelection) {
    const matching = candidates.find(
      (provider) => provider.instanceId === settings.defaultModelSelection?.instanceId,
    );
    if (matching) {
      return settings.defaultModelSelection;
    }
  }

  const preferred =
    candidates.find((provider) => provider.status === "ready" && provider.models.length > 0) ??
    candidates.find((provider) => provider.models.length > 0);
  if (!preferred) return null;

  const model =
    preferred.models.find((entry) => entry.isDefault)?.slug ?? preferred.models[0]?.slug;
  if (!model) return null;
  return {
    instanceId: preferred.instanceId,
    model,
  };
}
