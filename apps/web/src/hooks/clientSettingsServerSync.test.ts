import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createClientSettingsServerSync } from "./clientSettingsServerSync";

const state = vi.hoisted(() => ({
  config: null as unknown,
  serverSettings: undefined as unknown,
  environmentId: null as string | null,
  listeners: new Set<() => void>(),
  writes: [] as Array<{ environmentId: string; input: unknown }>,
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
    return { _tag: "Success" };
  },
}));
vi.mock("~/clientPersistenceStorage", () => ({ writeBrowserClientSettings: () => {} }));

function setup(local: ClientSettings) {
  let snapshot = local;
  const sync = createClientSettingsServerSync({
    getSnapshot: () => snapshot,
    replaceSnapshot: (next) => {
      snapshot = next;
    },
  });
  return { sync, snapshot: () => snapshot };
}

beforeEach(() => {
  state.listeners.clear();
  state.writes = [];
  state.config = null;
  state.serverSettings = undefined;
  state.environmentId = null;
  vi.unstubAllGlobals();
});

describe("browser client settings sync", () => {
  it("keeps a configured browser's settings and seeds the host when the host has none", () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const local = { ...DEFAULT_CLIENT_SETTINGS, language: "zh" };
    const { sync, snapshot } = setup(local);

    sync.start();

    expect(snapshot()).toEqual(local);
    expect(state.writes).toEqual([
      { environmentId: "env-1", input: { patch: { clientSettings: local } } },
    ]);
  });

  it("leaves a fresh browser's defaults alone so they cannot overwrite someone else's setup", () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = "env-1";
    const { sync } = setup({ ...DEFAULT_CLIENT_SETTINGS });

    sync.start();

    expect(state.writes).toEqual([]);
  });

  it("adopts the host's copy, including one that arrives after start", () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = { language: "zh", chatWidth: "wide" };
    state.environmentId = "env-1";
    const { sync, snapshot } = setup({ ...DEFAULT_CLIENT_SETTINGS });

    sync.start();
    expect(snapshot().language).toBe("zh");
    expect(snapshot().chatWidth).toBe("wide");

    state.serverSettings = { language: "en" };
    for (const listener of state.listeners) listener();
    expect(snapshot().language).toBe("en");
  });

  it("sends a UI change to the host for the other browsers", async () => {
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

  it("carries the whole local copy on the first write when the host has none", async () => {
    vi.stubGlobal("window", {});
    state.config = { settings: {} };
    state.serverSettings = undefined;
    state.environmentId = null;
    const local = { ...DEFAULT_CLIENT_SETTINGS, language: "zh", boringSidebarEnabled: true };
    const { sync } = setup(local);
    sync.start();
    state.environmentId = "env-1";

    await sync.pushPatch({ chatWidth: "wide" });

    expect(state.writes).toEqual([
      {
        environmentId: "env-1",
        input: { patch: { clientSettings: { ...local } } },
      },
    ]);
  });

  it("does nothing without a browser (desktop keeps its own copy)", () => {
    vi.stubGlobal("window", { desktopBridge: {} });
    state.config = { settings: {} };
    state.serverSettings = { language: "zh" };
    state.environmentId = "env-1";
    const { sync } = setup({ ...DEFAULT_CLIENT_SETTINGS });

    sync.start();

    expect(state.listeners.size).toBe(0);
  });
});
