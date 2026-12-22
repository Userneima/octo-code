import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import {
  filterNamedThreadGroupsForEnvironment,
  replaceEnvironmentNamedThreadGroups,
  sameNamedThreadGroups,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
} from "@t3tools/shared/threadGrouping";
import { useEffect, useRef } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironments } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "~/state/server";
import {
  readEnvironmentScope,
  readEnvironmentScopeDenied,
  useEnvironmentsWithScope,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useUiStateStore } from "../uiStateStore";

/**
 * fork: each server stores only its own sidebar thread groups so desktop, local web,
 * hosted web, and mobile share them without leaking groups across hosts.
 */
export function useSyncedThreadGroups(): {
  readonly editThreadGroups: (edit: NamedThreadGroupEdit) => void;
  readonly canEditThreadGroupEnvironment: (envId: string | null) => boolean;
} {
  const { environments } = useEnvironments();
  const writableEnvIds = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const localGroups = useUiStateStore((store) => store.threadGroups);
  const setThreadGroups = useUiStateStore((store) => store.setThreadGroups);
  const applyLocalEdit = useUiStateStore((store) => store.applyThreadGroupEdit);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save thread groups",
  });
  const pendingByEnvRef = useRef(
    new Map<
      string,
      { readonly prev: readonly NamedThreadGroup[]; readonly next: readonly NamedThreadGroup[] }
    >(),
  );
  const lastServerByEnvRef = useRef(new Map<string, readonly NamedThreadGroup[]>());
  const seededEnvIdsRef = useRef(new Set<string>());

  const persistForEnv = (
    envId: EnvironmentId,
    prevForEnv: readonly NamedThreadGroup[],
    nextForEnv: readonly NamedThreadGroup[],
  ) => {
    void updateSettings({
      environmentId: envId,
      input: { patch: { sidebarThreadGroups: [...nextForEnv] } },
    }).then((result) => {
      if (result._tag !== "Failure") return;
      const latestServerRaw = appAtomRegistry
        .get(environmentPresentations.presentationsAtom)
        .get(envId)?.serverConfig?.settings.sidebarThreadGroups;
      if (latestServerRaw === undefined) {
        seededEnvIdsRef.current.delete(envId);
      }
      const fallback =
        latestServerRaw !== undefined
          ? filterNamedThreadGroupsForEnvironment(latestServerRaw, envId)
          : prevForEnv;
      const current = useUiStateStore.getState().threadGroups;
      if (
        !sameNamedThreadGroups(filterNamedThreadGroupsForEnvironment(current, envId), nextForEnv)
      ) {
        return;
      }
      setThreadGroups(replaceEnvironmentNamedThreadGroups(current, envId, fallback));
    });
  };

  const canEditThreadGroupEnvironment = (envId: string | null): boolean => {
    if (envId === null) return true;
    const env = environments.find((item) => item.environmentId === envId);
    if (!env || env.serverConfig === null) return true;
    if (writableEnvIds.has(env.environmentId)) return true;
    if (readEnvironmentScopeDenied(env.environmentId, AuthSettingsWriteScope)) return false;
    if (env.serverConfig.settings.sidebarThreadGroups !== undefined) return false;
    return true;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors each connected server's sidebar thread groups into local uiStateStore and flushes pending per-host edits once write scope settles
  useEffect(() => {
    const activeEnvIds = new Set<string>();
    for (const env of environments) {
      if (env.serverConfig !== null) activeEnvIds.add(env.environmentId);
    }
    for (const envId of lastServerByEnvRef.current.keys()) {
      if (!activeEnvIds.has(envId)) lastServerByEnvRef.current.delete(envId);
    }
    for (const envId of seededEnvIdsRef.current) {
      if (!activeEnvIds.has(envId)) seededEnvIdsRef.current.delete(envId);
    }

    let mergedLocal = localGroups;
    let localChanged = false;
    for (const env of environments) {
      if (env.serverConfig === null) continue;
      const envId = env.environmentId;
      const raw = env.serverConfig.settings.sidebarThreadGroups;
      const serverGroups =
        raw === undefined ? undefined : filterNamedThreadGroupsForEnvironment(raw, envId);
      const canWrite = writableEnvIds.has(envId);
      const denied = readEnvironmentScopeDenied(envId, AuthSettingsWriteScope);

      if (pendingByEnvRef.current.has(envId)) {
        if (!canWrite && !denied) continue;
        const pending = pendingByEnvRef.current.get(envId)!;
        pendingByEnvRef.current.delete(envId);
        if (canWrite) {
          seededEnvIdsRef.current.add(envId);
          if (serverGroups !== undefined) {
            lastServerByEnvRef.current.set(envId, serverGroups);
          }
          if (serverGroups === undefined || !sameNamedThreadGroups(pending.next, serverGroups)) {
            persistForEnv(envId, serverGroups ?? pending.prev, pending.next);
          }
        }
        continue;
      }

      if (serverGroups === undefined) {
        const localForEnv = filterNamedThreadGroupsForEnvironment(localGroups, envId);
        if (!seededEnvIdsRef.current.has(envId) && canWrite && localForEnv.length > 0) {
          seededEnvIdsRef.current.add(envId);
          persistForEnv(envId, [], localForEnv);
        }
        continue;
      }

      seededEnvIdsRef.current.add(envId);
      const lastSeen = lastServerByEnvRef.current.get(envId);
      if (lastSeen !== undefined && sameNamedThreadGroups(lastSeen, serverGroups)) continue;
      lastServerByEnvRef.current.set(envId, serverGroups);
      const nextMerged = replaceEnvironmentNamedThreadGroups(mergedLocal, envId, serverGroups);
      if (!sameNamedThreadGroups(nextMerged, mergedLocal)) {
        mergedLocal = nextMerged;
        localChanged = true;
      }
    }
    if (localChanged) {
      setThreadGroups(mergedLocal);
    }
  });

  const editThreadGroups = (edit: NamedThreadGroupEdit) => {
    const prev = useUiStateStore.getState().threadGroups;
    applyLocalEdit(edit);
    const next = useUiStateStore.getState().threadGroups;
    for (const [envId, presentation] of appAtomRegistry.get(
      environmentPresentations.presentationsAtom,
    )) {
      if (presentation.serverConfig === null) continue;
      const prevForEnv = filterNamedThreadGroupsForEnvironment(prev, envId);
      const nextForEnv = filterNamedThreadGroupsForEnvironment(next, envId);
      if (sameNamedThreadGroups(prevForEnv, nextForEnv)) continue;
      const canWrite = readEnvironmentScope(envId, AuthSettingsWriteScope);
      const denied = readEnvironmentScopeDenied(envId, AuthSettingsWriteScope);
      if (!canWrite && !denied) {
        pendingByEnvRef.current.set(envId, { prev: prevForEnv, next: nextForEnv });
        continue;
      }
      pendingByEnvRef.current.delete(envId);
      if (canWrite) {
        seededEnvIdsRef.current.add(envId);
        persistForEnv(envId, prevForEnv, nextForEnv);
      }
    }
  };

  return { editThreadGroups, canEditThreadGroupEnvironment };
}
