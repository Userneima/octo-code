import { describe, expect, it } from "vite-plus/test";

import {
  arrangeNamedThreadGroups,
  editNamedThreadGroups,
  filterNamedThreadGroupsForEnvironment,
  mergeEnvironmentNamedThreadGroups,
  namedThreadGroupForKey,
  partitionCrossFolderThreadGroups,
  replaceEnvironmentNamedThreadGroups,
  sameNamedThreadGroups,
  sanitizeNamedThreadGroups,
  sliceNamedThreadGroupBlocks,
  type NamedThreadGroup,
} from "./threadGrouping.ts";

interface Item {
  readonly key: string;
  readonly folder: string | null;
}

const keyOf = (item: Item) => item.key;
const folderKeyOf = (item: Item) => item.folder;

describe("sanitizeNamedThreadGroups", () => {
  it("drops malformed entries, trims names, dedupes ids and thread keys, and drops empty groups", () => {
    expect(
      sanitizeNamedThreadGroups([
        null,
        { id: "", name: "Bad", threadKeys: ["a"] },
        { id: "g1", name: "   ", threadKeys: ["a"] },
        { id: " g1 ", name: " Alpha ", threadKeys: ["a", "", "a", "b", 42] },
        { id: "g1", name: "Duplicate id", threadKeys: ["c"] },
        { id: "g2", name: "Beta", threadKeys: ["b", "c"] },
        { id: "g3", name: "Empty after dedupe", threadKeys: ["a", "b"] },
      ]),
    ).toEqual([
      { id: "g1", name: "Alpha", threadKeys: ["a", "b"] },
      { id: "g2", name: "Beta", threadKeys: ["c"] },
    ]);
    expect(sanitizeNamedThreadGroups("not-an-array")).toEqual([]);
  });
});

describe("editNamedThreadGroups", () => {
  const initial: NamedThreadGroup[] = [
    { id: "g1", name: "Alpha", threadKeys: ["a", "b"] },
    { id: "g2", name: "Beta", threadKeys: ["c"] },
  ];

  it("creates a group, moves threads out of old groups, and prunes empty groups", () => {
    const next = editNamedThreadGroups(initial, {
      type: "create",
      id: "g3",
      name: "  Gamma  ",
      threadKeys: ["c", "d", "c"],
    });
    expect(next).toEqual([
      { id: "g1", name: "Alpha", threadKeys: ["a", "b"] },
      { id: "g3", name: "Gamma", threadKeys: ["c", "d"] },
    ]);
    expect(namedThreadGroupForKey(next, "c")?.id).toBe("g3");
    expect(sameNamedThreadGroups(next, initial)).toBe(false);
    expect(sameNamedThreadGroups(initial, [...initial])).toBe(true);
  });

  it("ignores invalid creates and renames", () => {
    expect(
      editNamedThreadGroups(initial, { type: "create", id: "g1", name: "Dup", threadKeys: ["x"] }),
    ).toEqual(initial);
    expect(
      editNamedThreadGroups(initial, { type: "create", id: "g4", name: "  ", threadKeys: ["x"] }),
    ).toEqual(initial);
    expect(
      editNamedThreadGroups(initial, { type: "create", id: "g4", name: "Empty", threadKeys: [] }),
    ).toEqual(initial);
    expect(editNamedThreadGroups(initial, { type: "rename", id: "g1", name: "   " })).toEqual(
      initial,
    );
  });

  it("adds, removes, renames, and deletes groups cleanly", () => {
    const added = editNamedThreadGroups(initial, {
      type: "add",
      id: "g1",
      threadKeys: ["b", "c", "e"],
    });
    expect(added).toEqual([{ id: "g1", name: "Alpha", threadKeys: ["a", "b", "c", "e"] }]);

    const removed = editNamedThreadGroups(added, {
      type: "remove-threads",
      threadKeys: ["a", "c"],
    });
    expect(removed).toEqual([{ id: "g1", name: "Alpha", threadKeys: ["b", "e"] }]);

    const renamed = editNamedThreadGroups(removed, {
      type: "rename",
      id: "g1",
      name: "  Renamed  ",
    });
    expect(renamed).toEqual([{ id: "g1", name: "Renamed", threadKeys: ["b", "e"] }]);

    const emptied = editNamedThreadGroups(renamed, {
      type: "remove-threads",
      threadKeys: ["b", "e"],
    });
    expect(emptied).toEqual([]);

    expect(editNamedThreadGroups(initial, { type: "delete", id: "g1" })).toEqual([
      { id: "g2", name: "Beta", threadKeys: ["c"] },
    ]);
  });
});

describe("partitionCrossFolderThreadGroups", () => {
  it("lifts only groups spanning two or more non-null folders and preserves route thread when collapsed", () => {
    const threads: Item[] = [
      { key: "t1", folder: "p1" },
      { key: "t2", folder: "p2" },
      { key: "t3", folder: "p1" },
      { key: "t4", folder: "p1" },
      { key: "t5", folder: "p2" },
    ];
    const groups: NamedThreadGroup[] = [
      { id: "same", name: "Same folder", threadKeys: ["t3", "t4"] },
      { id: "cross", name: "Cross folder", threadKeys: ["t1", "t5"] },
    ];
    const partitioned = partitionCrossFolderThreadGroups({
      threads,
      keyOf,
      folderKeyOf,
      groups,
      collapsedGroupIds: new Set(["cross"]),
      routeThreadKey: "t5",
    });
    expect(partitioned.crossFolderBlocks.map((b) => b.group.id)).toEqual(["cross"]);
    expect(partitioned.crossFolderBlocks[0]?.threads.map(keyOf)).toEqual(["t1", "t5"]);
    expect(partitioned.crossFolderBlocks[0]?.visibleThreads.map(keyOf)).toEqual(["t5"]);
    expect(partitioned.remainingThreads.map(keyOf)).toEqual(["t2", "t3", "t4"]);
  });
});

describe("arrangeNamedThreadGroups", () => {
  it("anchors each group at its first member, keeps member order, and retains route thread when collapsed", () => {
    const threads: Item[] = [
      { key: "u1", folder: "p1" },
      { key: "g1a", folder: "p1" },
      { key: "u2", folder: "p1" },
      { key: "g1b", folder: "p1" },
      { key: "g1c", folder: "p1" },
    ];
    const groups: NamedThreadGroup[] = [
      { id: "g1", name: "Feature", threadKeys: ["g1c", "g1a", "g1b"] },
    ];
    const blocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups,
      collapsedGroupIds: new Set(["g1"]),
      routeThreadKey: "g1b",
    });
    expect(blocks.map((b) => (b.kind === "thread" ? b.thread.key : `group:${b.group.id}`))).toEqual(
      ["u1", "group:g1", "u2"],
    );
    const groupBlock = blocks[1]!;
    expect(groupBlock.kind).toBe("group");
    if (groupBlock.kind === "group") {
      expect(groupBlock.threads.map(keyOf)).toEqual(["g1a", "g1b", "g1c"]);
      expect(groupBlock.visibleThreads.map(keyOf)).toEqual(["g1b"]);
      expect(groupBlock.collapsed).toBe(true);
    }
  });

  it("returns plain thread blocks when no groups exist", () => {
    const threads: Item[] = [
      { key: "a", folder: "p1" },
      { key: "b", folder: "p1" },
    ];
    expect(
      arrangeNamedThreadGroups({
        threads,
        keyOf,
        groups: [],
        collapsedGroupIds: new Set(),
        routeThreadKey: null,
      }),
    ).toEqual([
      { kind: "thread", thread: threads[0] },
      { kind: "thread", thread: threads[1] },
    ]);
  });
});

describe("sliceNamedThreadGroupBlocks", () => {
  const threads: Item[] = ["t1", "t2", "t3", "t4", "t5", "t6"].map((key) => ({
    key,
    folder: "p1",
  }));

  it("counts a collapsed group as one slot and keeps an expanded group whole", () => {
    const blocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups: [{ id: "g1", name: "Bundle", threadKeys: ["t2", "t3", "t4"] }],
      collapsedGroupIds: new Set(),
      routeThreadKey: null,
    });
    const expandedSlice = sliceNamedThreadGroupBlocks({
      blocks,
      keyOf,
      folderCollapsed: false,
      showAll: false,
      previewCount: 2,
      routeThreadKey: null,
    });
    expect(expandedSlice.visibleThreads.map(keyOf)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(expandedSlice.hiddenThreads.map(keyOf)).toEqual(["t5", "t6"]);

    const collapsedBlocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups: [{ id: "g1", name: "Bundle", threadKeys: ["t2", "t3", "t4"] }],
      collapsedGroupIds: new Set(["g1"]),
      routeThreadKey: null,
    });
    const collapsedSlice = sliceNamedThreadGroupBlocks({
      blocks: collapsedBlocks,
      keyOf,
      folderCollapsed: false,
      showAll: false,
      previewCount: 2,
      routeThreadKey: null,
    });
    expect(
      collapsedSlice.shownBlocks.map((b) => (b.kind === "thread" ? b.thread.key : b.group.id)),
    ).toEqual(["t1", "g1"]);
    expect(collapsedSlice.visibleThreads.map(keyOf)).toEqual(["t1"]);
    expect(collapsedSlice.hiddenThreads.map(keyOf)).toEqual(["t5", "t6"]);
  });

  it("preserves collapsed or expanded state on an overflow group containing the route thread", () => {
    const collapsedBlocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups: [{ id: "g2", name: "Later", threadKeys: ["t5", "t6"] }],
      collapsedGroupIds: new Set(["g2"]),
      routeThreadKey: "t6",
    });
    const collapsedSlice = sliceNamedThreadGroupBlocks({
      blocks: collapsedBlocks,
      keyOf,
      folderCollapsed: false,
      showAll: false,
      previewCount: 2,
      routeThreadKey: "t6",
    });
    expect(collapsedSlice.visibleThreads.map(keyOf)).toEqual(["t1", "t2", "t6"]);
    expect(collapsedSlice.hiddenThreads.map(keyOf)).toEqual(["t3", "t4"]);
    const collapsedTail = collapsedSlice.shownBlocks.at(-1);
    expect(collapsedTail?.kind).toBe("group");
    if (collapsedTail?.kind === "group") {
      expect(collapsedTail.collapsed).toBe(true);
      expect(collapsedTail.visibleThreads.map(keyOf)).toEqual(["t6"]);
    }

    const expandedBlocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups: [{ id: "g2", name: "Later", threadKeys: ["t5", "t6"] }],
      collapsedGroupIds: new Set(),
      routeThreadKey: "t6",
    });
    const expandedSlice = sliceNamedThreadGroupBlocks({
      blocks: expandedBlocks,
      keyOf,
      folderCollapsed: false,
      showAll: false,
      previewCount: 2,
      routeThreadKey: "t6",
    });
    expect(expandedSlice.visibleThreads.map(keyOf)).toEqual(["t1", "t2", "t5", "t6"]);
    expect(expandedSlice.hiddenThreads.map(keyOf)).toEqual(["t3", "t4"]);
    const expandedTail = expandedSlice.shownBlocks.at(-1);
    expect(expandedTail?.kind).toBe("group");
    if (expandedTail?.kind === "group") {
      expect(expandedTail.collapsed).toBe(false);
      expect(expandedTail.visibleThreads.map(keyOf)).toEqual(["t5", "t6"]);
    }
  });

  it("isolates named thread groups per host and rejects mixed-host edits", () => {
    const mixed: NamedThreadGroup[] = [
      { id: "g-mixed", name: "Mixed", threadKeys: ["envA:t1", "envB:t2"] },
      { id: "g-a", name: "Work", threadKeys: ["envA:t3"] },
      { id: "g-b", name: "Home", threadKeys: ["envB:t4"] },
    ];
    expect(filterNamedThreadGroupsForEnvironment(mixed, "envA")).toEqual([
      { id: "g-mixed", name: "Mixed", threadKeys: ["envA:t1"] },
      { id: "g-a", name: "Work", threadKeys: ["envA:t3"] },
    ]);

    const merged = mergeEnvironmentNamedThreadGroups({
      environmentGroups: [
        {
          environmentId: "envA",
          groups: [{ id: "g-a", name: "Work renamed", threadKeys: ["envA:t1", "envB:leak"] }],
        },
        { environmentId: "envB", groups: [] },
        { environmentId: "envC", groups: undefined },
      ],
      localGroups: [
        { id: "g-a-old", name: "Stale A", threadKeys: ["envA:t9"] },
        { id: "g-b-old", name: "Deleted B", threadKeys: ["envB:t4"] },
        { id: "g-c-local", name: "Fallback C", threadKeys: ["envC:t5"] },
      ],
    });
    expect(merged).toEqual([
      { id: "g-a", name: "Work renamed", threadKeys: ["envA:t1"] },
      { id: "g-c-local", name: "Fallback C", threadKeys: ["envC:t5"] },
    ]);

    expect(
      replaceEnvironmentNamedThreadGroups(merged, "envA", [
        { id: "g-a-2", name: "Fresh A", threadKeys: ["envA:t2", "envC:spoof"] },
      ]),
    ).toEqual([
      { id: "g-c-local", name: "Fallback C", threadKeys: ["envC:t5"] },
      { id: "g-a-2", name: "Fresh A", threadKeys: ["envA:t2"] },
    ]);

    expect(
      editNamedThreadGroups(merged, {
        type: "create",
        id: "g-cross",
        name: "Cross Host",
        threadKeys: ["envA:t8", "envB:t9"],
      }),
    ).toEqual(merged);

    expect(
      editNamedThreadGroups(merged, {
        type: "add",
        id: "g-a",
        threadKeys: ["envB:t9"],
      }),
    ).toEqual(merged);

    expect(
      editNamedThreadGroups(merged, {
        type: "add",
        id: "g-a",
        threadKeys: ["envA:t8", "envB:t9"],
      }),
    ).toEqual([
      { id: "g-a", name: "Work renamed", threadKeys: ["envA:t1", "envA:t8"] },
      { id: "g-c-local", name: "Fallback C", threadKeys: ["envC:t5"] },
    ]);
  });

  it("hides group headers when the folder itself is collapsed and preserves parity with zero groups", () => {
    const groupedBlocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups: [{ id: "g1", name: "Bundle", threadKeys: ["t1", "t2"] }],
      collapsedGroupIds: new Set(),
      routeThreadKey: "t2",
    });
    const collapsedFolder = sliceNamedThreadGroupBlocks({
      blocks: groupedBlocks,
      keyOf,
      folderCollapsed: true,
      showAll: false,
      previewCount: 0,
      routeThreadKey: "t2",
    });
    expect(collapsedFolder.shownBlocks).toEqual([{ kind: "thread", thread: threads[1] }]);
    expect(collapsedFolder.hiddenThreads.map(keyOf)).toEqual(["t1", "t3", "t4", "t5", "t6"]);

    const plainBlocks = arrangeNamedThreadGroups({
      threads,
      keyOf,
      groups: [],
      collapsedGroupIds: new Set(),
      routeThreadKey: "t6",
    });
    const plainSlice = sliceNamedThreadGroupBlocks({
      blocks: plainBlocks,
      keyOf,
      folderCollapsed: false,
      showAll: false,
      previewCount: 3,
      routeThreadKey: "t6",
    });
    expect(plainSlice.visibleThreads.map(keyOf)).toEqual(["t1", "t2", "t3", "t6"]);
    expect(plainSlice.hiddenThreads.map(keyOf)).toEqual(["t4", "t5"]);
  });
});
