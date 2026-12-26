import {
  type AgentItem,
  type AgentProfile,
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

/**
 * An agent's chats are its Home Chat plus every listed thread that works in its folder. Deriving
 * this from the thread keeps forks and chats opened by an older client with their agent.
 */
export const isAgentChat = (
  agent: Pick<AgentProfile, "projectId" | "threadId" | "folderPath">,
  thread: Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "worktreePath" | "lineage">,
): boolean =>
  thread.id === agent.threadId ||
  (thread.projectId === agent.projectId &&
    thread.worktreePath === agent.folderPath &&
    isListedThreadLineage(thread.lineage));

export const isOpenAgentItem = (item: Pick<AgentItem, "status">): boolean =>
  item.status !== "done" && item.status !== "canceled";

const ITEM_STATUS_ORDER: Record<AgentItem["status"], number> = {
  needs_you: 0,
  working: 1,
  waiting: 2,
  planned: 3,
  done: 4,
  canceled: 5,
};

/** What the owner must answer first, then what is moving; newest change first within a status. */
export const compareAgentItems = (a: AgentItem, b: AgentItem): number =>
  Number(isOpenAgentItem(b)) - Number(isOpenAgentItem(a)) ||
  (isOpenAgentItem(a) ? ITEM_STATUS_ORDER[a.status] - ITEM_STATUS_ORDER[b.status] : 0) ||
  b.updatedAt.localeCompare(a.updatedAt);
