import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type LocalApi,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import appCss from "../index.css?inline";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { readLocalApi } from "../localApi";
import {
  readEnvironmentServerConfigLoaded,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { threadEnvironment } from "../state/threads";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadActions", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: ({ children }: { children?: ReactNode }) => children ?? null,
  SidebarChromeFooter: () => null,
}));

const environmentId = EnvironmentId.make("local");

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function pointer(
  type: string,
  x: number,
  y: number,
  pointerType: "touch" | "mouse",
  pointerId = 1,
) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId,
    isPrimary: pointerId === 1,
    pointerType,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });
}

type CommandMock = ReturnType<typeof vi.fn>;

function mockCommands() {
  const byCommand = new Map<object, CommandMock>();
  const forCommand = (command: object): CommandMock => {
    const existing = byCommand.get(command);
    if (existing !== undefined) return existing;
    const mock = vi.fn().mockResolvedValue({ _tag: "Success", value: undefined });
    byCommand.set(command, mock);
    return mock;
  };
  vi.mocked(useOrchestrationCommand).mockImplementation(((command: object) =>
    forCommand(command)) as never);
  return forCommand;
}

function setup() {
  const activeProject = project("swipe");
  const thread: EnvironmentThreadShell = makeThreadFixture({
    environmentId,
    id: ThreadId.make("thread-0"),
    projectId: activeProject.id,
    title: "Swipe me",
  });
  const threadRef: ScopedThreadRef = { environmentId, threadId: thread.id };
  const commandFor = mockCommands();
  const settleThread = commandFor(threadEnvironment.settle);
  const unsettleThread = commandFor(threadEnvironment.unsettle);
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([[environmentId, {} as EnvironmentServerConfig]]),
  );
  vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentScopeDenied).mockReturnValue(false);
  vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId, projectId: activeProject.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: threadRef,
  });
  return { settleThread, unsettleThread, thread };
}

function setupChild(running = false) {
  const activeProject = project("swipe");
  const parent: EnvironmentThreadShell = makeThreadFixture({
    environmentId,
    id: ThreadId.make("parent-0"),
    projectId: activeProject.id,
    title: "Parent thread",
  });
  const childShell: EnvironmentThreadShell = makeThreadFixture({
    environmentId,
    id: ThreadId.make("child-0"),
    projectId: activeProject.id,
    title: "Child thread",
    lineage: {
      rootThreadId: parent.id,
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    },
  });
  const child: EnvironmentThreadShell = {
    ...childShell,
    source: { ...childShell.source, creationSource: "mcp" },
    ...(running
      ? {
          runtime: {
            status: "running",
            threadId: childShell.id,
            providerName: "codex",
            runtimeMode: "local",
            activeTurnId: null,
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          } as unknown as NonNullable<EnvironmentThreadShell["runtime"]>,
        }
      : {}),
  };
  const parentRef: ScopedThreadRef = { environmentId, threadId: parent.id };
  const confirmArchive = vi.fn().mockResolvedValue({ _tag: "Success", value: false });
  vi.mocked(readLocalApi).mockReturnValue({
    dialogs: { confirm: confirmArchive },
  } as unknown as LocalApi);
  mockCommands();
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([parent, child]);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([[environmentId, {} as EnvironmentServerConfig]]),
  );
  vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentScopeDenied).mockReturnValue(false);
  vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: parentRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId, projectId: activeProject.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: parentRef,
  });
  return { confirmArchive, childTitle: child.title };
}

function railOf(row: HTMLElement) {
  return row.parentElement?.querySelector('[data-testid="sidebar-swipe-actions"]') ?? null;
}

function childBoundsOf(row: HTMLElement) {
  const li = row.parentElement;
  const bounds = (li ?? row).getBoundingClientRect();
  return { startX: bounds.right - 120, y: bounds.top + bounds.height / 2 };
}

function confirmArchiveSettings(): Disposable {
  const previous = getClientSettings();
  __setClientSettingsForTests({ ...previous, confirmThreadArchive: true });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
}

function appStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

async function revealChildRow(screen: Awaited<ReturnType<typeof renderSidebar>>) {
  const line = screen.getByTestId("sidebar-child-threads-line");
  if (line.element().getAttribute("aria-expanded") !== "true") await userEvent.click(line);
  await expect.element(screen.getByTestId("sidebar-child-thread")).toBeInTheDocument();
  const element = screen.getByTestId("sidebar-child-thread").element();
  if (!(element instanceof HTMLElement)) throw new Error("the child row is not an HTMLElement");
  return element;
}

async function waitForSwipeOpen(row: HTMLElement) {
  await vi.waitFor(() => expect(railOf(row)?.getAttribute("data-open")).toBe("true"));
  // The buttons only take clicks once the row's translate transition has settled.
  const li = row.parentElement ?? row;
  const openRight = li.getBoundingClientRect().right - 76;
  await vi.waitFor(() =>
    expect(Math.round(row.getBoundingClientRect().right)).toBe(Math.round(openRight)),
  );
}

function sidebarTree() {
  return (
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>
  );
}

async function renderSidebar(width = 320) {
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  const screen = await render(sidebarTree(), { container });
  return screen;
}

function rowBounds(screen: Awaited<ReturnType<typeof renderSidebar>>) {
  const row = screen.getByTestId("sidebar-row-card").element();
  const bounds = row.getBoundingClientRect();
  return {
    row,
    startX: bounds.right - 24,
    y: bounds.top + bounds.height / 2,
  };
}

describe("sidebar touch swipe", () => {
  it("reveals the action buttons after a partial swipe left", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 24, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 90, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 90, y, "touch"));
    });

    const rail = screen.getByTestId("sidebar-swipe-actions");
    await expect.element(rail).toHaveAttribute("data-open", "true");
    const settleButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-swipe-actions"] button[aria-label="Settle thread"]',
    );
    if (settleButton === null) throw new Error("the swiped row did not reveal a Settle button");
    await userEvent.click(settleButton);
    await vi.waitFor(() => expect(settleThread).toHaveBeenCalledOnce());
  });

  it("resets the open snooze menu when the row closes", async () => {
    const { thread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 24, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 120, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 120, y, "touch"));
    });
    await expect
      .element(screen.getByTestId("sidebar-swipe-actions"))
      .toHaveAttribute("data-open", "true");

    const snoozeButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-swipe-actions"] button[aria-label="Snooze thread"]',
    );
    if (snoozeButton === null) throw new Error("the row did not reveal a Snooze button");
    await userEvent.click(snoozeButton);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="menu-popup"]')).not.toBeNull(),
    );

    // Snooze stops being offered, so the menu button unmounts while the menu is open.
    vi.mocked(useQuietThreadShells).mockReturnValue([{ ...thread, hasPendingApprovals: true }]);
    await screen.rerender(sidebarTree());

    await vi.waitFor(() => expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull());
    expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(0);

    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    await screen.rerender(sidebarTree());
    const reopened = rowBounds(screen);
    await act(() => {
      reopened.row.dispatchEvent(pointer("pointerdown", reopened.startX, reopened.y, "touch"));
      document.dispatchEvent(pointer("pointermove", reopened.startX - 24, reopened.y, "touch"));
      document.dispatchEvent(pointer("pointermove", reopened.startX - 120, reopened.y, "touch"));
      document.dispatchEvent(pointer("pointerup", reopened.startX - 120, reopened.y, "touch"));
    });
    await expect
      .element(screen.getByTestId("sidebar-swipe-actions"))
      .toHaveAttribute("data-open", "true");
    expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull();
  });

  it("settles the thread when the swipe passes the full distance", async () => {
    const { settleThread, unsettleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 60, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 240, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 240, y, "touch"));
    });

    await vi.waitFor(() =>
      expect(settleThread).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        input: { threadId: ThreadId.make("thread-0") },
      }),
    );
    expect(unsettleThread).not.toHaveBeenCalled();
    expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(0);
  });

  it("closes on a sidebar scroll but not on an unrelated scroll", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 24, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 90, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 90, y, "touch"));
    });
    await expect
      .element(screen.getByTestId("sidebar-swipe-actions"))
      .toHaveAttribute("data-open", "true");

    const unrelated = document.createElement("div");
    document.body.append(unrelated);
    await act(() => unrelated.dispatchEvent(new Event("scroll")));
    expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(1);
    unrelated.remove();

    const list = row.closest("ul") ?? row.parentElement;
    if (list === null) throw new Error("the row is not inside a list");
    await act(() => list.dispatchEvent(new Event("scroll")));
    await vi.waitFor(() =>
      expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(0),
    );
    expect(settleThread).not.toHaveBeenCalled();
  });

  it("revealing both buttons on a 256px sidebar does not settle", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar(256);
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 60, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 160, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 160, y, "touch"));
    });

    await expect
      .element(screen.getByTestId("sidebar-swipe-actions"))
      .toHaveAttribute("data-open", "true");
    expect(settleThread).not.toHaveBeenCalled();
  });

  it("leaves the row alone when the gesture is mostly vertical", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 4, y + 30, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 6, y + 70, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 6, y + 70, "touch"));
    });

    expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(0);
    expect(settleThread).not.toHaveBeenCalled();
  });

  it("swipes again after a vertical gesture on the same row", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 4, y + 30, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 6, y + 70, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 6, y + 70, "touch"));
    });

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 24, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 90, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 90, y, "touch"));
    });

    await expect
      .element(screen.getByTestId("sidebar-swipe-actions"))
      .toHaveAttribute("data-open", "true");
    expect(settleThread).not.toHaveBeenCalled();
  });

  it("ignores a second finger's pointerup", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 24, y, "touch"));
      // A second finger lifted far left would read as a full swipe if it were accepted.
      document.dispatchEvent(pointer("pointerup", startX - 240, y, "touch", 2));
      document.dispatchEvent(pointer("pointerup", startX - 24, y, "touch"));
    });

    expect(settleThread).not.toHaveBeenCalled();
    expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(0);
  });

  it("does not swipe on a mouse drag", async () => {
    const { settleThread } = setup();
    await using screen = await renderSidebar();
    const { row, startX, y } = rowBounds(screen);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "mouse"));
      document.dispatchEvent(pointer("pointermove", startX - 90, y, "mouse"));
      document.dispatchEvent(pointer("pointerup", startX - 90, y, "mouse"));
    });

    expect(screen.getByTestId("sidebar-swipe-actions").elements()).toHaveLength(0);
    expect(settleThread).not.toHaveBeenCalled();
  });
});

describe("sidebar child thread touch swipe", () => {
  it("reveals the Archive button after a partial swipe", async () => {
    using _style = appStyles();
    using _settings = confirmArchiveSettings();
    const { confirmArchive, childTitle } = setupChild();
    await using screen = await renderSidebar();
    const row = await revealChildRow(screen);
    const { startX, y } = childBoundsOf(row);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 20, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 70, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 70, y, "touch"));
    });

    await waitForSwipeOpen(row);
    const archiveButton = railOf(row)?.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive thread"]',
    );
    if (archiveButton === null || archiveButton === undefined) {
      throw new Error("the swiped child row did not reveal an Archive button");
    }
    expect(archiveButton.disabled).toBe(false);
    await userEvent.click(archiveButton);
    await vi.waitFor(() =>
      expect(confirmArchive).toHaveBeenCalledWith(`Archive thread "${childTitle}"?`),
    );
  });

  it("archives on a full swipe", async () => {
    using _style = appStyles();
    using _settings = confirmArchiveSettings();
    const { confirmArchive, childTitle } = setupChild();
    await using screen = await renderSidebar();
    const row = await revealChildRow(screen);
    const { startX, y } = childBoundsOf(row);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", startX, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 60, y, "touch"));
      document.dispatchEvent(pointer("pointermove", startX - 190, y, "touch"));
      document.dispatchEvent(pointer("pointerup", startX - 190, y, "touch"));
    });

    await vi.waitFor(() =>
      expect(confirmArchive).toHaveBeenCalledWith(`Archive thread "${childTitle}"?`),
    );
    expect(railOf(row)).toBeNull();
  });

  it("shows Archive disabled and does nothing while the thread runs", async () => {
    using _style = appStyles();
    using _settings = confirmArchiveSettings();
    const { confirmArchive } = setupChild(true);
    await using screen = await renderSidebar();
    const row = await revealChildRow(screen);
    const opened = childBoundsOf(row);

    await act(() => {
      row.dispatchEvent(pointer("pointerdown", opened.startX, opened.y, "touch"));
      document.dispatchEvent(pointer("pointermove", opened.startX - 20, opened.y, "touch"));
      document.dispatchEvent(pointer("pointermove", opened.startX - 70, opened.y, "touch"));
      document.dispatchEvent(pointer("pointerup", opened.startX - 70, opened.y, "touch"));
    });

    await waitForSwipeOpen(row);
    const archiveButton = railOf(row)?.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive thread"]',
    );
    expect(archiveButton?.disabled).toBe(true);

    const full = childBoundsOf(row);
    await act(() => {
      row.dispatchEvent(pointer("pointerdown", full.startX, full.y, "touch"));
      document.dispatchEvent(pointer("pointermove", full.startX - 60, full.y, "touch"));
      document.dispatchEvent(pointer("pointermove", full.startX - 190, full.y, "touch"));
      document.dispatchEvent(pointer("pointerup", full.startX - 190, full.y, "touch"));
    });

    await vi.waitFor(() => expect(railOf(row)).toBeNull());
    expect(confirmArchive).not.toHaveBeenCalled();
  });
});
