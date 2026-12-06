import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import { verticalListSortingStrategy, type SortingStrategy } from "@dnd-kit/sortable";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  type OrchestrationV2ThreadShell,
  resolveThreadGroupingRejection,
  type ThreadGroupingRejection,
} from "@t3tools/contracts";

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const hidden = { ...stationary, scaleY: 0 };
type ThreadItem = Extract<SidebarListItem, { kind: "thread" }>;
type Layout = Parameters<SortingStrategy>[0];
const isShelfHeader = (item: SidebarListItem | undefined) =>
  item?.kind === "marker" &&
  (item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");

export function restrictBelowSidebarLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number,
) {
  if (!containerNodeRect || !draggingNodeRect) return transform;
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

/**
 * The middle band of a row makes a dropped thread a child of it; the edges keep the current
 * reorder behavior. Both use the pointer, so a row scrolled under a still pointer cannot flip
 * the target.
 */
const SIDEBAR_GROUP_DROP_BAND = 0.3;

export function isSidebarGroupDropBand(input: {
  readonly pointerY: number;
  readonly top: number;
  readonly height: number;
}): boolean {
  if (input.height <= 0) return false;
  const offset = input.pointerY - input.top;
  return (
    offset >= input.height * SIDEBAR_GROUP_DROP_BAND &&
    offset <= input.height * (1 - SIDEBAR_GROUP_DROP_BAND)
  );
}

export interface SidebarGroupRowRect {
  readonly key: string;
  readonly top: number;
  readonly height: number;
}

/**
 * Which row the pointer's band holds, read from the rects captured when the drag started so the
 * sorting preview cannot move the target. Callers re-run this at release with the release point.
 */
export function resolveSidebarGroupDropRow(input: {
  readonly pointerY: number;
  readonly rows: ReadonlyArray<SidebarGroupRowRect>;
  readonly scrollDelta?: number;
  readonly excludeKey?: string;
  /** The visible scroll viewport; a fixed header above it is not part of any row. */
  readonly viewport?: { readonly top: number; readonly bottom: number };
}): string | null {
  const scrollDelta = input.scrollDelta ?? 0;
  const viewport = input.viewport;
  if (
    viewport !== undefined &&
    (input.pointerY < viewport.top || input.pointerY > viewport.bottom)
  ) {
    return null;
  }
  for (const row of input.rows) {
    if (row.key === input.excludeKey) continue;
    const top = row.top - scrollDelta;
    const bottom = top + row.height;
    // A row the viewport clips is hit-tested on its visible part only, so a row above the
    // visible area cannot answer a release over the fixed header.
    const visibleTop = viewport === undefined ? top : Math.max(top, viewport.top);
    const visibleBottom = viewport === undefined ? bottom : Math.min(bottom, viewport.bottom);
    if (visibleBottom <= visibleTop) continue;
    if (
      isSidebarGroupDropBand({
        pointerY: input.pointerY,
        top: visibleTop,
        height: visibleBottom - visibleTop,
      })
    )
      return row.key;
  }
  return null;
}

/** Fork: a folder header or a row inside it, measured when a drag starts. */
export interface SidebarFolderRect {
  readonly folderKey: string;
  readonly top: number;
  readonly height: number;
}

/** Fork: the project folder under the pointer, for dragging a thread into another project. */
export function resolveSidebarFolderAt(input: {
  readonly pointerY: number;
  readonly rects: ReadonlyArray<SidebarFolderRect>;
  readonly scrollDelta?: number;
  readonly viewport?: { readonly top: number; readonly bottom: number };
}): string | null {
  const viewport = input.viewport;
  if (
    viewport !== undefined &&
    (input.pointerY < viewport.top || input.pointerY > viewport.bottom)
  ) {
    return null;
  }
  const scrollDelta = input.scrollDelta ?? 0;
  for (const rect of input.rects) {
    const top = rect.top - scrollDelta;
    if (input.pointerY >= top && input.pointerY < top + rect.height) return rect.folderKey;
  }
  return null;
}

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[];
    activationY?: number | null;
  } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const sections = new Map<string, SidebarSection | null>();
  let previousPointerY = options.activationY;
  let boundarySection: "pinned" | "active" | undefined;
  return (args) => {
    let collisions = closestCenter(args);
    const pointer = args.pointerCoordinates;
    const items = options.items;
    const source = items?.find((item) => item.kind === "thread" && item.key === args.active.id);
    const boundary = args.droppableContainers
      .find((container) => container.id === sidebarMarkerId("pinned-divider"))
      ?.node.current?.querySelector(".sidebar-drag-boundary-label")
      ?.getBoundingClientRect();
    if (items && boundary && source?.kind === "thread" && pointer) {
      boundarySection ??= source.section === "pinned" ? "pinned" : "active";
      // Only pointer movement changes sections; opening the destination moves rows under stationary gestures.
      const previousY = previousPointerY ?? pointer.y;
      previousPointerY = pointer.y;
      if (pointer.x >= boundary.left && pointer.x <= boundary.right) {
        if (pointer.y < previousY && pointer.y <= boundary.bottom) boundarySection = "pinned";
        else if (pointer.y > previousY && pointer.y >= boundary.top) boundarySection = "active";
        const nextHeader = (["working-header", "snoozed-header", "settled-header"] as const)
          .map((marker) =>
            args.droppableContainers.find((container) => container.id === sidebarMarkerId(marker)),
          )
          .find((container) => container !== undefined);
        const activeBottom = nextHeader?.node.current?.getBoundingClientRect().top;
        if (boundarySection === "pinned" || (activeBottom != null && pointer.y < activeBottom)) {
          const target = collisions.find((collision) => {
            const id = String(collision.id);
            if (!sections.has(id)) {
              sections.set(
                id,
                resolveSidebarDropTarget(items, String(args.active.id), id)?.section ?? null,
              );
            }
            return sections.get(id) === boundarySection;
          });
          if (target)
            collisions = [target, ...collisions.filter((collision) => collision !== target)];
        }
      }
    }
    const nearest = collisions[0];
    if (!nearest || nearest.id === args.active.id) {
      return collisions;
    }
    const id = String(nearest.id);
    const valid = validity.get(id) ?? isValidTarget(id);
    validity.set(id, valid);
    return valid ? collisions : collisions.filter((collision) => collision.id === args.active.id);
  };
}

export function createSidebarSortingStrategy(input: {
  items: readonly SidebarListItem[];
  enabled?: boolean;
  settledOrder: readonly string[];
  activeOrder?: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount?: number;
  routeThreadKey?: string | null;
  snoozedThreadCount?: number;
  cardHeight?: number;
  slimHeight?: number;
  boundaryLabelHeight?: number;
}): SortingStrategy {
  if (input.enabled === false) return () => stationary;
  const { items } = input;
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] | null = [];

  function project({ rects, activeIndex, overIndex }: Layout) {
    const active = items[activeIndex];
    const over = items[overIndex] ?? active;
    if (active?.kind !== "thread" || !over || !rects[0]) return [];
    const target = resolveSidebarDropTarget(items, active.key, sidebarListItemId(over));
    if (!target) return [];
    const groups: Record<SidebarSection, ThreadItem[]> = {
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
    };
    let cardHeight = input.cardHeight;
    let slimHeight = input.slimHeight;
    let headerScale: number | undefined;
    for (const [index, item] of items.entries()) {
      if (item.kind === "marker") {
        if (isShelfHeader(item)) {
          const height = rects[index]?.height;
          if (height) headerScale ??= height / 32;
        }
        continue;
      }
      if (item.section === "pinned" || item.section === "active" || item.section === "working")
        cardHeight ??= rects[index]?.height;
      else slimHeight ??= rects[index]?.height;
      if (item.key !== active.key) groups[item.section].push(item);
    }
    const scale =
      slimHeight !== undefined ? slimHeight / 36 : (headerScale ?? (cardHeight ?? 82) / 82);
    cardHeight ??= 82 * scale;
    slimHeight ??= 36 * scale;
    const labelHeight = (input.boundaryLabelHeight ?? 0) * scale;
    const group = groups[target.section];
    const order =
      target.section === "pinned"
        ? target.pinnedOrder
        : target.section === "settled"
          ? input.settledOrder
          : (input.activeOrder ?? target.activeOrder);
    const ranks = new Map(order.map((key, index) => [key, index]));
    const rank = ranks.get(active.key) ?? Number.POSITIVE_INFINITY;
    const index = group.findIndex(
      (item) => (ranks.get(item.key) ?? Number.POSITIVE_INFINITY) > rank,
    );
    group.splice(index < 0 ? group.length : index, 0, { ...active, section: target.section });
    const settledOrder = (
      input.settledOrder.length > 0 ? input.settledOrder : groups.settled.map((item) => item.key)
    ).filter((key) => key !== active.key || target.section === "settled");
    const visible = input.settledExpanded
      ? settledOrder.slice(0, input.settledVisibleCount ?? settledOrder.length)
      : [];
    const routeKey = input.routeThreadKey;
    if (routeKey && settledOrder.includes(routeKey) && !visible.includes(routeKey)) {
      visible.push(routeKey);
    }
    groups.settled = visible.map((key) => ({ kind: "thread", key, section: "settled" }));
    const projected: SidebarListItem[] = [];
    const marker = (name: SidebarListMarker) => projected.push({ kind: "marker", marker: name });
    const section = (name: "active" | "settled") => {
      if (groups[name].length > 0) projected.push(...groups[name]);
      else marker(`${name}-placeholder`);
    };
    marker("pinned-header");
    projected.push(...groups.pinned);
    marker("pinned-divider");
    section("active");
    if (items.some((item) => item.kind === "marker" && item.marker === "working-header")) {
      marker("working-header");
      projected.push(...groups.working);
    }
    if (
      groups.snoozed.length > 0 ||
      ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&
        items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))
    ) {
      marker("snoozed-header");
      projected.push(...groups.snoozed);
    }
    marker("settled-header");
    section("settled");
    const heights = projected.map((item) => {
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      const fallback =
        item.kind === "thread" &&
        (item.section === "pinned" || item.section === "active" || item.section === "working")
          ? cardHeight
          : slimHeight;
      const moved = item.kind === "thread" && item.key === active.key;
      return item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
        ? labelHeight
        : item.kind === "marker" && item.marker.endsWith("placeholder")
          ? slimHeight
          : moved
            ? fallback
            : (rect?.height ?? fallback);
    });
    const firstShelf = items.findIndex(isShelfHeader);
    const shelfRect = rects[firstShelf];
    const beforeShelf = rects[firstShelf - 1];
    const lastRect = rects.at(-1);
    let shelfSpace =
      shelfRect && beforeShelf && lastRect && shelfRect.top > beforeShelf.bottom + 1
        ? Math.max(
            0,
            lastRect.bottom - rects[0].top - heights.reduce((sum, height) => sum + height + 1, -1),
          )
        : 0;
    const result = items.map(() => hidden);
    let top = rects[0].top;
    for (const [projectedIndex, item] of projected.entries()) {
      if (isShelfHeader(item)) {
        top += shelfSpace;
        shelfSpace = 0;
      }
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (index !== undefined && rect) result[index] = { ...stationary, y: top - rect.top };
      top += heights[projectedIndex]! + 1;
    }
    result[activeIndex] = stationary;
    return result;
  }

  return (args) => {
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = project(args);
    }
    return transforms === null
      ? verticalListSortingStrategy(args)
      : (transforms[args.index] ?? stationary);
  };
}

/** The hovered group target and why it cannot take the dragged thread, if it cannot. */
export function resolveSidebarGroupDropCandidate(input: {
  readonly pointerY: number;
  readonly rows: ReadonlyArray<SidebarGroupRowRect>;
  readonly activeKey: string;
  readonly scrollDelta?: number;
  readonly viewport?: { readonly top: number; readonly bottom: number };
  readonly findThread: (
    key: string,
  ) => Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "lineage"> | undefined;
  /** The group parent of a key, so a parent below the thread being dragged is caught here. */
  readonly groupParentKeyOf?: (key: string) => string | null;
}): { readonly key: string; readonly rejection: ThreadGroupingRejection | null } | null {
  const key = resolveSidebarGroupDropRow({
    pointerY: input.pointerY,
    rows: input.rows,
    ...(input.scrollDelta === undefined ? {} : { scrollDelta: input.scrollDelta }),
    ...(input.viewport === undefined ? {} : { viewport: input.viewport }),
    excludeKey: input.activeKey,
  });
  if (key === null) return null;
  const activeThread = input.findThread(input.activeKey);
  const targetThread = input.findThread(key);
  if (activeThread === undefined || targetThread === undefined) return null;
  const groupParentKeyOf = input.groupParentKeyOf;
  const wouldCycle =
    groupParentKeyOf !== undefined &&
    groupingWouldCycle({ activeKey: input.activeKey, groupParentKeyOf }, key);
  return {
    key,
    rejection: resolveThreadGroupingRejection({
      threadId: activeThread.id,
      threadProjectId: activeThread.projectId,
      lineage: activeThread.lineage,
      parentThreadId: targetThread.id,
      parentProjectId: targetThread.projectId,
      ...(wouldCycle ? { wouldCycle: true } : {}),
    }),
  };
}

function groupingWouldCycle(
  input: {
    readonly activeKey: string;
    readonly groupParentKeyOf: (key: string) => string | null;
  },
  targetKey: string,
): boolean {
  const seen = new Set<string>([input.activeKey]);
  let current: string | null = targetKey;
  while (current !== null) {
    if (seen.has(current)) return true;
    seen.add(current);
    current = input.groupParentKeyOf(current);
  }
  return false;
}
