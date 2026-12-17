import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

/** Pin or unpin a project group from a picker, writing every member machine as Settings does. */
export function useProjectPinToggle(projects: readonly EnvironmentProject[]) {
  const gt = useGT();
  const m = useMessages();
  const serverConfigs = useServerConfigs();
  const operable = useEnvironmentsWithScope(projects, AuthOrchestrationOperateScope);
  const updateProject = useAtomCommand(projectEnvironment.update, {
    label: "project update",
    reportFailure: false,
  });
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  // Older servers drop pin, and every member must be reachable for the group to stay in step.
  const canToggle = (members: readonly EnvironmentProject[]) =>
    members.every(
      (member) =>
        operable.has(member.environmentId) &&
        serverConfigs.get(member.environmentId)?.environment.capabilities.projectOrganization ===
          true,
    );

  const toggle = async (key: string, members: readonly EnvironmentProject[], pinned: boolean) => {
    setPendingKey(key);
    for (const member of members) {
      if (!readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope)) {
        Dialog.alert(gt`Failed to update project`, gt`This connection can no longer change it.`);
        break;
      }
      const result = await updateProject({
        environmentId: member.environmentId,
        input: { projectId: member.id, pinned },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          Dialog.alert(
            gt`Failed to update "${{ project: member.title }}"`,
            error instanceof Error
              ? (errorDisplayMessage(error, m) ?? error.message)
              : gt`An error occurred.`,
          );
        }
        break;
      }
    }
    setPendingKey(null);
  };

  return { canToggle, pendingKey, toggle };
}
