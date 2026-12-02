import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";
const CLIENT_SETTINGS_BEFORE_HOST_SYNC_STORAGE_KEY = "t3code:client-settings:v1:before-host-sync";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/**
 * Keeps the first copy a browser had before it adopted the host's shared copy, so a wrong
 * shared copy can be traced back. Later adoptions leave the first copy alone.
 */
export function rememberClientSettingsBeforeHostSync(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  try {
    const storage = window.localStorage;
    if (storage.getItem(CLIENT_SETTINGS_BEFORE_HOST_SYNC_STORAGE_KEY) !== null) {
      return;
    }
    storage.setItem(CLIENT_SETTINGS_BEFORE_HOST_SYNC_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Blocked or full storage only costs the backup.
  }
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
