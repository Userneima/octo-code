import appCss from "../index.css?inline";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as shelfHooks from "../state/olderSettledShelf";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  IssueTrackerKind,
  type LocalApi,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { type ReactNode, useState } from "react";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { canTurnThreadIntoProject, threadMoveToProjectTargets } from "../hooks/useThreadActions";
import { I18nProvider } from "../i18n/I18nProvider";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import {
  readEnvironment,
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
} from "../state/environments";
import { projectEnvironment } from "../state/projects";
import {
  useEnvironmentScope,
  readEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import { readLocalApi } from "../localApi";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { PROJECT_FOLDER_DRAG_TYPE } from "./sidebar/SidebarProjectFolderHeader";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadActions", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: ({ children }: { children?: ReactNode }) => children ?? null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    { mode: "normal", count: 2, shift: false, picker: true },
    { mode: "boring", count: 1, shift: false, picker: false },
  ] as const)("$mode sidebar, $count projects, shift=$shift: picker=$picker", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const projects = [project("active"), project("idle")].slice(0, scenario.count);
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: currentProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.picker) {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
    }
  });
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    const initial = useComposerDraftStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.setState(initial, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });

  it("only re-renders affected thread rows when switching threads", async () => {
    // Keep visibility subscriptions fixed while counting route-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const settledThread = threads[1]!;
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(() => selection.clearSelection());
    stack.defer(() => ThreadUndo.invalidate("settle", keys[1]!));

    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === settledThread.id && settle.mock.calls.length > 0
        ? { ...settledThread, settledOverride: "settled", settledAt: settledThread.createdAt }
        : (threads.find((thread) => thread.id === ref.threadId) ?? null),
    );
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
      vi.mocked(readThreadShell).mockReset();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-0"] }),
      disableGlobalCatchBoundary: true,
    });
    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      {
        // The sidebar needs real route params for each navigation.
        router: false,
      },
    );
    const row = (index: number) =>
      page.elementLocator(screen.container.querySelector(`[data-sidebar-row="${keys[index]}"]`)!);
    const unaffectedRowRenders = () =>
      vi.mocked(useThreadRunningTerminalIds).mock.calls.filter(([ref]) => {
        return ref.threadId === threads[2]!.id || ref.threadId === threads[3]!.id;
      }).length;
    await expect.element(row(0)).toHaveAttribute("aria-current", "page");
    const beforeSwitch = unaffectedRowRenders();
    expect(beforeSwitch).toBeGreaterThan(0);

    await userEvent.click(screen.getByText("Thread 1", { exact: true }));
    await expect.element(row(1)).toHaveAttribute("aria-current", "page");
    expect(unaffectedRowRenders() - beforeSwitch, "unaffected row renders").toBe(0);

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 3", { exact: true }), { modifiers: [modifier] });
    expect(useThreadSelectionStore.getState().selectedThreadKeys).toEqual(
      new Set([keys[1], keys[3]]),
    );
    expect(router.state.location.pathname).toBe("/local/thread-1");

    await act(() => selection.clearSelection());
    await userEvent.click(row(1).getByRole("button", { name: "Settle thread", exact: true }));
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      environmentId: settledThread.environmentId,
      input: { threadId: settledThread.id },
    });
    await expect.element(row(2)).toHaveAttribute("aria-current", "page");
  });
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar thread menu", () => {
  it("tells the menu whether the keyboard opened it", async () => {
    const activeProject = project("active");
    const thread = threadShell(activeProject.id, 0);
    const threadRef = { environmentId: activeProject.environmentId, threadId: thread.id };
    const show = vi.fn().mockResolvedValue(null);
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as unknown as LocalApi);
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const row = screen.getByText("Thread 0").first();
    await expect.element(row).toBeInTheDocument();
    row.element().closest<HTMLElement>("[data-sidebar-row]")!.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show.mock.lastCall?.[2]).toBe("keyboard");
    await userEvent.click(row, { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.lastCall?.[2]).toBe("mouse");
  });
});

describe("sidebar child threads", () => {
  it("lists only children you can continue, and gives them the thread menu", async () => {
    using stack = new DisposableStack();
    // Offered for listed rows; a moved child would still nest under its parent's project.
    vi.mocked(canTurnThreadIntoProject).mockReturnValue(true);
    vi.mocked(threadMoveToProjectTargets).mockReturnValue([{ id: "other", label: "Other" }]);
    stack.defer(() => {
      vi.mocked(canTurnThreadIntoProject).mockReset();
      vi.mocked(threadMoveToProjectTargets).mockReset();
      useThreadSelectionStore.getState().clearSelection();
    });
    const activeProject = project("active");
    const parent = threadShell(activeProject.id, 0);
    const child = (id: string, title: string, creationSource: "mcp" | "provider") => {
      const shell = makeThreadFixture({
        environmentId: activeProject.environmentId,
        id: ThreadId.make(id),
        projectId: activeProject.id,
        title,
        lineage: {
          rootThreadId: parent.id,
          parentThreadId: parent.id,
          relationshipToParent: "subagent",
        },
      });
      return { ...shell, source: { ...shell.source, creationSource } };
    };
    const parentRef = { environmentId: activeProject.environmentId, threadId: parent.id };
    const show = vi.fn().mockResolvedValue(null);
    const confirm = vi.fn().mockResolvedValue(false);
    const submit = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(submit);
    stack.defer(() => {
      vi.mocked(useEnvironmentScope).mockRestore();
      vi.mocked(useOrchestrationCommand).mockRestore();
    });
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            environment: { capabilities: { threadMakeIndependent: true } },
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    stack.defer(() => {
      vi.mocked(readEnvironmentScope).mockRestore();
      vi.mocked(useServerConfigs).mockReset();
    });
    vi.mocked(readLocalApi).mockReturnValue({
      dialogs: { confirm },
      contextMenu: { show },
    } as unknown as LocalApi);
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      parent,
      child("delegated", "Delegated child", "mcp"),
      child("native", "Native child", "provider"),
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: parentRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: parentRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const line = screen.getByTestId("sidebar-child-threads-line");
    await expect.element(line).toHaveTextContent("1 subagent");
    await userEvent.click(line);
    const row = screen.getByTestId("sidebar-child-thread");
    await expect.element(row).toHaveTextContent("Delegated child");
    expect(screen.getByText("Native child").elements()).toHaveLength(0);

    await userEvent.click(row, { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const ids = (show.mock.lastCall![0] as ReadonlyArray<{ id: string }>).map((item) => item.id);
    expect(ids).toContain("archive");
    expect(ids).toContain("make-independent");
    expect(row.element().getAttribute("draggable")).toBe("true");
    const dataTransfer = new DataTransfer();
    row.element().dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
    const zone = screen.getByTestId("sidebar-independent-drop");
    await expect.element(zone).toBeVisible();
    zone
      .element()
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await expect.element(row).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    row.element().dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
    await expect.element(zone).toBeVisible();
    zone
      .element()
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    await vi.waitFor(() =>
      expect(submit).toHaveBeenCalledWith({
        environmentId: activeProject.environmentId,
        input: { threadId: "delegated" },
      }),
    );
    expect(ids).toContain("rename");
    expect(ids).not.toContain("pin");
    expect(ids).not.toContain("move-to-project");
    expect(ids).not.toContain("turn-into-project");
    expect(show.mock.lastCall?.[2]).toBe("mouse");

    row.element().focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.lastCall?.[2]).toBe("keyboard");

    // The child sits inside its parent's row; a multi-selected parent must not take its menu.
    useThreadSelectionStore.getState().toggleThread(scopedThreadKey(parentRef));
    expect(useThreadSelectionStore.getState().hasSelection()).toBe(true);
    await userEvent.click(row, { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(3));
    const childIds = (show.mock.lastCall![0] as ReadonlyArray<{ id: string }>).map(
      (item) => item.id,
    );
    expect(childIds).toContain("rename");
    expect(childIds).toContain("archive");
  });
});

describe("sidebar settled pagination", () => {
  it("retries a failed page without revealing another one", async () => {
    // Threads below `loaded` are listed; a page past them fails while `failing` is set.
    let loaded = 0;
    let failing = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => {
      const [, setVersion] = useState(0);
      if (!failing) loaded = Math.max(loaded, input.visibleCount);
      return {
        ...originalShelf(input),
        isListed: (thread) => Number(thread.id.split("-")[1]) < loaded,
        failed: input.visibleCount > loaded,
        retry: () => {
          if (input.visibleCount <= loaded) return;
          failing = false;
          setVersion((version) => version + 1);
        },
      };
    });
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const retryButton = screen.getByRole("button", {
      name: "Could not load older threads. Retry",
      exact: true,
    });
    const moreButton = screen.getByRole("button", { name: /^Show \d+ more$/ });

    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);

    failing = true;
    await act(() => (moreButton.element() as HTMLButtonElement).click());
    await expect.element(retryButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);
    await act(() => (retryButton.element() as HTMLButtonElement).click());
    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(35);
  });
});

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

/** Elements that poke out of the card, which would paint over the card next to it. */
function overflowingParts(card: HTMLElement) {
  const box = card.getBoundingClientRect();
  return [...card.querySelectorAll<HTMLElement>("*")].flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const past = Math.max(
      rect.right - box.right,
      box.left - rect.left,
      rect.bottom - box.bottom,
      box.top - rect.top,
    );
    return rect.width > 0 && rect.height > 0 && past > 0.5
      ? [`${Math.round(past)}px ${node.outerHTML.slice(0, 60)}`]
      : [];
  });
}

describe("sidebar thread card layout", () => {
  const states = ["plain", "long", "linked", "working", "pinned"] as const;
  const RUNNING_TERMINALS = ["term-1"];
  // Heights per thread state, in the order above, including the li's py-0.5.
  it.each([
    { name: "default", layout: {}, heights: [82, 82, 82, 82, 82] },
    // Heights are measured back at the 16px default, so the card must scale with its contents.
    {
      name: "default, 20px interface font",
      layout: {},
      fontSize: 20,
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "title beside the project icon",
      layout: {
        top: ["projectIcon", "title", "spacer", "time"],
        middle: ["projectName"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "everything on one line",
      layout: {
        top: [
          "projectIcon",
          "projectName",
          "title",
          "branch",
          "terminals",
          "pullRequest",
          "issues",
          "agents",
          "spacer",
          "time",
        ],
        middle: [],
        bottom: [],
        hidden: ["environment"],
      },
      heights: [40, 40, 40, 40, 40],
    },
    {
      name: "fixed height",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "agents"],
        // An older layout that kept only one line still means a fixed height.
        keep: ["bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A kept line with nothing on it still folds.
      name: "fixed height, title on top, empty middle",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
        hidden: ["projectName", "terminals", "issues"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "fixed height with only the title",
      layout: {
        top: [],
        middle: ["title"],
        bottom: [],
        hidden: [
          "projectIcon",
          "projectName",
          "branch",
          "agents",
          "environment",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
        ],
        keep: ["middle", "bottom"],
      },
      heights: [64, 64, 64, 64, 64],
    },
    {
      name: "fixed height with only agents under the title",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["branch", "terminals", "pullRequest", "issues", "time"],
        keep: ["middle", "bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // The time keeps a sparse card's last line, so that line never folds.
      name: "time on the bottom line",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["branch", "spacer", "time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // Under Fit, only the long title takes a second line; the hint stays at one line.
      name: "title wrapping onto two lines",
      layout: { middle: ["title:wrap"] },
      heights: [82, 102, 82, 82, 82],
      reserved: [82, 82, 82, 82, 82],
    },
    {
      // Same height reserves the second line on every card.
      name: "title wrapping, same height",
      layout: { middle: ["title:wrap"], keep: ["middle", "bottom"] },
      heights: [102, 102, 102, 102, 102],
    },
    {
      // On the top line hover controls narrow the title, so it reserves both lines to not jump.
      name: "title wrapping on the top line",
      layout: {
        top: ["projectIcon", "title:wrap", "time"],
        middle: [],
        bottom: ["environment:wide", "spacer", "pullRequest", "agents"],
        hidden: ["projectName"],
      },
      heights: [78, 78, 78, 78, 78],
    },
    {
      // With the time hidden, a status still shows, at the end of the top line.
      name: "time hidden",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
        hidden: ["time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A time that ends the top line sits in the status slot, even after agents fold into it.
      name: "title on top, agents folding into its line",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "agents"],
        hidden: ["projectName", "terminals", "pullRequest", "issues", "environment"],
      },
      heights: [40, 58, 58, 58, 58],
    },
    {
      name: "compact forms",
      layout: {
        top: ["projectIcon", "projectName", "branch:compact", "spacer", "time"],
        middle: ["title", "environment:compact"],
        bottom: ["terminals", "pullRequest", "issues", "spacer", "agents"],
      },
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "spacers in odd places",
      layout: {
        top: ["spacer", "spacer", "projectIcon", "time", "spacer"],
        middle: ["spacer", "title", "spacer", "agents"],
        bottom: ["spacer", "projectName", "spacer", "branch", "spacer"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "empty middle, title on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: [],
        bottom: ["title", "branch", "pullRequest", "issues", "agents"],
      },
      heights: [62, 62, 62, 62, 62],
    },
    // Threads on two machines show the environment; the long thread lives on the second one.
    {
      name: "two environments, default layout",
      layout: {},
      heights: [82, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["environment:wide", "branch", "spacer", "pullRequest", "issues", "agents"],
      },
      heights: [82, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment crowding the title's line",
      layout: {
        top: ["projectIcon", "title", "environment:wide", "spacer", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
      },
      heights: [40, 58, 58, 58, 58],
      environments: 2,
    },
  ])("$name: every card fits the height it reserves", async (row) => {
    const { layout, heights } = row;
    const environments = "environments" in row ? row.environments : 1;
    const scale = ("fontSize" in row ? row.fontSize : 16) / 16;
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${16 * scale}px`;
    stack.defer(() => {
      root.style.fontSize = previousFontSize;
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: layout });
    const shortProject = project("web");
    const longName = "a-project-name-long-enough-to-crowd-any-line-it-is-placed-on";
    const remoteId = EnvironmentId.make("remote");
    const remoteLabel = "Studio Mac mini in the back office";
    const longProject = {
      ...project("long"),
      title: longName,
      ...(environments === 2 && { environmentId: remoteId }),
    };
    const environmentId = shortProject.environmentId;
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId, label: "This Mac" },
      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const thread = (state: (typeof states)[number]) =>
      makeThreadFixture({
        environmentId: state === "long" ? longProject.environmentId : environmentId,
        id: ThreadId.make(`thread-${state}`),
        projectId: state === "long" ? longProject.id : shortProject.id,
        title:
          state === "long"
            ? "A thread title long enough that it can never fit on one sidebar line at all"
            : `Thread ${state}`,
        branch:
          state === "long"
            ? "feature/a-branch-name-long-enough-to-crowd-the-line-it-sits-on-too"
            : state === "plain"
              ? null
              : "fix/login",
        pinnedAt: state === "pinned" ? "2026-01-01T00:00:00.000Z" : null,
        ...(state === "working" && {
          runtime: {
            status: "running" as const,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        ...(state === "linked" && {
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 4242,
              url: "https://github.com/pingdotgg/t3code/pull/4242",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ],
          issues: [
            {
              tracker: IssueTrackerKind.make("github"),
              host: "github.com",
              scope: "pingdotgg/t3code",
              key: "123",
              projectId: shortProject.id,
              url: "https://github.com/pingdotgg/t3code/issues/123",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              displayKey: "#123",
              title: "Login redirect loops",
            },
          ],
        }),
      });
    vi.mocked(useThreadRunningTerminalIds).mockImplementation(({ threadId }) =>
      threadId === ThreadId.make("thread-linked") ? RUNNING_TERMINALS : [],
    );
    stack.defer(() => vi.mocked(useThreadRunningTerminalIds).mockRestore());
    // A server config is what lets rows show linked pull requests and issues.
    const serverConfig = {
      environment: { capabilities: {} },
    } as unknown as EnvironmentServerConfig;
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [environmentId, serverConfig],
        [remoteId, serverConfig],
      ]),
    );
    vi.mocked(useProjects).mockReturnValue([shortProject, longProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(states.map(thread));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: shortProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        {/* The app sidebar's width, so crowded lines have to fit it. */}
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const working = screen.getByRole("button", { name: "Working 1" });
    if (working.element().getAttribute("aria-expanded") !== "true") await userEvent.click(working);
    for (const state of states) {
      await expect.element(screen.getByText(thread(state).title).first()).toBeVisible();
    }
    if (!("hidden" in layout && layout.hidden.includes("pullRequest"))) {
      await expect.element(screen.getByRole("link", { name: /PR #4242/ })).toBeInTheDocument();
    }
    for (const [index, state] of states.entries()) {
      const item = screen.container.querySelector<HTMLElement>(
        `[data-thread-item$="thread-${state}"]`,
      )!;
      const card = item.querySelector<HTMLElement>("[data-testid=sidebar-row-card] > div")!;
      const reserved =
        Number.parseFloat(getComputedStyle(item).containIntrinsicSize.replace("auto ", "")) / scale;
      expect(Math.round(item.getBoundingClientRect().height / scale), state).toBe(heights[index]);
      expect(reserved + 4, `${state} reserved`).toBe(
        ("reserved" in row ? row.reserved : heights)[index],
      );
      expect(overflowingParts(card), state).toEqual([]);
      if ("top" in layout && layout.top.at(-1) === "time") {
        const inlineTime = card.querySelector(":scope > div:first-child > .tabular-nums");
        expect(inlineTime, `${state}: time outside the status slot`).toBeNull();
      }
      if (state === "working") {
        // The status takes the time's place: on its line, or the top line when the time is hidden.
        const timeLine =
          (["middle", "bottom"] as const).find(
            (line) =>
              line in layout && (layout as Record<string, string[]>)[line]!.includes("time"),
          ) ?? "top";
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let working: Node | null = null;
        while (working === null && walker.nextNode()) {
          if (walker.currentNode.textContent === "Working") working = walker.currentNode;
        }
        const lines = [...card.children];
        const statusLine = lines.findIndex((line) => line.contains(working));
        expect(statusLine, "working: line holding the status").toBe(
          timeLine === "top" ? 0 : timeLine === "bottom" ? lines.length - 1 : 1,
        );
      }
      // The environment shows wherever the layout places it, as on main, even with one machine.
      const resolved = resolveSidebarRowLayout(layout);
      const placesEnvironment = (["top", "middle", "bottom"] as const).some((line) =>
        resolved[line].some((token) => token.id === "environment"),
      );
      const environmentLabel = state === "long" && environments === 2 ? remoteLabel : "This Mac";
      const showsEnvironment =
        card.querySelector(`[aria-label="${environmentLabel}"]`) !== null ||
        card.textContent?.includes(environmentLabel) === true;
      expect(showsEnvironment, `${state}: environment shown`).toBe(placesEnvironment);
      const title = screen.getByText(thread(state).title, { exact: true }).first().element();
      expect(title.getBoundingClientRect().width, state).toBeGreaterThan(0);
      // Hover swaps the status label for the row's controls.
      await userEvent.hover(card);
      expect(overflowingParts(card), `${state} hovered`).toEqual([]);
    }
  });

  it("shows the running subagents badge on a Working thread with no pending background tasks", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const proj = project("t3code");
    const workingWithSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-subagents"),
      projectId: proj.id,
      title: "J: Three-Tier Telemetry Privacy Audit",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-active"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
      runningSubagentCount: 4,
    });
    const workingWithoutSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-solo"),
      projectId: proj.id,
      title: "Solo working thread",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-solo"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-solo"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
    });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      workingWithSubagents,
      workingWithoutSubagents,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const workingToggle = screen.getByRole("button", { name: /^Working\s*2$/ });
    if (workingToggle.element().getAttribute("aria-expanded") !== "true") {
      await userEvent.click(workingToggle);
    }

    await expect.element(screen.getByText(workingWithSubagents.title)).toBeVisible();
    await expect.element(screen.getByText(workingWithoutSubagents.title)).toBeVisible();

    const withBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-subagents"]',
    )!;
    const withoutBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-solo"]',
    )!;

    const badge = withBadgeRow.querySelector('[role="img"][aria-label="4 subagents running"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("4");
    expect(withoutBadgeRow.querySelector('[role="img"][aria-label*="subagent"]')).toBeNull();
  });
});

describe("sidebar project folder pinning", () => {
  it("renders pin controls left of new-thread, distinguishes pinned folders, and separates pinned from unpinned", async () => {
    await page.viewport(1024, 768);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: true,
    });

    const envId = EnvironmentId.make("local");
    const pinnedProject: Project = {
      ...project("pinned-alpha"),
      title: "Pinned Alpha",
      pinnedAt: "2026-01-01T00:00:00.000Z",
    };
    const unpinnedProject: Project = {
      ...project("unpinned-beta"),
      title: "Unpinned Beta",
      pinnedAt: null,
    };
    const threads = [threadShell(pinnedProject.id, 1), threadShell(unpinnedProject.id, 2)];
    const serverConfig = {
      environment: { capabilities: { projectOrganization: true } },
    } as unknown as EnvironmentServerConfig;
    const updateProject = vi.fn().mockResolvedValue(AsyncResult.success(undefined));

    vi.mocked(useProjects).mockReturnValue([pinnedProject, unpinnedProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[envId, serverConfig]]));
    vi.mocked(readEnvironment).mockReturnValue({
      connection: { phase: "connected" },
      serverConfig,
    } as unknown as ReturnType<typeof readEnvironment>);
    vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set([envId]));
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockImplementation((action) =>
      action === projectEnvironment.update
        ? (updateProject as never)
        : (vi.fn().mockResolvedValue(AsyncResult.success(undefined)) as never),
    );
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: envId, projectId: pinnedProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(readEnvironment).mockRestore();
      vi.mocked(useEnvironmentsWithScope).mockRestore();
      vi.mocked(readEnvironmentScope).mockRestore();
      vi.mocked(useOrchestrationCommand).mockRestore();
      vi.mocked(useHandleNewThread).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const folders = Array.from(
      screen.container.querySelectorAll<HTMLLIElement>('[data-testid="sidebar-project-folder"]'),
    );
    expect(folders).toHaveLength(2);
    const pinnedFolder = folders.find((el) => el.textContent?.includes("Pinned Alpha"))!;
    const unpinnedFolder = folders.find((el) => el.textContent?.includes("Unpinned Beta"))!;
    expect(pinnedFolder.dataset.pinned).toBe("true");
    expect(unpinnedFolder.dataset.pinned).toBeUndefined();

    const divider = screen.getByTestId("sidebar-pinned-projects-divider").element();
    expect(
      pinnedFolder.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      divider.compareDocumentPosition(unpinnedFolder) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    const pinnedUnpinButton = screen.getByRole("button", { name: "Unpin Pinned Alpha" });
    const pinnedNewThreadButton = screen.getByRole("button", {
      name: "New thread in Pinned Alpha",
    });
    expect(pinnedUnpinButton.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      pinnedNewThreadButton.element().getBoundingClientRect().left,
    );

    const pinnedFolderToggle = screen.getByRole("button", { name: /^Pinned Alpha/ });
    const pinnedExpandedBefore = pinnedFolderToggle.element().getAttribute("aria-expanded");
    await userEvent.click(pinnedUnpinButton);
    expect(updateProject).toHaveBeenCalledWith({
      environmentId: envId,
      input: { projectId: pinnedProject.id, pinned: false },
    });
    expect(pinnedFolderToggle.element().getAttribute("aria-expanded")).toBe(pinnedExpandedBefore);

    const unpinnedFolderToggle = screen.getByRole("button", { name: /^Unpinned Beta/ });
    const unpinnedExpandedBefore = unpinnedFolderToggle.element().getAttribute("aria-expanded");
    await userEvent.hover(unpinnedFolderToggle);
    const unpinnedPinButton = screen.getByRole("button", { name: "Pin Unpinned Beta" });
    const unpinnedNewThreadButton = screen.getByRole("button", {
      name: "New thread in Unpinned Beta",
    });
    expect(unpinnedPinButton.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      unpinnedNewThreadButton.element().getBoundingClientRect().left,
    );

    await userEvent.click(unpinnedPinButton);
    expect(updateProject).toHaveBeenCalledWith({
      environmentId: envId,
      input: { projectId: unpinnedProject.id, pinned: true },
    });
    expect(unpinnedFolderToggle.element().getAttribute("aria-expanded")).toBe(
      unpinnedExpandedBefore,
    );
    expect(readEnvironmentScope).toHaveBeenCalledWith(envId, AuthOrchestrationOperateScope);

    // When no projects are pinned, the pinned-projects divider disappears.
    vi.mocked(useProjects).mockReturnValue([{ ...pinnedProject, pinnedAt: null }, unpinnedProject]);
    await screen.rerender(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    expect(
      screen.container.querySelector('[data-testid="sidebar-pinned-projects-divider"]'),
    ).toBeNull();

    // When all visible projects are pinned, the divider also stays absent.
    vi.mocked(useProjects).mockReturnValue([
      pinnedProject,
      { ...unpinnedProject, pinnedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    await screen.rerender(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    expect(
      screen.container.querySelector('[data-testid="sidebar-pinned-projects-divider"]'),
    ).toBeNull();
  });

  it("reorders pinned folders from the -top-1 drop line and pin button, and clears on invalid target or leave", async () => {
    await page.viewport(1024, 768);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    const previousOrder = useUiStateStore.getState().projectOrder;
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    stack.defer(() => useUiStateStore.getState().setProjectOrder(previousOrder));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: true,
      sidebarProjectSortOrder: "manual",
    });

    const envId = EnvironmentId.make("local");
    const pinnedAlpha: Project = {
      ...project("pinned-alpha"),
      title: "Pinned Alpha",
      pinnedAt: "2026-01-01T00:00:00.000Z",
    };
    const pinnedBeta: Project = {
      ...project("pinned-beta"),
      title: "Pinned Beta",
      pinnedAt: "2026-01-02T00:00:00.000Z",
    };
    const unpinnedGamma: Project = {
      ...project("unpinned-gamma"),
      title: "Unpinned Gamma",
      pinnedAt: null,
    };
    const threads = [
      threadShell(pinnedAlpha.id, 1),
      threadShell(pinnedBeta.id, 2),
      threadShell(unpinnedGamma.id, 3),
    ];
    const serverConfig = {
      environment: { capabilities: { projectOrganization: true } },
    } as unknown as EnvironmentServerConfig;

    useUiStateStore
      .getState()
      .setProjectOrder([
        `${envId}:${pinnedAlpha.workspaceRoot}`,
        `${envId}:${pinnedBeta.workspaceRoot}`,
        `${envId}:${unpinnedGamma.workspaceRoot}`,
      ]);
    vi.mocked(useProjects).mockReturnValue([pinnedAlpha, pinnedBeta, unpinnedGamma]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[envId, serverConfig]]));
    vi.mocked(readEnvironment).mockReturnValue({
      connection: { phase: "connected" },
      serverConfig,
    } as unknown as ReturnType<typeof readEnvironment>);
    vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set([envId]));
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: envId, projectId: pinnedAlpha.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(readEnvironment).mockRestore();
      vi.mocked(useEnvironmentsWithScope).mockRestore();
      vi.mocked(readEnvironmentScope).mockRestore();
      vi.mocked(useHandleNewThread).mockRestore();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const folderKeys = () =>
      Array.from(
        screen.container.querySelectorAll<HTMLLIElement>('[data-testid="sidebar-project-folder"]'),
      ).map((el) => el.dataset.projectFolderKey);
    const folderElement = (title: string) =>
      Array.from(
        screen.container.querySelectorAll<HTMLLIElement>('[data-testid="sidebar-project-folder"]'),
      ).find((el) => el.textContent?.includes(title))!;
    const dropContainer = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-content"] > [role="presentation"]',
    )!;
    const indicator = () =>
      screen.container.querySelector('[data-testid="sidebar-project-folder-drop-indicator"]');
    const dispatchDrag = (
      target: EventTarget,
      type: "dragstart" | "dragover" | "dragleave" | "drop" | "dragend",
      dataTransfer: DataTransfer,
      init?: { clientX?: number; clientY?: number; relatedTarget?: EventTarget | null },
    ) => {
      const event = new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientX: init?.clientX ?? 0,
        clientY: init?.clientY ?? 0,
        relatedTarget: init?.relatedTarget ?? null,
      });
      target.dispatchEvent(event);
      return event;
    };

    const alphaKey = `${envId}:${pinnedAlpha.workspaceRoot}`;
    const betaKey = `${envId}:${pinnedBeta.workspaceRoot}`;
    const gammaKey = `${envId}:${unpinnedGamma.workspaceRoot}`;
    expect(folderKeys()).toEqual([alphaKey, betaKey, gammaKey]);

    // 1. Drag Beta to 4px above Alpha's top edge (where the -top-1 blue line renders) and drop.
    const dtTop = new DataTransfer();
    const betaToggle = screen.getByRole("button", { name: /^Pinned Beta/ }).element();
    const alphaRect = folderElement("Pinned Alpha").getBoundingClientRect();
    await act(async () => {
      dispatchDrag(betaToggle, "dragstart", dtTop);
    });
    expect(dtTop.types.includes(PROJECT_FOLDER_DRAG_TYPE)).toBe(true);
    let topDragOver!: DragEvent;
    await act(async () => {
      topDragOver = dispatchDrag(dropContainer, "dragover", dtTop, {
        clientX: alphaRect.left + 24,
        clientY: alphaRect.top - 4,
      });
    });
    expect(topDragOver.defaultPrevented).toBe(true);
    expect(indicator()).not.toBeNull();
    await act(async () => {
      dispatchDrag(dropContainer, "drop", dtTop, {
        clientX: alphaRect.left + 24,
        clientY: alphaRect.top - 4,
      });
    });
    await vi.waitFor(() => {
      expect(folderKeys()).toEqual([betaKey, alphaKey, gammaKey]);
    });
    expect(indicator()).toBeNull();

    // 2. Drag Alpha onto Beta's right-side Unpin button (sibling overlay over header) and drop.
    const dtPin = new DataTransfer();
    const alphaToggle = screen.getByRole("button", { name: /^Pinned Alpha/ }).element();
    const betaUnpinButton = screen.getByRole("button", { name: "Unpin Pinned Beta" }).element();
    const pinRect = betaUnpinButton.getBoundingClientRect();
    await act(async () => {
      dispatchDrag(alphaToggle, "dragstart", dtPin);
    });
    let pinDragOver!: DragEvent;
    await act(async () => {
      pinDragOver = dispatchDrag(betaUnpinButton, "dragover", dtPin, {
        clientX: pinRect.left + pinRect.width / 2,
        clientY: pinRect.top + pinRect.height / 2,
      });
    });
    expect(pinDragOver.defaultPrevented).toBe(true);
    expect(indicator()).not.toBeNull();
    await act(async () => {
      dispatchDrag(betaUnpinButton, "drop", dtPin, {
        clientX: pinRect.left + pinRect.width / 2,
        clientY: pinRect.top + pinRect.height / 2,
      });
    });
    await vi.waitFor(() => {
      expect(folderKeys()).toEqual([alphaKey, betaKey, gammaKey]);
    });

    // 3. Moving onto an unpinned folder or leaving the container clears the line and refuses drop.
    const dtInvalid = new DataTransfer();
    const betaToggleAgain = screen.getByRole("button", { name: /^Pinned Beta/ }).element();
    const alphaRectAgain = folderElement("Pinned Alpha").getBoundingClientRect();
    const gammaRect = folderElement("Unpinned Gamma").getBoundingClientRect();
    await act(async () => {
      dispatchDrag(betaToggleAgain, "dragstart", dtInvalid);
      dispatchDrag(dropContainer, "dragover", dtInvalid, {
        clientX: alphaRectAgain.left + 24,
        clientY: alphaRectAgain.top + 10,
      });
    });
    expect(indicator()).not.toBeNull();

    let gammaDragOver!: DragEvent;
    await act(async () => {
      gammaDragOver = dispatchDrag(dropContainer, "dragover", dtInvalid, {
        clientX: gammaRect.left + 24,
        clientY: gammaRect.top + 10,
      });
    });
    expect(gammaDragOver.defaultPrevented).toBe(false);
    expect(indicator()).toBeNull();

    // Restore indicator over Alpha, then leave container to document.body.
    await act(async () => {
      dispatchDrag(dropContainer, "dragover", dtInvalid, {
        clientX: alphaRectAgain.left + 24,
        clientY: alphaRectAgain.top + 10,
      });
    });
    expect(indicator()).not.toBeNull();
    await act(async () => {
      dispatchDrag(dropContainer, "dragleave", dtInvalid, {
        relatedTarget: document.body,
      });
    });
    expect(indicator()).toBeNull();
    await act(async () => {
      dispatchDrag(betaToggleAgain, "dragend", dtInvalid);
    });
  });
});

describe("sidebar named thread groups", () => {
  it("creates, collapses, expands, renames, and ungroups a thread group within a project folder", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    const previousGroups = useUiStateStore.getState().threadGroups;
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    stack.defer(() => {
      vi.mocked(useEnvironmentScope).mockRestore();
    });
    const previousCollapsed = useUiStateStore.getState().collapsedThreadGroupIds;
    stack.defer(() => {
      __setClientSettingsForTests(previousSettings);
      useUiStateStore.getState().setThreadGroups(previousGroups);
      for (const id of previousCollapsed) {
        useUiStateStore.getState().setThreadGroupCollapsed(id, true);
      }
      useThreadSelectionStore.getState().clearSelection();
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(readLocalApi).mockRestore();
    });
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    useUiStateStore.getState().setThreadGroups([]);
    useThreadSelectionStore.getState().clearSelection();

    const activeProject = project("alpha");
    const threads = [
      threadShell(activeProject.id, 0),
      threadShell(activeProject.id, 1),
      threadShell(activeProject.id, 2),
    ];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    const showMenu = vi.fn<LocalApi["contextMenu"]["show"]>().mockResolvedValue("rename");
    vi.mocked(readLocalApi).mockReturnValue({
      contextMenu: { show: showMenu },
    } as unknown as LocalApi);
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([activeProject.environmentId]);
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockRestore();
    });
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 1", { exact: true }), { modifiers: [modifier] });
    await expect
      .element(
        page.elementLocator(
          screen.container.querySelector('[data-testid="sidebar-thread-selection-bar"]')!,
        ),
      )
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Set group…" }));
    await userEvent.type(
      page.getByRole("textbox", { name: "Thread group name" }),
      "Sprint A{Enter}",
    );

    await vi.waitFor(() => {
      const header = screen.container.querySelector('[data-testid="sidebar-thread-group"]');
      expect(header?.textContent).toContain("Sprint A");
    });
    expect(useThreadSelectionStore.getState().selectedThreadKeys.size).toBe(0);
    expect(
      screen.container.querySelector('[data-testid="sidebar-thread-selection-bar"]'),
    ).toBeNull();

    // Collapsing keeps the open route thread (Thread 0) visible and hides Thread 1.
    const groupHeaderButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-thread-group"] button',
    )!;
    await userEvent.click(page.elementLocator(groupHeaderButton));
    await vi.waitFor(() => {
      expect(groupHeaderButton.getAttribute("aria-expanded")).toBe("false");
      expect(screen.container.textContent).toContain("Thread 0");
      expect(screen.container.textContent).not.toContain("Thread 1");
      expect(groupHeaderButton.textContent).toContain("2");
    });

    await userEvent.click(page.elementLocator(groupHeaderButton));
    await vi.waitFor(() => expect(screen.container.textContent).toContain("Thread 1"));
    await userEvent.click(page.elementLocator(groupHeaderButton));
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain("Thread 1"));

    // A collapsed group has no member row to aim at. Dropping on its title
    // adds the thread and expands the group just like the context menu.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    );
    const source = screen.getByText("Thread 2", { exact: true }).element();
    const from = source.getBoundingClientRect();
    const to = groupHeaderButton.getBoundingClientRect();

    const pointer = (type: string, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: to.left + 40,
        clientY: y,
      });
    await act(() => {
      source.dispatchEvent(pointer("pointerdown", from.y + 10));
      document.dispatchEvent(pointer("pointermove", from.y + 20));
    });
    await act(() => document.dispatchEvent(pointer("pointermove", to.y + to.height / 2)));
    await act(() => document.dispatchEvent(pointer("pointerup", to.y + to.height / 2)));
    await vi.waitFor(() => {
      expect(groupHeaderButton.getAttribute("aria-expanded")).toBe("true");
      expect(screen.container.textContent).toContain("Thread 1");
      expect(useUiStateStore.getState().threadGroups[0]?.threadKeys).toContain(
        scopedThreadKey(scopeThreadRef(activeProject.environmentId, threads[2]!.id)),
      );
    });

    // Rename through header context menu.
    showMenu.mockResolvedValueOnce("rename");
    await act(async () => {
      groupHeaderButton.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        }),
      );
    });
    const renameInput = page.getByRole("textbox", { name: "Thread group name" });
    await userEvent.clear(renameInput);
    await userEvent.type(renameInput, "Renamed Group{Enter}");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-testid="sidebar-thread-group"]')?.textContent,
      ).toContain("Renamed Group");
    });

    // Ungroup keeps every thread in the project folder.
    showMenu.mockResolvedValueOnce("delete");
    await act(async () => {
      groupHeaderButton.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        }),
      );
    });
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-testid="sidebar-thread-group"]')).toBeNull();
    });
    expect(screen.container.textContent).toContain("Thread 0");
    expect(screen.container.textContent).toContain("Thread 1");
    expect(screen.container.textContent).toContain("Thread 2");
  });

  it("creates a top-level cross-project thread group from the multi-select context menu and removes members", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    const previousGroups = useUiStateStore.getState().threadGroups;
    stack.defer(() => {
      __setClientSettingsForTests(previousSettings);
      useUiStateStore.getState().setThreadGroups(previousGroups);
      useThreadSelectionStore.getState().clearSelection();
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(readLocalApi).mockRestore();
    });
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    useUiStateStore.getState().setThreadGroups([]);
    useThreadSelectionStore.getState().clearSelection();

    const projectA = project("alpha");
    const projectB = project("beta");
    const threadA = threadShell(projectA.id, 0);
    const threadB = threadShell(projectB.id, 1);
    const threadC = threadShell(projectB.id, 2);
    const showMenu = vi.fn<LocalApi["contextMenu"]["show"]>().mockResolvedValue("thread-group:new");
    vi.mocked(readLocalApi).mockReturnValue({
      contextMenu: { show: showMenu },
    } as unknown as LocalApi);
    vi.mocked(useProjects).mockReturnValue([projectA, projectB]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadA, threadB, threadC]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useServerConfigs).mockReturnValue(new Map());

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
      { router: "/" },
    );

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 0", { exact: true }), { modifiers: [modifier] });
    await userEvent.click(screen.getByText("Thread 1", { exact: true }), { modifiers: [modifier] });

    const row1 = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${scopedThreadKey(scopeThreadRef(threadB.environmentId, threadB.id))}"]`,
    )!;
    await act(async () => {
      row1.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        }),
      );
    });
    await userEvent.type(
      page.getByRole("textbox", { name: "Thread group name" }),
      "Cross Group{Enter}",
    );

    await vi.waitFor(() => {
      const topGroup = screen.container.querySelector('[data-testid="sidebar-thread-group-top"]');
      const firstFolder = screen.container.querySelector('[data-testid="sidebar-project-folder"]');
      expect(topGroup?.textContent).toContain("Cross Group");
      expect(
        Boolean(
          topGroup &&
          firstFolder &&
          topGroup.compareDocumentPosition(firstFolder) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ).toBe(true);
    });

    // Select both again and remove them from the group via context menu.
    const row0 = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${scopedThreadKey(scopeThreadRef(threadA.environmentId, threadA.id))}"]`,
    )!;
    const row1Again = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${scopedThreadKey(scopeThreadRef(threadB.environmentId, threadB.id))}"]`,
    )!;
    await userEvent.click(page.elementLocator(row0), { modifiers: [modifier] });
    await userEvent.click(page.elementLocator(row1Again), { modifiers: [modifier] });
    showMenu.mockResolvedValueOnce("thread-group:remove");
    await act(async () => {
      row1Again.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        }),
      );
    });
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-testid="sidebar-thread-group-top"]')).toBeNull();
    });
  });
});
