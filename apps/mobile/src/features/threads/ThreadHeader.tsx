import { useState } from "react";
import { mobilePreferencesAtom } from "../../state/preferences";
import { ThreadPinsSheet } from "./ThreadPinsSheet";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import * as Dialog from "../../components/ui/Dialog";
import { useThreadListActions } from "../home/useThreadListActions";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  /** fork: the open thread, so it can be settled without going back to the list. */
  readonly thread?: EnvironmentThreadShell | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { settleThread, unsettleThread } = useThreadListActions();
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const thread = props.thread ?? null;
  const [pinsFor, setPinsFor] = useState<EnvironmentThreadShell | null>(null);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const pins = AsyncResult.isSuccess(preferences)
    ? (preferences.value.threadPins?.filter(
        (pin) => pin.environmentId === thread?.environmentId && pin.threadId === thread.id,
      ) ?? [])
    : [];
  if (thread !== null && !props.draft) {
    if (pins.length)
      actions.unshift({
        accessibilityLabel: gt`Pinned passages (${{ count: pins.length }})`,
        icon: "pin",
        separateBackground: false,
        onPress: () => setPinsFor(thread),
      });
    const settled = thread.settledOverride === "settled";
    actions.push({
      accessibilityLabel: settled
        ? gt`Un-settle ${{ title: thread.title }}`
        : gt`Settle ${{ title: thread.title }}`,
      icon: settled ? "arrow.uturn.backward" : "checkmark.circle",
      separateBackground: false,
      onPress: async () => {
        if (settled) {
          await unsettleThread(thread);
          return;
        }
        // Back on the list, the settle undo notice shows which thread just left.
        if (await settleThread(thread)) goBack();
      },
    });
  }
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <>
      <AppBar
        title={props.title}
        subtitle={props.subtitle}
        onBackToList={goBack}
        onCompose={props.draft ? undefined : startNewTask}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt`Return to chat`,
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        actions={actions}
        menus={menus}
        hideBottomBorder
      />
      {pins.length > 0 &&
      pinsFor &&
      pinsFor.id === thread?.id &&
      pinsFor.environmentId === thread.environmentId ? (
        <ThreadPinsSheet pins={pins} onClose={() => setPinsFor(null)} />
      ) : null}
    </>
  );
}
