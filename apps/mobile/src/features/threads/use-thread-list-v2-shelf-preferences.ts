import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  isGroupedThreadLineage,
} from "@t3tools/contracts";
import {
  editNamedThreadGroups,
  filterNamedThreadGroupsForEnvironment,
  mergeEnvironmentNamedThreadGroups,
  replaceEnvironmentNamedThreadGroups,
  sameNamedThreadGroups,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
} from "@t3tools/shared/threadGrouping";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useMemo } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { searchThreadShellsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListV2ShelfPreferences() {
  const gt = useGT();
  const m = useMessages();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled !== false;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const boringSidebarEnabled = loaded && preferencesResult.value.boringSidebarEnabled === true;
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const arrangedFolders = loaded ? preferencesResult.value.threadListArrangedProjectFolders : null;
  const arrangedProjectFolderKeys = useMemo(
    () => new Set(arrangedFolders ?? []),
    [arrangedFolders],
  );

  // fork: the folder order lives in each server's settings so desktop and phone share it.
  const { environments } = useEnvironments();
  const sharedOrderText = [
    ...new Set(
      environments.flatMap(
        (environment) => environment.serverConfig?.settings.sidebarProjectOrder ?? [],
      ),
    ),
  ].join("\n");
  const sharedOrder = useMemo(
    () => (sharedOrderText === "" ? [] : sharedOrderText.split("\n")),
    [sharedOrderText],
  );
  const byActivity = loaded && preferencesResult.value.threadListProjectFoldersByActivity === true;
  const legacyOrder = loaded ? preferencesResult.value.threadListProjectFolderOrder : undefined;
  const projectFolderOrder = !loaded
    ? null
    : sharedOrder.length > 0 || legacyOrder === undefined
      ? sharedOrder
      : legacyOrder;
  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save project folder order",
  });
  const updateThreadGroupsSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save thread groups",
  });
  const setThreadParent = useAtomCommand(threadEnvironment.setLineageParent, {
    reportFailure: false,
  });
  const writableEnvironmentIds = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const serverThreadGroupsJson = JSON.stringify(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      groups: environment.serverConfig?.settings.sidebarThreadGroups,
    })),
  );
  const localThreadGroups = loaded ? preferencesResult.value.sidebarThreadGroups : undefined;
  const threadGroups: readonly NamedThreadGroup[] = useMemo(
    () =>
      mergeEnvironmentNamedThreadGroups({
        environmentGroups: JSON.parse(serverThreadGroupsJson),
        localGroups: localThreadGroups ?? [],
      }),
    [localThreadGroups, serverThreadGroupsJson],
  );
  const collapsedThreadGroupIdsList = loaded
    ? preferencesResult.value.collapsedThreadGroupIds
    : undefined;
  const collapsedThreadGroupIds = useMemo(
    () => new Set(collapsedThreadGroupIdsList ?? []),
    [collapsedThreadGroupIdsList],
  );
  const canEditThreadGroupEnvironment = useCallback(
    (envId: string | null): boolean => {
      if (envId === null) return false;
      const env = environments.find((item) => item.environmentId === envId);
      if (!env) return true;
      return writableEnvironmentIds.has(env.environmentId);
    },
    [environments, writableEnvironmentIds],
  );
  // As on web: a display parent outlives named membership, so a membership change clears it first.
  // Otherwise taking a thread out of its group would bring old nesting back.
  // Everything is checked before the first write; false means the groups did not change.
  const editThreadGroups = async (edit: NamedThreadGroupEdit): Promise<boolean> => {
    const plan = planThreadGroupEdit(edit);
    const keys = new Set(
      edit.type === "delete"
        ? plan?.prev.find((group) => group.id === edit.id)?.threadKeys
        : edit.type === "rename"
          ? []
          : edit.threadKeys,
    );
    const linked = appAtomRegistry
      .get(searchThreadShellsAtom)
      .filter(
        (shell) =>
          isGroupedThreadLineage(shell.lineage) &&
          keys.has(scopedThreadKey(shell.environmentId, shell.id)),
      );
    if (
      plan === null ||
      linked.some(
        (shell) => !readEnvironmentScope(shell.environmentId, AuthOrchestrationOperateScope),
      )
    ) {
      Dialog.alert(
        gt`Thread action unavailable`,
        gt`This connection cannot change one or more selected threads.`,
      );
      return false;
    }
    for (const shell of linked) {
      const result = await setThreadParent({
        environmentId: shell.environmentId,
        input: { threadId: shell.id, parentThreadId: null },
      });
      if (result._tag === "Success") continue;
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(
          gt`Could not remove thread from its group`,
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Request failed`,
        );
      }
      return false;
    }
    saveThreadGroupEdit(edit);
    return true;
  };
  /** The edit applied to the latest groups, or null when they are not loaded or may not be written. */
  const planThreadGroupEdit = (edit: NamedThreadGroupEdit) => {
    const latestPrefs = appAtomRegistry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(latestPrefs)) return null;
    const latestPresentationById = appAtomRegistry.get(environmentPresentations.presentationsAtom);
    const latestEnvs = [...latestPresentationById.entries()].map(
      ([environmentId, presentation]) => ({
        environmentId,
        serverConfig: presentation.serverConfig,
      }),
    );
    const prev = mergeEnvironmentNamedThreadGroups({
      environmentGroups: latestEnvs.map((environment) => ({
        environmentId: environment.environmentId,
        groups: environment.serverConfig?.settings.sidebarThreadGroups,
      })),
      localGroups: latestPrefs.value.sidebarThreadGroups ?? [],
    });
    const next = editNamedThreadGroups(prev, edit);
    for (const environment of latestEnvs) {
      const prevForEnv = filterNamedThreadGroupsForEnvironment(prev, environment.environmentId);
      const nextForEnv = filterNamedThreadGroupsForEnvironment(next, environment.environmentId);
      if (
        !sameNamedThreadGroups(prevForEnv, nextForEnv) &&
        !readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope)
      ) {
        return null;
      }
    }
    return { latestEnvs, prev, next };
  };
  const saveThreadGroupEdit = (edit: NamedThreadGroupEdit) => {
    const plan = planThreadGroupEdit(edit);
    if (plan === null || sameNamedThreadGroups(plan.prev, plan.next)) return;
    const { latestEnvs, prev, next } = plan;
    const validIds = new Set(next.map((group) => group.id));
    const autoExpandId = edit.type === "create" || edit.type === "add" ? edit.id : null;
    void savePreferences({
      transform: (current) => ({
        sidebarThreadGroups: next,
        collapsedThreadGroupIds: (current.collapsedThreadGroupIds ?? []).filter(
          (id) => validIds.has(id) && id !== autoExpandId,
        ),
      }),
    });
    for (const environment of latestEnvs) {
      if (!readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope)) continue;
      const envId = environment.environmentId;
      const prevForEnv = filterNamedThreadGroupsForEnvironment(prev, envId);
      const nextForEnv = filterNamedThreadGroupsForEnvironment(next, envId);
      const serverHasField = environment.serverConfig?.settings.sidebarThreadGroups !== undefined;
      if (
        serverHasField ? sameNamedThreadGroups(prevForEnv, nextForEnv) : nextForEnv.length === 0
      ) {
        continue;
      }
      void updateThreadGroupsSettings({
        environmentId: envId,
        input: { patch: { sidebarThreadGroups: nextForEnv } },
      }).then((result) => {
        if (result._tag !== "Failure") return;
        const raw = appAtomRegistry.get(environmentPresentations.presentationsAtom).get(envId)
          ?.serverConfig?.settings.sidebarThreadGroups;
        const fallback =
          raw === undefined ? prevForEnv : filterNamedThreadGroupsForEnvironment(raw, envId);
        void savePreferences({
          transform: (current) => {
            const existing = current.sidebarThreadGroups ?? [];
            const currentSlice = filterNamedThreadGroupsForEnvironment(existing, envId);
            if (!sameNamedThreadGroups(currentSlice, nextForEnv)) return {};
            return {
              sidebarThreadGroups: replaceEnvironmentNamedThreadGroups(existing, envId, fallback),
            };
          },
        });
      });
    }
  };
  const toggleThreadGroupCollapsed = (groupId: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.collapsedThreadGroupIds ?? []);
        if (!next.delete(groupId)) next.add(groupId);
        return { collapsedThreadGroupIds: [...next] };
      },
    });
  };
  const setProjectFolderOrder = (keys: ReadonlyArray<string>) => {
    if (!loaded) return;
    if (keys.length === 0) {
      void savePreferences({ transform: () => ({ threadListProjectFoldersByActivity: true }) });
      return;
    }
    if (byActivity) {
      void savePreferences({ transform: () => ({ threadListProjectFoldersByActivity: false }) });
    }
    // Only current physical keys and this server's own saved entries may be written back.
    // Legacy phone keys can equal physical keys, so never use them as an exclusion list.
    for (const environment of environments) {
      const prefix = environment.environmentId + ":";
      const moved = keys.filter((key) => key.startsWith(prefix));
      if (moved.length === 0) continue;
      const previous = environment.serverConfig?.settings.sidebarProjectOrder ?? [];
      const own = [...new Set([...moved, ...previous.filter((key) => key.startsWith(prefix))])];
      if (own.length === previous.length && own.every((key, i) => key === previous[i])) continue;
      void updateServerSettings({
        environmentId: environment.environmentId,
        input: { patch: { sidebarProjectOrder: own } },
      });
    }
  };

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };
  const toggleProjectFolder = (folderKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedProjectFolders ?? []);
        if (!next.delete(folderKey)) next.add(folderKey);
        return { threadListCollapsedProjectFolders: [...next] };
      },
    });
  };

  const setProjectFolderArranged = (folderKey: string, arranged: boolean) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListArrangedProjectFolders ?? []);
        if (arranged) next.add(folderKey);
        else next.delete(folderKey);
        return { threadListArrangedProjectFolders: [...next] };
      },
    });
  };

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    arrangedProjectFolderKeys,
    setProjectFolderArranged,
    projectFolderOrder,
    namedGroups: loaded ? preferencesResult.value.sidebarProjectGroups : undefined,
    threadGroups,
    collapsedThreadGroupIds,
    canEditThreadGroupEnvironment,
    editThreadGroups,
    toggleThreadGroupCollapsed,
    projectFoldersByActivity: byActivity,
    setProjectFolderOrder,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
