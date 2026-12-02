import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createClientSettingsServerSync } from "./clientSettingsServerSync";

const BACKUP_STORAGE_KEY = "t3code:client-settings:v1:before-host-sync";

const state = vi.hoisted(() => ({
  config: null as unknown,
  serverSettings: undefined as unknown,
  environmentId: null as string | null,
  listeners: new Set<() => void>(),
  writes: [] as Array<{ environmentId: string; input: unknown }>,
  duringWrite: undefined as (() => void) | undefined,
}));

vi.mock("~/state/primaryEnvironment", () => ({ primaryEnvironmentIdAtom: { id: "env" } }));
vi.mock("~/state/server", () => ({
  primaryServerConfigAtom: { id: "config" },
  primaryServerSettingsAtom: { id: "settings" },
  serverEnvironment: { updateSettings: { label: "update-settings" } },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: { id: string }) =>
      atom.id === "config"
        ? state.config
        : atom.id === "settings"
          ? { clientSettings: state.serverSettings }
          : atom.id === "env"
            ? state.environmentId
            : undefined,
    subscribe: (_atom: unknown, listener: () => void) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: async (_registry: unknown, _command: unknown, input: unknown) => {
    state.writes.push(input as { environmentId: string; input: unknown });
    const duringWrite = state.duringWrite;
    state.duringWrite = undefined;
    duringWrite?.();
    return { _tag: "Success" };
  },
}));
vi.mock("~/clientPersistenceStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/clientPersistenceStorage")>()),
  writeBrowserClientSettings: () => {},
}));

function setup(local: ClientSettings) {
  let snapshot = local;
  const sync = createClientSettingsServerSync({
    getSnapshot: () => snapshot,
    replaceSnapshot: (next) => {
      snapshot = next;
    },
  });
  return {
    sync,
    snapshot: () => snapshot,
    setSnapshot: (next: ClientSettings) => {
      snapshot = next;
    },
  };
}

function stubWindowWithStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    },
  });
  return store;
}

const notifyHostSettingsChanged = () => {
  for (const listener of state.listeners) listener();
};

beforeEach(() => {
  state.listeners.clear();
  state.writes = [];
  state.config = null;
  state.serverSettings = undefined;
  state.environmentId = null;
  state.duringWrite = undefined;
  vi.unstubAllGlobals();
});

describe("browser client settings sync", () => {
  it("keeps a configured browser's settings and writes nothing when the host has none", () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const local = { ...DEFAULT_CLIENT_SETTINGS, language: "zh" };
    const { sync, snapshot } = setup(local);

    sync.start();

    expect(snapshot()).toEqual(local);
    expect(state.writes).toEqual([]);
  });

  it("does not write when the host has no settings and this browser changes one", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const local = { ...DEFAULT_CLIENT_SETTINGS, language: "zh" };
    const { sync } = setup(local);
    sync.start();

    await expect(sync.pushPatch({ boringSidebarEnabled: true })).resolves.toBe(false);

    expect(state.writes).toEqual([]);
  });

  it("leaves two browsers with different settings alone", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const first = setup({ ...DEFAULT_CLIENT_SETTINGS, language: "zh" });
    const second = setup({ ...DEFAULT_CLIENT_SETTINGS, chatWidth: "wide" });
    first.sync.start();
    second.sync.start();

    await first.sync.pushPatch({ chatWidth: "full" });
    await second.sync.pushPatch({ language: "en" });

    expect(state.writes).toEqual([]);
    expect(first.snapshot().language).toBe("zh");
    expect(second.snapshot().chatWidth).toBe("wide");
  });

  it("writes this browser's whole copy when the button is pressed, and a second browser adopts it", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const local: ClientSettings = { ...DEFAULT_CLIENT_SETTINGS, language: "zh", chatWidth: "wide" };
    const first = setup(local);
    first.sync.start();

    await expect(first.sync.pushFullSnapshot()).resolves.toBe(true);

    expect(state.writes).toEqual([
      { environmentId: "env-1", input: { patch: { clientSettings: local } } },
    ]);
    expect(first.snapshot()).toEqual(local);

    state.serverSettings = local;
    notifyHostSettingsChanged();

    const second = setup({ ...DEFAULT_CLIENT_SETTINGS, language: "fr" });
    second.sync.start();

    expect(second.snapshot().language).toBe("zh");
    expect(second.snapshot().chatWidth).toBe("wide");
    expect(state.writes).toHaveLength(1);

    // Ordinary changes still travel as a per-key patch once the host holds a copy.
    state.writes = [];
    await first.sync.pushPatch({ chatWidth: "full" });
    expect(state.writes).toEqual([
      { environmentId: "env-1", input: { patch: { clientSettings: { chatWidth: "full" } } } },
    ]);
  });

  it("sends a setting changed while the button write was in flight", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const written: ClientSettings = { ...DEFAULT_CLIENT_SETTINGS, language: "zh" };
    const { sync, snapshot, setSnapshot } = setup(written);
    sync.start();
    state.duringWrite = () => {
      setSnapshot({ ...written, chatWidth: "full" });
    };

    await expect(sync.pushFullSnapshot()).resolves.toBe(true);

    expect(state.writes).toEqual([
      { environmentId: "env-1", input: { patch: { clientSettings: written } } },
      {
        environmentId: "env-1",
        input: { patch: { clientSettings: { chatWidth: "full" } } },
      },
    ]);
    // The host applies both writes and pushes the result; the newer key must survive it.
    state.serverSettings = { ...written, chatWidth: "full" };
    notifyHostSettingsChanged();
    expect(snapshot().chatWidth).toBe("full");
  });

  it("applies a host copy that arrives while the button write is in flight", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const { sync, snapshot } = setup({ ...DEFAULT_CLIENT_SETTINGS, language: "zh" });
    sync.start();
    state.duringWrite = () => {
      state.serverSettings = { language: "ja" };
      notifyHostSettingsChanged();
    };

    await expect(sync.pushFullSnapshot()).resolves.toBe(true);

    expect(snapshot().language).toBe("ja");
  });

  it("adopts the host's copy and keeps the previous local copy in the backup key", () => {
    const storage = stubWindowWithStorage();
    state.config = { settings: {} };
    state.serverSettings = { language: "zh", chatWidth: "wide" };
    state.environmentId = "env-1";
    const local = { ...DEFAULT_CLIENT_SETTINGS, language: "en" };
    const { sync, snapshot } = setup(local);

    sync.start();

    expect(snapshot().language).toBe("zh");
    expect(snapshot().chatWidth).toBe("wide");
    expect(JSON.parse(storage.get(BACKUP_STORAGE_KEY)!)).toEqual(local);

    state.serverSettings = { language: "ja" };
    notifyHostSettingsChanged();

    expect(snapshot().language).toBe("ja");
    expect(JSON.parse(storage.get(BACKUP_STORAGE_KEY)!)).toEqual(local);
  });

  it("does not back up the copy this browser just shared", () => {
    const storage = stubWindowWithStorage();
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const local = { ...DEFAULT_CLIENT_SETTINGS, language: "zh" };
    const { sync } = setup(local);
    sync.start();

    return sync.pushFullSnapshot().then(() => {
      state.serverSettings = local;
      notifyHostSettingsChanged();

      expect(storage.has(BACKUP_STORAGE_KEY)).toBe(false);
    });
  });

  it("sends only the changed key when the host already has settings", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = { language: "zh" };
    state.environmentId = "env-1";
    const { sync } = setup({ ...DEFAULT_CLIENT_SETTINGS, language: "zh" });
    sync.start();
    state.writes = [];

    await sync.pushPatch({ boringSidebarEnabled: true });

    expect(state.writes).toEqual([
      {
        environmentId: "env-1",
        input: { patch: { clientSettings: { boringSidebarEnabled: true } } },
      },
    ]);
  });

  it("adopts a host copy that arrives after start", () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const { sync, snapshot } = setup({ ...DEFAULT_CLIENT_SETTINGS });

    sync.start();
    expect(state.writes).toEqual([]);

    state.serverSettings = { language: "zh", chatWidth: "wide" };
    notifyHostSettingsChanged();

    expect(snapshot().language).toBe("zh");
    expect(snapshot().chatWidth).toBe("wide");
  });

  it("stops writing once the host loses its copy", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = { language: "zh" };
    state.environmentId = "env-1";
    const { sync } = setup({ ...DEFAULT_CLIENT_SETTINGS, language: "zh" });
    sync.start();

    state.serverSettings = undefined;
    notifyHostSettingsChanged();
    state.writes = [];

    await expect(sync.pushPatch({ chatWidth: "wide" })).resolves.toBe(false);
    expect(state.writes).toEqual([]);
  });

  it("does nothing without a browser, and the button reports failure", async () => {
    vi.stubGlobal("window", { desktopBridge: {} });
    state.config = { settings: {} };
    state.serverSettings = { language: "zh" };
    state.environmentId = "env-1";
    const { sync } = setup({ ...DEFAULT_CLIENT_SETTINGS });

    sync.start();

    expect(state.listeners.size).toBe(0);
    await expect(sync.pushFullSnapshot()).resolves.toBe(false);
    expect(state.writes).toEqual([]);
  });
});
