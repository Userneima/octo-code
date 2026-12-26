import { useAtomValue } from "@effect/atom-react";
import {
  type AgentChatKind,
  type AgentGroupId,
  type AgentId,
  type AgentPresetId,
  type AgentProfile,
  type AgentsSnapshot,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { agentChats, isUnusedAgentChat } from "@t3tools/client-runtime/state/agents";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isAgentChat } from "@t3tools/shared/agentChats";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { readThreadShells, useQuietThreadShell } from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";

export type AgentProfileDialogTab = "soul" | "memory" | "items" | "settings";

export type ActiveAgentDialog =
  | { readonly kind: "closed" }
  | {
      readonly kind: "create-agent";
      readonly environmentId: EnvironmentId | null;
      readonly presetId: AgentPresetId | null;
    }
  | {
      readonly kind: "profile";
      readonly environmentId: EnvironmentId;
      readonly agentId: AgentId;
      readonly tab: AgentProfileDialogTab;
    }
  | {
      readonly kind: "group";
      readonly environmentId: EnvironmentId;
      readonly groupId: AgentGroupId | null;
    }
  | {
      readonly kind: "needs-you";
      readonly environmentId: EnvironmentId | null;
    };

export const useAgentDialogStore = create<{ readonly dialog: ActiveAgentDialog }>(() => ({
  dialog: { kind: "closed" },
}));

export function closeAgentDialog(): void {
  useAgentDialogStore.setState({ dialog: { kind: "closed" } });
}

export function openCreateAgentDialog(options?: {
  readonly environmentId?: EnvironmentId | null;
  readonly presetId?: AgentPresetId | null;
}): void {
  useAgentDialogStore.setState({
    dialog: {
      kind: "create-agent",
      environmentId: options?.environmentId ?? null,
      presetId: options?.presetId ?? null,
    },
  });
}

export function openAgentProfileDialog(
  environmentId: EnvironmentId,
  agentId: AgentId,
  tab: AgentProfileDialogTab = "soul",
): void {
  useAgentDialogStore.setState({
    dialog: {
      kind: "profile",
      environmentId,
      agentId,
      tab,
    },
  });
}

export function openAgentGroupDialog(
  environmentId: EnvironmentId,
  groupId: AgentGroupId | null,
): void {
  useAgentDialogStore.setState({
    dialog: {
      kind: "group",
      environmentId,
      groupId,
    },
  });
}

export function openAgentNeedsYouDialog(environmentId: EnvironmentId | null = null): void {
  useAgentDialogStore.setState({
    dialog: {
      kind: "needs-you",
      environmentId,
    },
  });
}

export function usePrimaryAgentsEnvironmentId(): EnvironmentId | null {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  if (primaryEnvironmentId !== null && connectedIds.includes(primaryEnvironmentId)) {
    return primaryEnvironmentId;
  }
  return connectedIds[0] ?? primaryEnvironmentId;
}

const EMPTY_AGENTS_SNAPSHOT: AgentsSnapshot = {
  agents: [],
  groups: [],
  agentsRoot: "",
};

export function useAgentsSnapshot(environmentId: EnvironmentId | null): {
  readonly snapshot: AgentsSnapshot;
  readonly loading: boolean;
  readonly error: string | null;
} {
  const connectedIds = useConnectedEnvironmentIds();
  const enabled = environmentId !== null && connectedIds.includes(environmentId);
  const query = useEnvironmentQuery(
    enabled && environmentId !== null
      ? serverEnvironment.agentsLive({ environmentId, input: {} })
      : null,
  );
  return {
    snapshot: query.data ?? EMPTY_AGENTS_SNAPSHOT,
    loading: enabled && query.data === null && query.error === null,
    error: query.error,
  };
}

export function useAgentForThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): AgentProfile | null {
  const { snapshot } = useAgentsSnapshot(environmentId);
  const thread = useQuietThreadShell(
    environmentId === null || threadId === null ? null : scopeThreadRef(environmentId, threadId),
  );
  if (threadId === null) return null;
  return (
    snapshot.agents.find((agent) =>
      thread === null ? agent.threadId === threadId : isAgentChat(agent, thread),
    ) ?? null
  );
}

/** Opens a chat with an agent: a separate one, or a fresh Home Chat in place of the current one. */
export function useStartAgentChat(environmentId: EnvironmentId): {
  readonly permitted: boolean;
  readonly start: (agent: AgentProfile, kind: AgentChatKind) => Promise<void>;
} {
  const navigate = useNavigate();
  const permitted = useAtomValue(serverEnvironment.startAgentChat.permissionAtom(environmentId));
  const startChat = useAtomCommand(serverEnvironment.startAgentChat, { reportFailure: false });
  const start = async (agent: AgentProfile, kind: AgentChatKind) => {
    const open = (threadId: ThreadId) =>
      navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      });
    if (kind === "side") {
      const unused = agentChats(environmentId, agent, readThreadShells()).active.find(
        isUnusedAgentChat,
      );
      if (unused !== undefined) return open(unused.id);
    }
    const result = await startChat({ environmentId, input: { agentId: agent.id, kind } });
    if (result._tag === "Success") return open(result.value.threadId);
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: m(msg("Could not open a new chat")),
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    });
  };
  return { permitted, start };
}

export function usePrimaryAgentThreadKeys(): ReadonlySet<string> {
  const environmentId = usePrimaryAgentsEnvironmentId();
  const { snapshot } = useAgentsSnapshot(environmentId);
  if (environmentId === null || snapshot.agents.length === 0) {
    return new Set();
  }
  return new Set(
    snapshot.agents.map((agent) => scopedThreadKey(scopeThreadRef(environmentId, agent.threadId))),
  );
}
