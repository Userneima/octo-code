import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@t3tools/contracts/settings";
import { type EnvironmentId } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { writeBrowserClientSettings } from "~/clientPersistenceStorage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  primaryServerConfigAtom,
  primaryServerSettingsAtom,
  serverEnvironment,
} from "~/state/server";

/**
 * Fork: browsers keep their client settings on the host, so a second browser (or a cleared
 * profile) opens with the same language, theme and sidebar instead of its own defaults.
 * Desktop keeps Electron's copy; it has `window.desktopBridge` and skips this entirely.
 */
export interface ClientSettingsServerSync {
  /** Called once local persistence has hydrated; keeps following the host's copy afterwards. */
  start(): void;
  /** Sends one UI patch. The host merges it per key, so concurrent browsers keep their own edits. */
  pushPatch(patch: ClientSettingsPatch): Promise<boolean>;
  resetForTests(): void;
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
  let seedAttempted = false;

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
    if (pendingWrites > 0) {
      applyWhenIdle = true;
      return;
    }
    applyServerSettings(appAtomRegistry.get(primaryServerSettingsAtom).clientSettings);
  };

  const applyServerSettings = (settings: ClientSettings | undefined): void => {
    const current = deps.getSnapshot();
    if (settings === undefined) {
      // Nothing on the host yet: seed from a browser that was actually configured, so a fresh
      // browser's defaults cannot overwrite someone's setup.
      if (
        seedAttempted ||
        serializedSettings(current) === serializedSettings(DEFAULT_CLIENT_SETTINGS)
      )
        return;
      // Retried from the next host update if this browser is not connected yet.
      seedAttempted = true;
      void pushPatch(current).then((saved) => {
        if (!saved) seedAttempted = false;
      });
      return;
    }
    hostHasSettings = true;
    const next = { ...DEFAULT_CLIENT_SETTINGS, ...settings };
    const serialized = JSON.stringify(next);
    if (serialized === lastAppliedServerSettings) return;
    lastAppliedServerSettings = serialized;
    if (serialized === serializedSettings(current)) return;
    deps.replaceSnapshot(next);
    try {
      // Cache locally so the next load can paint before the host answers.
      writeBrowserClientSettings(next);
    } catch {
      // Missing or blocked storage only costs the early paint.
    }
  };

  const pushPatch = async (patch: ClientSettingsPatch): Promise<boolean> => {
    if (!started) return false;
    const environmentId = readEnvironmentId();
    if (environmentId === null) return false;
    // A first write from this browser carries everything, so the host never stores defaults for
    // settings this browser had already customized.
    const settings = hostHasSettings ? patch : deps.getSnapshot();
    pendingWrites += 1;
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { clientSettings: settings } } },
        { label: "client settings sync", reportFailure: false, reportDefect: false },
      );
      if (result._tag === "Failure") {
        console.warn("[CLIENT_SETTINGS_SYNC] host did not save client settings", {
          operation: "update",
        });
        return false;
      }
      hostHasSettings = true;
      return true;
    } catch (error) {
      console.warn("[CLIENT_SETTINGS_SYNC] host did not save client settings", {
        operation: "update",
        error,
      });
      return false;
    } finally {
      pendingWrites -= 1;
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
    resetForTests() {
      unsubscribe?.();
      unsubscribe = null;
      started = false;
      pendingWrites = 0;
      applyWhenIdle = false;
      lastAppliedServerSettings = null;
      hostHasSettings = false;
      seedAttempted = false;
    },
  };
}
