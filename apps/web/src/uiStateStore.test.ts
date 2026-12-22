import { ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  markThreadUnread,
  markThreadVisited,
  parsePersistedState,
  PERSISTED_STATE_KEY,
  type PersistedUiState,
  persistState,
  reorderProjects,
  setFolderArranged,
  setThreadChildrenExpanded,
  createProjectGroup,
  deleteProjectGroup,
  moveProjectToGroup,
  renameProjectGroup,
  setProjectGroupCollapsed,
  applyThreadGroupEdit,
  setThreadGroupCollapsed,
  setThreadGroups,
  toggleThreadGroupCollapsed,
  type UiState,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
    projectExpandedById: {},
    projectOrder: [],
    sidebarProjectScopeKeys: [],
    threadLastVisitedAtById: {},
    defaultAdvertisedEndpointKey: null,
    pullRequestMergeMethod: "merge",
    arrangedFolderKeys: [],
    threadChildrenExpandedById: {},
    projectGroups: [],
    threadGroups: [],
    collapsedThreadGroupIds: [],
    ...overrides,
  };
}

describe("uiStateStore pure functions", () => {
  it("stores server timestamps without moving visit state backwards", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState();
    const visited = markThreadVisited(initialState, threadId, "2026-02-25T12:30:00.700Z");

    expect(visited.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:30:00.700Z");
    expect(markThreadVisited(visited, threadId, "2026-02-25T12:30:00.000Z")).toBe(visited);
    expect(markThreadVisited(visited, threadId, "not-a-date")).toBe(visited);
  });

  it("marks a completed thread unread using the server completion timestamp", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState({
      threadLastVisitedAtById: {
        [threadId]: "2026-02-25T12:35:00.000Z",
      },
    });

    const next = markThreadUnread(initialState, threadId, "2026-02-25T12:30:00.000Z");

    expect(next.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:29:59.999Z");
    expect(markThreadUnread(next, threadId, null)).toBe(next);
  });

  it("moves grouped project members together", () => {
    const keyALocal = "env-local:proj-a";
    const keyARemote = "env-remote:proj-a";
    const keyB = "env-local:proj-b";
    const keyC = "env-local:proj-c";
    const currentOrder = [keyALocal, keyARemote, keyB, keyC];

    const next = reorderProjects(makeUiState(), currentOrder, [keyALocal, keyARemote], [keyC]);

    expect(next.projectOrder).toEqual([keyB, keyC, keyALocal, keyARemote]);
    // Moving down past a multi-checkout project keeps it together.
    expect(
      reorderProjects(
        makeUiState(),
        [keyB, keyALocal, keyARemote, keyC],
        [keyB],
        [keyALocal, keyARemote],
      ).projectOrder,
    ).toEqual([keyALocal, keyARemote, keyB, keyC]);
  });
});

describe("setFolderArranged", () => {
  it("marks and clears a folder once, keeping state when nothing changes", () => {
    const arranged = setFolderArranged(makeUiState(), "folder-a", true);
    expect(arranged.arrangedFolderKeys).toEqual(["folder-a"]);
    expect(setFolderArranged(arranged, "folder-a", true)).toBe(arranged);
    expect(setFolderArranged(arranged, "folder-a", false).arrangedFolderKeys).toEqual([]);
  });
});

describe("setThreadChildrenExpanded", () => {
  it("opens and closes a row's subagents, keeping state when nothing changes", () => {
    const open = setThreadChildrenExpanded(makeUiState(), "env:thread", true);
    expect(open.threadChildrenExpandedById).toEqual({ "env:thread": true });
    expect(setThreadChildrenExpanded(open, "env:thread", true)).toBe(open);
    // Closing keeps the entry, so the row keeps reading its finished subagents.
    expect(setThreadChildrenExpanded(open, "env:thread", false).threadChildrenExpandedById).toEqual(
      { "env:thread": false },
    );
  });
});

describe("project groups", () => {
  const withGroups = () =>
    createProjectGroup(createProjectGroup(makeUiState(), { id: "school", name: " School " }), {
      id: "work",
      name: "Work",
    });

  it("creates named groups and ignores blank names", () => {
    const state = withGroups();
    expect(state.projectGroups.map((group) => group.name)).toEqual(["School", "Work"]);
    expect(createProjectGroup(state, { id: "blank", name: "  " })).toBe(state);
  });

  it("keeps a project in one group at a time and can ungroup it", () => {
    const inSchool = moveProjectToGroup(withGroups(), "repo-a", "school");
    const inWork = moveProjectToGroup(inSchool, "repo-a", "work");
    expect(inWork.projectGroups.map((group) => group.projectKeys)).toEqual([[], ["repo-a"]]);
    expect(moveProjectToGroup(inWork, "repo-a", "work")).toBe(inWork);
    expect(moveProjectToGroup(inWork, "repo-a", null).projectGroups[1]!.projectKeys).toEqual([]);
    expect(moveProjectToGroup(inWork, "repo-a", "missing")).toBe(inWork);
  });

  it("renames, folds and deletes a group without losing its projects' place", () => {
    const state = moveProjectToGroup(withGroups(), "repo-a", "school");
    expect(renameProjectGroup(state, "school", "Thesis").projectGroups[0]!.name).toBe("Thesis");
    expect(setProjectGroupCollapsed(state, "school", true).projectGroups[0]!.collapsed).toBe(true);
    expect(deleteProjectGroup(state, "school").projectGroups.map((group) => group.id)).toEqual([
      "work",
    ]);
  });

  it("drops malformed groups and duplicate members when reading saved state", () => {
    const parsed = parsePersistedState({
      projectGroups: [
        { id: "a", name: "A", projectKeys: ["x", "x", 3], collapsed: true },
        { id: "b", name: "B", projectKeys: ["x", "y"] },
        { name: "no id" },
      ],
    });
    expect(parsed.projectGroups).toEqual([
      { id: "a", name: "A", projectKeys: ["x"], collapsed: true },
      { id: "b", name: "B", projectKeys: ["y"], collapsed: false },
    ]);
  });
});

describe("thread groups", () => {
  it("creates, expands on add/create, toggles collapse, and prunes stale collapsed ids", () => {
    const created = applyThreadGroupEdit(makeUiState(), {
      type: "create",
      id: "g1",
      name: " Feature ",
      threadKeys: ["env:t1", "env:t2"],
    });
    expect(created.threadGroups).toEqual([
      { id: "g1", name: "Feature", threadKeys: ["env:t1", "env:t2"] },
    ]);
    const collapsed = toggleThreadGroupCollapsed(created, "g1");
    expect(collapsed.collapsedThreadGroupIds).toEqual(["g1"]);
    const expandedOnAdd = applyThreadGroupEdit(collapsed, {
      type: "add",
      id: "g1",
      threadKeys: ["env:t3"],
    });
    expect(expandedOnAdd.collapsedThreadGroupIds).toEqual([]);
    const recollapsed = setThreadGroupCollapsed(expandedOnAdd, "g1", true);
    const deleted = setThreadGroups(recollapsed, []);
    expect(deleted.collapsedThreadGroupIds).toEqual([]);
  });

  it("drops malformed thread groups on hydrate", () => {
    const parsed = parsePersistedState({
      threadGroups: [
        { id: "g1", name: "A", threadKeys: ["env:t1", "env:t1"] },
        { id: "g2", name: "B", threadKeys: ["env:t1"] },
      ],
      collapsedThreadGroupIds: ["g1", "", "g1"],
    });
    expect(parsed.threadGroups).toEqual([{ id: "g1", name: "A", threadKeys: ["env:t1"] }]);
    expect(parsed.collapsedThreadGroupIds).toEqual(["g1"]);
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      projectExpandedById: {
        logical: false,
        invalid: "no" as unknown as boolean,
      },
      projectOrder: ["physical-b", "", "physical-a", "physical-b"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
        invalid: "not-a-date",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    expect(parsed).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      pullRequestMergeMethod: "merge",
      arrangedFolderKeys: [],
      threadChildrenExpandedById: {},
      projectGroups: [],
      threadGroups: [],
      collapsedThreadGroupIds: [],
    });
  });
});

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("uiStateStore persistence", () => {
  let localStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createLocalStorageStub();
    vi.stubGlobal("window", { localStorage: localStorageStub });
    vi.stubGlobal("localStorage", localStorageStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;
    expect(persisted).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarProjectScopeKey: null,
      pullRequestMergeMethod: "merge",
      arrangedFolderKeys: [],
      threadChildrenExpandedById: {},
      projectGroups: [],
      threadGroups: [],
      collapsedThreadGroupIds: [],
    });
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
    });
  });
});
