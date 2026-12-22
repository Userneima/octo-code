import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { canMakeThreadIndependent, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentServerConfig } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadCanArchive } from "../home/threadArchive";

export function useMakeThreadIndependent(environmentId: EnvironmentId) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(environmentId);
  const allowed = useAtomValue(
    threadRowPermissionsAtom,
    (permissions) => permissions.get(environmentId)?.canOperateThread === true,
  );
  const submit = useAtomCommand(threadEnvironment.makeIndependent);
  const supported = (thread: EnvironmentThreadShell) =>
    allowed &&
    config?.environment.capabilities.threadMakeIndependent === true &&
    thread.archivedAt === null &&
    canMakeThreadIndependent({
      lineage: thread.lineage,
      creationSource: thread.source.creationSource,
      delegatedFrom: thread.delegatedFrom ?? undefined,
    });
  const actions = (thread: EnvironmentThreadShell) =>
    supported(thread)
      ? [
          {
            id: "make-independent",
            title: gt`Make independent`,
            image: "arrow.up.forward.square",
            attributes: { disabled: !threadCanArchive(thread.runtime) },
          },
        ]
      : [];
  const convert = (thread: EnvironmentThreadShell) => {
    if (!supported(thread) || !threadCanArchive(thread.runtime)) return;
    Dialog.confirm({
      title: gt`Make “${{ title: thread.title }}” an independent thread?`,
      message: gt`It will appear in its project with its history intact. The link to the parent cannot be restored.`,
      confirmText: gt`Make independent`,
      onConfirm: () => {
        void submit({ environmentId, input: { threadId: thread.id } });
      },
    });
  };
  return { actions, convert };
}
