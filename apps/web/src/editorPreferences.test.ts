import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { assert, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  allowed: new Set<string>(),
  run: vi.fn(),
  getPreference: vi.fn(),
  setPreference: vi.fn(),
  toast: vi.fn(),
  lookup: vi.fn(),
}));

vi.mock("react", () => ({ useCallback: (callback: unknown) => callback }));
vi.mock("./state/shell", () => ({ shellEnvironment: { openInEditor: "openInEditor" } }));
vi.mock("./state/use-atom-command", () => ({ useAtomCommand: () => state.run }));
vi.mock("./state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.lookup }));
vi.mock("./state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.allowed.has(environmentId),
}));
vi.mock("./components/ui/toast", () => ({ toastManager: { add: state.toast } }));
vi.mock("./hooks/useLocalStorage", () => ({
  getLocalStorageItem: state.getPreference,
  setLocalStorageItem: state.setPreference,
  useLocalStorage: vi.fn(),
}));

import { useOpenInPreferredEditor } from "./editorPreferences";

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");

beforeEach(() => {
  state.allowed.clear();
  state.run.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.getPreference.mockReset().mockReturnValue(null);
  state.setPreference.mockReset();
  state.toast.mockReset();
  state.lookup
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ vaultPath: null, isDirectory: false }));
});

it("does not use another environment's grant or change preferences when denied", async () => {
  state.allowed.add(primary);
  const open = useOpenInPreferredEditor(secondary, ["vscode"]);
  const result = await open("/work/readme.md");
  assert(result._tag === "Failure");
  const error = Cause.squash(result.cause);
  expect(error).toBeInstanceOf(EnvironmentAuthorizationError);
  expect(error).toMatchObject({ requiredScope: AuthOrchestrationOperateScope });
  expect(state.run).not.toHaveBeenCalled();
  expect(state.getPreference).not.toHaveBeenCalled();
  expect(state.setPreference).not.toHaveBeenCalled();
});

it("checks revocation and regrant when a retained editor callback is invoked", async () => {
  state.allowed.add(secondary);
  const open = useOpenInPreferredEditor(secondary, ["vscode"]);
  state.allowed.delete(secondary);
  expect((await open("/work/readme.md:5"))._tag).toBe("Failure");
  expect(state.run).not.toHaveBeenCalled();

  state.allowed.add(secondary);
  expect(await open("/work/readme.md:5")).toMatchObject({ _tag: "Success", value: "vscode" });
  expect(state.run).toHaveBeenCalledExactlyOnceWith({
    environmentId: secondary,
    input: { cwd: "/work/readme.md:5", editor: "vscode" },
  });
  expect(state.setPreference).toHaveBeenCalledTimes(1);
});

it.each(["read", "write"] as const)(
  "opens an available editor when its preference %s fails",
  async (operation) => {
    state.allowed.add(secondary);
    const preference = operation === "read" ? state.getPreference : state.setPreference;
    preference.mockImplementationOnce(() => {
      throw new Error("Preference storage unavailable");
    });
    using _warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const open = useOpenInPreferredEditor(secondary, ["vscode"]);
    await expect(open("/work/readme.md:5")).resolves.toMatchObject({
      _tag: "Success",
      value: "vscode",
    });
    expect(state.run).toHaveBeenCalledExactlyOnceWith({
      environmentId: secondary,
      input: { cwd: "/work/readme.md:5", editor: "vscode" },
    });
  },
);

it.each([
  ["file:///work/read%20me.md", "/work/read me.md", {}],
  [
    "file://foreign/share/read%20me.md:12#L5",
    String.raw`\\foreign\share\read me.md:12`,
    { line: 5 },
  ],
  ["file:///work/report.txt:12", "/work/report.txt:12", {}],
  ["file:///work/report.txt:12#L5C3", "/work/report.txt:12", { line: 5, column: 3 }],
])(
  "sends a plain exact path for %s to compatible and older servers",
  async (uri, cwd, position) => {
    state.allowed.add(secondary);
    const open = useOpenInPreferredEditor(secondary, ["vscode"]);
    await open(uri);
    expect(state.run).toHaveBeenCalledExactlyOnceWith({
      environmentId: secondary,
      input: { cwd, position, editor: "vscode" },
    });
  },
);

it("keeps the file manager as the default over Obsidian when no editor was chosen", async () => {
  state.allowed.add(primary);
  const open = useOpenInPreferredEditor(primary, ["obsidian", "file-manager"]);
  await open("/work/notes");
  expect(state.run.mock.calls[0]?.[0]).toMatchObject({ input: { editor: "file-manager" } });
});

function openWithObsidianPreferred() {
  state.allowed.add(primary);
  state.getPreference.mockReturnValue("obsidian");
  return useOpenInPreferredEditor(primary, ["file-manager", "obsidian"]);
}

function toastDescriptions() {
  return state.toast.mock.calls.map(([toast]) => [toast.title, toast.description]);
}

it("opens a file outside every Obsidian vault in T3 Code when the caller can show it", async () => {
  const open = openWithObsidianPreferred();
  const openInT3 = vi.fn(() => true);
  expect(await open("/repo/fork/todo.md:12", { openInT3 })).toMatchObject({ _tag: "Success" });
  expect(state.lookup).toHaveBeenCalledWith({
    environmentId: primary,
    input: { path: "/repo/fork/todo.md" },
  });
  expect(openInT3).toHaveBeenCalledExactlyOnceWith("/repo/fork/todo.md");
  expect(state.run).not.toHaveBeenCalled();
  expect(toastDescriptions()).toEqual([
    ["Not in any Obsidian vault", "Opened in T3 Code instead."],
  ]);
});

it.each([
  ["a file T3 Code cannot show", false, (): boolean => false, { reveal: true }],
  ["a file with no T3 Code surface", false, undefined, { reveal: true }],
  ["a folder", true, (): boolean => true, {}],
] as const)(
  "shows %s outside every Obsidian vault in Finder, never through the default app",
  async (_name, isDirectory, openInT3, reveal) => {
    state.lookup.mockResolvedValue(AsyncResult.success({ vaultPath: null, isDirectory }));
    const open = openWithObsidianPreferred();
    await open("/repo/fork/todo.md:12", openInT3 ? { openInT3 } : undefined);
    expect(state.run).toHaveBeenCalledExactlyOnceWith({
      environmentId: primary,
      input: { cwd: "/repo/fork/todo.md", editor: "file-manager", ...reveal },
    });
    expect(toastDescriptions()).toEqual([
      ["Not in any Obsidian vault", "Shown in Finder instead."],
    ]);
  },
);

it("opens files inside a vault in Obsidian without a notice", async () => {
  state.lookup.mockResolvedValue(AsyncResult.success({ vaultPath: "/notes", isDirectory: false }));
  state.run.mockResolvedValue(AsyncResult.success({ editor: "obsidian" }));
  const open = openWithObsidianPreferred();
  const openInT3 = vi.fn(() => true);
  await open("/notes/today.md", { openInT3 });
  expect(state.run.mock.calls[0]?.[0]).toMatchObject({
    input: { cwd: "/notes/today.md", editor: "obsidian" },
  });
  expect(openInT3).not.toHaveBeenCalled();
  expect(state.toast).not.toHaveBeenCalled();
});

it.each([
  [{ editor: "file-manager" }, 1],
  [{ editor: "obsidian" }, 0],
  [undefined, 0],
] as const)(
  "reports the server's own Finder fallback when the vault lookup failed (%o)",
  async (opened, toasts) => {
    state.lookup.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("offline"))));
    state.run.mockResolvedValue(AsyncResult.success(opened));
    const open = openWithObsidianPreferred();
    expect(await open("/repo/fork/todo.md")).toMatchObject({ _tag: "Success", value: "obsidian" });
    expect(state.run.mock.calls[0]?.[0]).toMatchObject({ input: { editor: "obsidian" } });
    expect(state.toast).toHaveBeenCalledTimes(toasts);
  },
);
