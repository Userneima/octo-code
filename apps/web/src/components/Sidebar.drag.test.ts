import { describe, expect, it } from "vite-plus/test";
import { type CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  isSidebarGroupDropBand,
  resolveSidebarGroupDropCandidate,
  resolveSidebarGroupDropRow,
  resolveActiveGroupEdge,
  namedMemberAssignments,
  distinctMemberSlots,
  restrictBelowSidebarLabel,
} from "./Sidebar.drag";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const height =
      item.kind === "thread"
        ? (item.section === "pinned" || item.section === "active" ? cardHeight : 36) * scale
        : boundary
          ? 24 * scale
          : (item.marker.endsWith("placeholder") ? 0 : 32) * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

function preview(
  input: Parameters<typeof createSidebarSortingStrategy>[0],
  active: string,
  over: string,
  scale = 1,
) {
  const strategy = createSidebarSortingStrategy(input);
  const args = layout(input.items, active, over, scale);
  return new Map(
    input.items.map((item, index) => [sidebarListItemId(item), strategy({ ...args, index })]),
  );
}

describe("sidebar collision detection", () => {
  function collisionArgs(blockedAboveSource = false) {
    const rows = [thread("source", "active"), thread("blocked", "active")];
    const items = [
      pinnedHeader,
      divider,
      ...(blockedAboveSource ? rows.toReversed() : rows),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "blocked");
    const collisionRect = rects[overIndex]!;
    return {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: rects[index]! },
      })),
      pointerCoordinates: null,
    } satisfies Parameters<CollisionDetection>[0];
  }

  it.each([
    { sourceSection: "active", pins: 0 },
    { sourceSection: "active", pins: 1 },
    { sourceSection: "pinned", pins: 1 },
    { sourceSection: "settled", pins: 1 },
  ] as const)(
    "switches on crossing the divider row from $sourceSection with $pins pins",
    ({ sourceSection, pins }) => {
      const items = [
        pinnedHeader,
        ...(pins ? [thread("p", "pinned")] : []),
        ...(sourceSection === "pinned" ? [thread("source", "pinned")] : []),
        divider,
        thread("a", "active"),
        ...(sourceSection === "active" ? [thread("source", "active")] : []),
        settledHeader,
        ...(sourceSection === "settled" ? [thread("source", "settled")] : []),
      ];
      const { rects, activeIndex } = layout(items, "source", "a");
      const sourceRect = rects[activeIndex]!;
      let boundaryTop = 300;
      const boundaryNode = {
        querySelector: () => ({
          getBoundingClientRect: () => ({
            top: boundaryTop,
            bottom: boundaryTop + 16,
            left: 0,
            right: 260,
          }),
        }),
      } as unknown as HTMLElement;
      const detector = createSidebarCollisionDetection(() => true, {
        items,
        activationY: sourceSection === "pinned" ? 200 : 600,
      });
      const at = (center: number) => {
        const collisionRect = {
          ...sourceRect,
          top: center - sourceRect.height / 2,
          bottom: center + sourceRect.height / 2,
        };
        const args = {
          ...collisionArgs(),
          active: {
            id: "source",
            data: { current: {} },
            rect: { current: { initial: sourceRect, translated: collisionRect } },
          },
          collisionRect,
          pointerCoordinates: { x: 130, y: center },
          droppableRects: new Map(
            items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
          ),
          droppableContainers: items.map((item, index) => ({
            id: sidebarListItemId(item),
            key: sidebarListItemId(item),
            disabled: false,
            data: { current: {} },
            node: {
              current:
                item === divider
                  ? boundaryNode
                  : item === settledHeader
                    ? ({ getBoundingClientRect: () => ({ top: 600 }) } as unknown as HTMLElement)
                    : null,
            },
            rect: { current: rects[index]! },
          })),
        };
        const over = detector(args)[0];
        return over ? resolveSidebarDropTarget(items, "source", String(over.id))?.section : null;
      };
      expect(at(330)).toBe("active");
      expect(at(317)).toBe("active");
      expect(at(316)).toBe("pinned");
      boundaryTop = 400;
      expect(at(316)).toBe("pinned");
      expect(at(399)).toBe("pinned");
      expect(at(400)).toBe("active");
      boundaryTop = 300;
      expect(at(400)).toBe("active");
      expect(at(317)).toBe("active");
      // Autoscroll carries the divider past a stationary pointer.
      for (const rect of rects) rect.top += 10;
      boundaryTop += 10;
      expect(at(317)).toBe("pinned");
    },
  );
});

describe("sidebar drag projection", () => {
  it.each([["a2", "a1"]])(
    "restores every row and marker when dragging %s out after hovering %s",
    (active, over) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        marker("active-placeholder"),
        thread("a1", "active"),
        thread("a2", "active"),
        marker("snoozed-header"),
        thread("z", "snoozed"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s", "settled"),
      ];
      const input = {
        items,
        settledOrder: ["z", "s"],
        settledExpanded: true,
        snoozedThreadCount: 1,
      };
      const reordered = preview(input, active, over);
      expect([...reordered.values()].some((transform) => transform?.y !== 0)).toBe(true);

      const restored = preview({ ...input, enabled: false }, active, over);
      for (const transform of restored.values()) expect(transform).toEqual(stationary);

      expect(preview({ ...input, enabled: true }, active, over)).toEqual(reordered);
    },
  );

  const pinned = [
    pinnedHeader,
    thread("p1", "pinned"),
    thread("p2", "pinned"),
    divider,
    thread("a1", "active"),
    settledHeader,
    thread("s1", "settled"),
  ];

  it("keeps the pinned header above the gap when a lower pin moves to the top", () => {
    const result = preview(
      { items: pinned, settledOrder: [], settledExpanded: true },
      "p2",
      sidebarMarkerId("pinned-header"),
    );
    expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
    expect(result.get("p1")).toEqual({ ...stationary, y: 83 });
    expect(result.get(sidebarMarkerId("pinned-divider"))).toEqual(stationary);
    expect(result.get("a1")).toEqual(stationary);
  });

  it.each([["a1", -83, 0]] as const)(
    "opens the active pointer slot over %s without adding an empty pinned row",
    (over, a1Offset, a2Offset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "p", over);
      expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(-83);
      expect(result.get("a1")?.y).toBe(a1Offset);
      expect(result.get("a2")?.y).toBe(a2Offset);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(0);
    },
  );

  it("uses the canonical settled rank and the destination's slim height", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a", "active"),
      settledHeader,
      thread("s1", "settled"),
      thread("s2", "settled"),
    ];
    const result = preview(
      { items, settledOrder: ["s1", "a", "s2"], settledExpanded: true },
      "a",
      "s2",
    );
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-46);
    expect(result.get("s1")?.y).toBe(-46);
    expect(result.get("s2")?.y).toBe(-9);
  });

  it.each([["a1", 83]] as const)(
    "reserves a full card at the pointer slot over %s when a slim row enters Active",
    (over, firstOffset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "s", over);
      expect(result.get("a1")?.y).toBe(firstOffset);
      expect(result.get("a2")?.y).toBe(83);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(83);
    },
  );

  it("updates the projection when the target or measured geometry changes", () => {
    const strategy = createSidebarSortingStrategy({
      items: pinned,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(pinned, "p1", "p1");
    expect(strategy({ ...args, index: 2 })?.y).toBe(0);
    expect(strategy({ ...args, index: 2, overIndex: 4 })?.y).toBe(-83);
    const smaller = layout(pinned, "p1", "a1", 0.75);
    expect(strategy({ ...smaller, index: 2 })?.y).toBe(-62.5);
  });
});

describe("lifted card clearance", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  const apply = (cardTop: number, cardHeight: number, y: number, listTop = 136, offset = 32) =>
    restrictBelowSidebarLabel(
      {
        transform: { ...stationary, y },
        containerNodeRect: rect(listTop, 500),
        draggingNodeRect: rect(cardTop, cardHeight),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      },
      offset,
    );

  // regression: #10453 the label clamp must not swallow drags that are already below it
  it("preserves pointer movement below the label", () => {
    expect(apply(511, 36, -200).y).toBe(-200);
  });
});

describe("sidebar group drop band", () => {
  it("groups in the middle of a row and reorders at either edge", () => {
    const row = { top: 100, height: 80 };
    expect(isSidebarGroupDropBand({ pointerY: 140, ...row })).toBe(true);
    expect(isSidebarGroupDropBand({ pointerY: 105, ...row })).toBe(false);
    expect(isSidebarGroupDropBand({ pointerY: 175, ...row })).toBe(false);
  });

  it("never groups on a collapsed row", () => {
    expect(isSidebarGroupDropBand({ pointerY: 100, top: 100, height: 0 })).toBe(false);
  });

  // The release point is read again, so a hover left on the middle cannot survive a move to the edge.
  const rows = [
    { key: "dragged", top: 100, height: 80 },
    { key: "target", top: 200, height: 80 },
  ];

  it("a pointer that starts in the middle and ends at the edge reorders", () => {
    expect(resolveSidebarGroupDropRow({ pointerY: 240, rows, excludeKey: "dragged" })).toBe(
      "target",
    );
    expect(resolveSidebarGroupDropRow({ pointerY: 205, rows, excludeKey: "dragged" })).toBeNull();
  });

  it("a pointer that starts at the edge and ends in the middle groups", () => {
    expect(resolveSidebarGroupDropRow({ pointerY: 205, rows, excludeKey: "dragged" })).toBeNull();
    expect(resolveSidebarGroupDropRow({ pointerY: 240, rows, excludeKey: "dragged" })).toBe(
      "target",
    );
  });

  it("follows the scroll position the drag started at", () => {
    expect(
      resolveSidebarGroupDropRow({ pointerY: 190, rows, scrollDelta: 50, excludeKey: "dragged" }),
    ).toBe("target");
  });

  const thread = (
    id: string,
    projectId = "project:one",
    lineage: Record<string, unknown> = {},
  ) => ({
    id,
    projectId,
    lineage: { parentThreadId: null, relationshipToParent: null, ...lineage },
  });
  const threads = new Map([
    ["dragged", thread("dragged")],
    ["target", thread("target")],
    ["elsewhere", thread("elsewhere", "project:two")],
  ]);
  const candidateAt = (pointerY: number) =>
    resolveSidebarGroupDropCandidate({
      pointerY,
      rows,
      activeKey: "dragged",
      findThread: (key) => threads.get(key) as never,
    });

  it("a whole gesture ending at the edge groups nothing", () => {
    expect(candidateAt(240)).toEqual({ key: "target", rejection: null });
    expect(candidateAt(205)).toBeNull();
  });

  it("a whole gesture ending in the middle groups, even without a hover there", () => {
    expect(candidateAt(205)).toBeNull();
    expect(candidateAt(240)).toEqual({ key: "target", rejection: null });
  });

  it("reports a target in another project instead of silently reordering", () => {
    const elsewhereRows = [
      { key: "dragged", top: 100, height: 80 },
      { key: "elsewhere", top: 200, height: 80 },
    ];
    expect(
      resolveSidebarGroupDropCandidate({
        pointerY: 240,
        rows: elsewhereRows,
        activeKey: "dragged",
        findThread: (key) => threads.get(key) as never,
      }),
    ).toEqual({ key: "elsewhere", rejection: "different-project" });
  });

  it("does not group on a row clipped above the visible viewport", () => {
    const clippedRows = [
      { key: "dragged", top: 300, height: 80 },
      { key: "hidden", top: 100, height: 80 },
    ];
    const candidate = (pointerY: number, viewport?: { top: number; bottom: number }) =>
      resolveSidebarGroupDropCandidate({
        pointerY,
        rows: clippedRows,
        activeKey: "dragged",
        ...(viewport === undefined ? {} : { viewport }),
        findThread: (key) =>
          ({
            dragged: thread("dragged"),
            hidden: thread("hidden"),
          })[key] as never,
      });

    expect(candidate(140)).toEqual({ key: "hidden", rejection: null });
    // A release over the fixed header sits outside the scroll viewport, even at that row's band.
    expect(candidate(140, { top: 200, bottom: 500 })).toBeNull();
  });

  it("refuses a parent that sits below the dragged thread", () => {
    const cycleThreads = new Map([
      ["dragged", thread("dragged")],
      ["child", thread("child", "project:one", { groupParentThreadId: "dragged" })],
    ]);
    expect(
      resolveSidebarGroupDropCandidate({
        pointerY: 240,
        rows: [
          { key: "dragged", top: 100, height: 80 },
          { key: "child", top: 200, height: 80 },
        ],
        activeKey: "dragged",
        findThread: (key) => cycleThreads.get(key) as never,
        groupParentKeyOf: (key) => (key === "child" ? "dragged" : null),
      }),
    ).toEqual({ key: "child", rejection: "cycle" });
  });

  it("lets a plain fork be grouped but not a side chat", () => {
    const forkThreads = new Map([
      ["dragged", thread("dragged", "project:one", { relationshipToParent: "fork" })],
      ["target", thread("target")],
    ]);
    expect(
      resolveSidebarGroupDropCandidate({
        pointerY: 240,
        rows,
        activeKey: "dragged",
        findThread: (key) => forkThreads.get(key) as never,
      }),
    ).toEqual({ key: "target", rejection: null });

    const sideChatThreads = new Map([
      ["dragged", thread("dragged", "project:one", { sideChat: true })],
      ["target", thread("target")],
    ]);
    expect(
      resolveSidebarGroupDropCandidate({
        pointerY: 240,
        rows,
        activeKey: "dragged",
        findThread: (key) => sideChatThreads.get(key) as never,
      }),
    ).toEqual({ key: "target", rejection: "side-chat" });
  });
});

describe("named group insertion gaps", () => {
  const input = {
    keys: ["before", "first", "outside", "last", "after"],
    groups: [{ threadKeys: ["first", "last"] }],
    parentByKey: new Map<string, string>(),
  };
  it("can cross a collapsed block even when the visible rows look adjacent", () => {
    expect(
      resolveActiveGroupEdge({ ...input, activeKey: "before", targetKey: "outside", after: false }),
    ).toBe("first");
    expect(
      resolveActiveGroupEdge({ ...input, activeKey: "outside", targetKey: "before", after: true }),
    ).toBe("first");
  });
  it("moves a member out beside the actual target even when grouped rows were interleaved", () => {
    expect(
      resolveActiveGroupEdge({ ...input, activeKey: "last", targetKey: "outside", after: false }),
    ).toBe("outside");
  });
  it("keeps the group anchored and preserves outside slots when swapping members", () => {
    const assignments = namedMemberAssignments(
      input.keys,
      new Set(["first", "last"]),
      "first",
      "last",
      ["a", "b", "c", "d", "e"],
    );
    expect(assignments.map((item) => item.id)).toEqual([
      "before",
      "last",
      "outside",
      "first",
      "after",
    ]);
    expect(assignments.map((item) => item.orderKey)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("named groups across equal timestamps and shelf returns", () => {
  it("keeps a three-way tie above its next ungrouped neighbor", () => {
    const members = ["one", "two", "three"];
    const keys = new Map([
      ...members.map((id) => [id, "0mn"] as const),
      ["outside", "0mnn"] as const,
    ]);
    const slots = distinctMemberSlots(members, keys)!;
    const moves = namedMemberAssignments(members, new Set(members), "three", "one", slots);
    expect(moves.map((item) => item.id)).toEqual(["three", "one", "two"]);
    expect(slots[0]).toBe("0mn");
    expect(slots[0]! < slots[1]! && slots[1]! < slots[2]! && slots[2]! < "0mnn").toBe(true);
  });
  const full = {
    keys: ["a", "hidden", "first", "b", "last"],
    groups: [{ threadKeys: ["hidden"] }, { threadKeys: ["first", "last"] }],
  };
  const items = [
    pinnedHeader,
    thread("pin", "pinned"),
    divider,
    marker("active-placeholder"),
    ...["a", "first", "last", "b"].map((key) => thread(key, "active")),
    marker("snoozed-header"),
    thread("later", "snoozed"),
    settledHeader,
    thread("done", "settled"),
  ];
  it("returns a pinned thread below the complete group", () => {
    expect(resolveSidebarDropTarget(items, "pin", "last", full)?.activeOrder).toEqual([
      "a",
      "hidden",
      "first",
      "pin",
      "b",
      "last",
    ]);
  });
  it.each(["later", "done"])(
    "returns %s above an interleaved group without skipping collapsed members",
    (key) => {
      expect(resolveSidebarDropTarget(items, key, "last", full)?.activeOrder).toEqual([
        "a",
        "hidden",
        key,
        "first",
        "b",
        "last",
      ]);
      expect(resolveSidebarDropTarget(items, key, "b", full)?.activeOrder).toEqual([
        "a",
        "hidden",
        "first",
        key,
        "b",
        "last",
      ]);
    },
  );
});
