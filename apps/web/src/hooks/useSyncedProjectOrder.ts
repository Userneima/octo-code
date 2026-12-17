import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../state/session";
import { primaryServerConfigAtom } from "~/state/server";
import { useUiStateStore } from "../uiStateStore";
import { useUpdatePrimarySettings } from "./useSettings";

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/**
 * fork: the primary server keeps the sidebar project order so mobile shows the same one.
 * Returns the writer for a new order; the local copy follows whatever the server holds.
 */
export function useSyncedProjectOrder(): (projectOrder: readonly string[]) => void {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // The primary keeps only its own projects' keys; other machines' paths never go to it.
  const ownKeys = (order: readonly string[]) =>
    primaryEnvironmentId === null
      ? []
      : order.filter((key) => key.startsWith(`${primaryEnvironmentId}:`));
  const serverOrder = useAtomValue(primaryServerConfigAtom)?.settings.sidebarProjectOrder ?? null;
  const localOrder = useUiStateStore((store) => store.projectOrder);
  const setProjectOrder = useUiStateStore((store) => store.setProjectOrder);
  const updatePrimarySettings = useUpdatePrimarySettings();
  const canWrite = useEnvironmentScope(primaryEnvironmentId, AuthSettingsWriteScope);
  const denied = useEnvironmentScopeDenied(primaryEnvironmentId, AuthSettingsWriteScope);
  const pendingDrag = useRef<readonly string[] | null>(null);
  const lastServerOrder = useRef<readonly string[] | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the server-held order (written by any client) into the local store; reacts to server changes only
  useEffect(() => {
    if (serverOrder === null || primaryEnvironmentId === null) return;
    if (pendingDrag.current !== null) {
      const own = ownKeys(pendingDrag.current);
      if (own.length && !canWrite && !denied) return;
      pendingDrag.current = null;
      if (own.length) {
        lastServerOrder.current = serverOrder;
        if (!sameOrder(own, serverOrder)) updatePrimarySettings({ sidebarProjectOrder: own });
        return;
      }
    }
    // A cached empty order can arrive before the session grants. Keep the initial upload pending.
    if (serverOrder.length === 0 && !canWrite) return;
    if (lastServerOrder.current !== null && sameOrder(lastServerOrder.current, serverOrder)) return;
    const firstLoad = lastServerOrder.current === null;
    lastServerOrder.current = serverOrder;
    if (serverOrder.length === 0) {
      // First connect after the upgrade: share the order this desktop already had.
      const own = ownKeys(localOrder);
      if (firstLoad && own.length > 0) updatePrimarySettings({ sidebarProjectOrder: own });
      return;
    }
    const own = new Set(ownKeys(localOrder));
    const merged = [
      ...serverOrder,
      ...localOrder.filter((key) => !own.has(key) && !serverOrder.includes(key)),
    ];
    if (!sameOrder(merged, localOrder)) setProjectOrder(merged);
  });
  return (projectOrder) => {
    const own = ownKeys(projectOrder);
    if (!own.length) return;
    if (!canWrite && !denied) {
      pendingDrag.current = own;
      return;
    }
    pendingDrag.current = null;
    updatePrimarySettings({ sidebarProjectOrder: own });
  };
}
