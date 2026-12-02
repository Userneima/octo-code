import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@t3tools/contracts/settings";
import { type EnvironmentId } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import {
  rememberClientSettingsBeforeHostSync,
  writeBrowserClientSettings,
} from "~/clientPersistenceStorage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  primaryServerConfigAtom,
  primaryServerSettingsAtom,
  serverEnvironment,
} from "~/state/server";

/**
 * Fork: browsers keep their client settings on the host, so a second browser (or a cleared
 * profile) opens with the same language, theme and sidebar. Nothing is shared until someone
 * presses the button in Settings; a browser that joins a host without a copy keeps its own.
 * Desktop keeps Electron's copy and skips this entirely.
 */
export interface ClientSettingsServerSync {
  /** Called once local persistence has hydrated; keeps following the host's copy afterwards. */
  start(): void;
  /** Sends one UI patch. The host merges it per key, so concurrent browsers keep their own edits. */
  pushPatch(patch: ClientSettingsPatch): Promise<boolean>;
  /** Writes this browser's whole copy so every browser on the host adopts it. */
  pushFullSnapshot(): Promise<boolean>;
  resetForTests(): void;
}

/** The keys `next` changed, so a whole-settings update still travels as a per-key patch. */
export function clientSettingsPatchSince(
  current: ClientSettings,
  next: ClientSettings,
): ClientSettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as Array<keyof ClientSettings>) {
    if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) {
      patch[key] = next[key];
    }
  }
  return patch as ClientSettingsPatch;
}

export function createClientSettingsServerSync(deps: {
  readonly getSnapshot: () => ClientSettings;
  readonly replaceSnapshot: (settings: ClientSettings) => void;
}): ClientSettingsServerSync {
  let unsubscribe: (() => void) | null = null;
  let started = false;
  let pendingWrites = 0;
  let applyWhenIdle = false;
  let lastAppliedServerSettings: string | null = null;
  let hostHasSettings = false;
  // While this browser's whole copy is being written, an older host copy must not replace it.
  let fullSnapshotInFlight = false;

  const serializedSettings = (settings: ClientSettings) => JSON.stringify(settings);

  const enabled = () => typeof window !== "undefined" && window.desktopBridge === undefined;

  const readEnvironmentId = (): EnvironmentId | null => {
    if (!enabled()) return null;
    return appAtomRegistry.get(primaryEnvironmentIdAtom);
  };

  const applyLatest = (): void => {
    if (!enabled()) return;
    // Defaults stand in until the host answers, so only trust a loaded config.
    if (appAtomRegistry.get(primaryServerConfigAtom) === null) return;
    if (fullSnapshotInFlight || pendingWrites > 0) {
      applyWhenIdle = true;
      return;
    }
    applyServerSettings(appAtomRegistry.get(primaryServerSettingsAtom).clientSettings);
  };

  const applyServerSettings = (settings: ClientSettings | undefined): void => {
    // Nothing on the host yet (or its copy was deleted): every browser keeps its own copy
    // until one of them shares it on purpose.
    if (settings === undefined) {
      hostHasSettings = false;
      lastAppliedServerSettings = null;
      return;
    }
    hostHasSettings = true;
    const next = { ...DEFAULT_CLIENT_SETTINGS, ...settings };
    const serialized = JSON.stringify(next);
    if (serialized === lastAppliedServerSettings) return;
    lastAppliedServerSettings = serialized;
    const current = deps.getSnapshot();
    if (serialized === serializedSettings(current)) return;
    rememberClientSettingsBeforeHostSync(current);
    deps.replaceSnapshot(next);
    try {
      // Cache locally so the next load can paint before the host answers.
      writeBrowserClientSettings(next);
    } catch {
      // Missing or blocked storage only costs the early paint.
    }
  };

  const writeClientSettings = async (
    environmentId: EnvironmentId,
    clientSettings: ClientSettings | ClientSettingsPatch,
  ): Promise<boolean> => {
    pendingWrites += 1;
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { clientSettings } } },
        { label: "client settings sync", reportFailure: false, reportDefect: false },
      );
      if (result._tag === "Failure") {
        console.warn("[CLIENT_SETTINGS_SYNC] host did not save client settings", {
          operation: "update",
        });
        return false;
      }
      return true;
    } catch (error) {
      console.warn("[CLIENT_SETTINGS_SYNC] host did not save client settings", {
        operation: "update",
        error,
      });
      return false;
    } finally {
      pendingWrites -= 1;
      if (pendingWrites === 0 && applyWhenIdle && !fullSnapshotInFlight) {
        applyWhenIdle = false;
        applyLatest();
      }
    }
  };

  const pushPatch = async (patch: ClientSettingsPatch): Promise<boolean> => {
    if (!started || !hostHasSettings) return false;
    const environmentId = readEnvironmentId();
    if (environmentId === null) return false;
    return writeClientSettings(environmentId, patch);
  };

  const pushFullSnapshot = async (): Promise<boolean> => {
    if (!started) return false;
    const environmentId = readEnvironmentId();
    if (environmentId === null) return false;
    const snapshot = deps.getSnapshot();
    fullSnapshotInFlight = true;
    try {
      if (!(await writeClientSettings(environmentId, snapshot))) return false;
      hostHasSettings = true;
      // The host now holds exactly this copy; adopting its broadcast is not a change.
      lastAppliedServerSettings = JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, ...snapshot });
      // Settings changed while the write was in flight never reached the host; send them now.
      const catchUp = clientSettingsPatchSince(snapshot, deps.getSnapshot());
      if (Object.keys(catchUp).length > 0) {
        await pushPatch(catchUp);
      }
      return true;
    } finally {
      fullSnapshotInFlight = false;
      // A host copy that arrived during the write waited for this point; adopt it now.
      if (pendingWrites === 0 && applyWhenIdle) {
        applyWhenIdle = false;
        applyLatest();
      }
    }
  };

  return {
    start() {
      if (!enabled() || started) return;
      started = true;
      unsubscribe = appAtomRegistry.subscribe(primaryServerSettingsAtom, () => applyLatest());
      applyLatest();
    },
    pushPatch,
    pushFullSnapshot,
    resetForTests() {
      unsubscribe?.();
      unsubscribe = null;
      started = false;
      pendingWrites = 0;
      applyWhenIdle = false;
      lastAppliedServerSettings = null;
      hostHasSettings = false;
      fullSnapshotInFlight = false;
    },
  };
}
