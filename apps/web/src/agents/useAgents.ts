import {
  type AgentGroupId,
  type AgentId,
  type AgentPresetId,
  type AgentProfile,
  type AgentsSnapshot,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { create } from "zustand";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";

export type AgentProfileDialogTab = "soul" | "memory" | "settings";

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
  if (threadId === null) return null;
  return snapshot.agents.find((agent) => agent.threadId === threadId) ?? null;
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
