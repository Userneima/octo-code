import type {
  AgentProfile,
  ModelSelection,
  ServerProvider,
  ServerSettings,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "./models.ts";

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
