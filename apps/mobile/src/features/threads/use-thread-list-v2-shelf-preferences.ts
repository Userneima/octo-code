import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListV2ShelfPreferences() {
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
  const setProjectFolderOrder = (keys: ReadonlyArray<string>) => {
    if (!loaded) return;
    if (keys.length === 0) {
      void savePreferences({ transform: () => ({ threadListProjectFoldersByActivity: true }) });
      return;
    }
    if (byActivity) {
      void savePreferences({ transform: () => ({ threadListProjectFoldersByActivity: false }) });
    }
    const legacyKeys = new Set(legacyOrder ?? []);
    // Each server keeps only its own projects' keys: another machine's paths never leave it.
    for (const environment of environments) {
      const own = keys.filter(
        (key) => key.startsWith(`${environment.environmentId}:`) && !legacyKeys.has(key),
      );
      if (own.length === 0) continue;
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
    projectFoldersByActivity: byActivity,
    setProjectFolderOrder,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
