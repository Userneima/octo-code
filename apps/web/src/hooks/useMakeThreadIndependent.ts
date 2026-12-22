import { canMakeThreadIndependent, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { toastManager } from "../components/ui/toast";
import { readLocalApi } from "../localApi";
import { useServerConfigs } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

export function useMakeThreadIndependent() {
  const gt = useGT();
  const configs = useServerConfigs();
  const submit = useOrchestrationCommand(threadEnvironment.makeIndependent, {
    reportFailure: false,
  });
  const supported = (thread: EnvironmentThreadShell) =>
    configs.get(thread.environmentId)?.environment?.capabilities?.threadMakeIndependent === true &&
    canMakeThreadIndependent({
      lineage: thread.lineage,
      creationSource: thread.source.creationSource,
      delegatedFrom: thread.delegatedFrom ?? undefined,
    }) &&
    thread.archivedAt === null;
  const convert = async (thread: EnvironmentThreadShell) => {
    const api = readLocalApi();
    if (
      !api ||
      !supported(thread) ||
      !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
    )
      return false;
    if (!threadRuntimeCanArchive(thread.runtime)) {
      toastManager.add({
        type: "error",
        title: gt`Wait for the thread to finish before making it independent.`,
      });
      return false;
    }
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(
        [
          gt`Make “${{ title: thread.title }}” an independent thread?`,
          gt`It will appear in its project with its history intact. The link to the parent cannot be restored.`,
        ].join("\n"),
      ),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return false;
    const result = await submit({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Thread is now independent` });
      return true;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not make the thread independent`,
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
    return false;
  };
  return { supported, convert };
}
