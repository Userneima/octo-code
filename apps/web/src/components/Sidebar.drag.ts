import { pinOrderKeyBetween } from "@t3tools/shared/pinOrderKey";
import { threadKeyEnvironmentId } from "@t3tools/shared/threadGrouping";
import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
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

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[];
    activationY?: number | null;
    edge?: (args: Parameters<CollisionDetection>[0]) => string | null;
  } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const { items, activationY } = options;
  const dividerId = sidebarMarkerId("pinned-divider");
  const divider = items?.findIndex((item) => sidebarListItemId(item) === dividerId) ?? -1;
  const shelf = items?.findIndex(isShelfHeader) ?? -1;
  const shelfId = items && shelf >= 0 ? sidebarListItemId(items[shelf]!) : null;
  let previousY = activationY;
  let previousTop: number | undefined;
  let section: "pinned" | "active" | undefined;
  return (args) => {
    const { active, pointerCoordinates: pointer, droppableRects: rects, collisionRect } = args;
    const source = items?.find((item) => item.kind === "thread" && item.key === active.id);
    const boundary = args.droppableContainers
      .find((container) => container.id === dividerId)
      ?.node.current?.querySelector(".sidebar-drag-boundary-label")
      ?.getBoundingClientRect();
    let nearest: string | number | undefined;
    if (items && pointer && boundary && source?.kind === "thread" && divider >= 0) {
      section ??= source.section === "pinned" ? "pinned" : "active";
      // Scroll moves the pointer through the list too. Opening a gap moves only the label.
      const top = rects.get(sidebarMarkerId("pinned-header"))?.top ?? 0;
      const delta = pointer.y - (previousY ?? pointer.y) - (top - (previousTop ?? top));
      previousY = pointer.y;
      previousTop = top;
      if (delta < 0 && pointer.y <= boundary.bottom) section = "pinned";
      else if (delta > 0 && pointer.y >= boundary.top) section = "active";

      const shelfTop =
        shelfId === null
          ? undefined
          : args.droppableContainers
              .find((container) => container.id === shelfId)
              ?.node.current?.getBoundingClientRect().top;
      // The divider itself is a slot on the far side of the source.
      const firstActive = divider + (source.section === "pinned" ? 0 : 1);
      const from = section === "pinned" ? 0 : firstActive;
      const fromShelf = source.section === "settled" || source.section === "snoozed";
      const to = section === "pinned" ? firstActive : shelf + (fromShelf ? 1 : 0);
      if (section === "pinned" || (shelfTop !== undefined && pointer.y < shelfTop)) {
        const y = collisionRect.top + collisionRect.height / 2;
        let distance = Infinity;
        for (let i = from; i < to; i++) {
          const id = sidebarListItemId(items[i]!);
          const rect = rects.get(id);
          if (!rect) continue;
          const next = Math.abs(rect.top + rect.height / 2 - y);
          if (next > distance) break;
          nearest = id;
          distance = next;
        }
      }
    }
    nearest = options.edge?.(args) ?? nearest ?? closestCenter(args)[0]?.id;
    if (nearest === undefined) return [];
    if (nearest === active.id) return [{ id: nearest }];
    const id = String(nearest);
    const valid = validity.get(id) ?? isValidTarget(id);
    validity.set(id, valid);
    return [{ id: valid ? nearest : active.id }];
  };
}

export function createSidebarSortingStrategy(input: {
  items: readonly SidebarListItem[];
  enabled?: boolean;
  pinnedOnly?: boolean;
  settledOrder: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount?: number;
  routeThreadKey?: string | null;
  snoozedThreadCount?: number;
  cardHeight?: number;
  slimHeight?: number;
}): SortingStrategy {
  if (input.enabled === false) return () => stationary;
  const { items } = input;
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];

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
    const group = groups[target.section];
    const order =
      target.section === "pinned"
        ? target.pinnedOrder
        : target.section === "settled"
          ? input.settledOrder
          : target.activeOrder;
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
      const moved =
        item.kind === "thread" && item.key === active.key && active.section !== item.section;
      if (
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
      ) {
        // Each boundary cancels the list's 1px gap with a negative margin.
        return (rect?.height ?? 0) - 1;
      }
      return item.kind === "marker" && item.marker.endsWith("placeholder")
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
    const item = items[args.index];
    if (input.pinnedOnly && (item?.kind !== "thread" || item.section !== "pinned"))
      return stationary;
    return transforms[args.index] ?? stationary;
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
  if (threadKeyEnvironmentId(input.activeKey) !== threadKeyEnvironmentId(key)) {
    return { key, rejection: "different-project" };
  }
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

// Translate an insertion gap into the row index expected by planFolderThreadReorder.
// A parent takes its subtree along. A member only changes order among its siblings.
export function resolveThreadEdge(input: {
  readonly keys: readonly string[];
  readonly activeKey: string;
  readonly targetKey: string;
  readonly after: boolean;
  readonly parentByKey: ReadonlyMap<string, string>;
  readonly groups: readonly { readonly threadKeys: readonly string[] }[];
}): string | null {
  const { keys, activeKey, targetKey, after, parentByKey, groups } = input;
  const from = keys.indexOf(activeKey);
  const to = keys.indexOf(targetKey);
  if (from < 0 || to < 0 || from === to) return null;
  const groupByKey = new Map(
    groups.flatMap((group) => group.threadKeys.map((key) => [key, group] as const)),
  );
  const visible = new Set(keys);
  const parent = (key: string) => {
    const id = parentByKey.get(key);
    return id && visible.has(id) && groupByKey.get(id) === groupByKey.get(key) ? id : null;
  };
  const activeParent = parent(activeKey);
  const activeGroup = groupByKey.get(activeKey);
  const siblingRoot = (key: string) => {
    const seen = new Set<string>();
    while (!seen.has(key)) {
      seen.add(key);
      const next = parent(key);
      if (next === activeParent) return key;
      if (next === null) break;
      key = next;
    }
    return null;
  };
  const targetGroup = groupByKey.get(targetKey);
  if (activeGroup && targetGroup && targetGroup !== activeGroup) return null;
  const root = siblingRoot(targetKey);
  if (!root || root === activeKey) return null;
  const sameBlock = (key: string) =>
    targetGroup && targetGroup !== activeGroup
      ? groupByKey.get(key) === targetGroup
      : siblingRoot(key) === root;
  let edge = to;
  const step = after ? 1 : -1;
  while (keys[edge + step] !== undefined && sameBlock(keys[edge + step]!)) edge += step;
  const gap = edge + Number(after);
  const index = gap > from ? gap - 1 : gap;
  if (index === from || siblingRoot(keys[index]!) === activeKey) return null;
  return keys[index] ?? null;
}

// Resolve the gap against the underlying rows, including collapsed members.
// Only the first member anchors a named block in the surrounding list.
export function resolveActiveGroupEdge(input: Parameters<typeof resolveThreadEdge>[0]) {
  const { keys, activeKey, targetKey, groups } = input;
  const source = groups.find((group) => group.threadKeys.includes(activeKey));
  const target = groups.find((group) => group.threadKeys.includes(targetKey));
  if (source && target && source !== target) return null;
  if (source && source === target) {
    return resolveThreadEdge({
      ...input,
      keys: keys.filter((key) => source.threadKeys.includes(key)),
      groups: [],
    });
  }
  if (!target) return resolveThreadEdge({ ...input, groups: [] });
  const anchor = keys.find((key) => target.threadKeys.includes(key));
  if (!anchor) return null;
  return resolveThreadEdge({ ...input, targetKey: anchor, groups: [] });
}

// A group can occupy non-contiguous slots in the underlying sort. Rotate only
// those slots so changing the first member doesn't move the entire block.
export function namedMemberAssignments(
  order: readonly string[],
  members: ReadonlySet<string>,
  activeKey: string,
  overKey: string,
  slots: readonly string[],
) {
  const ordered = order.filter((key) => members.has(key));
  const from = ordered.indexOf(activeKey);
  const to = ordered.indexOf(overKey);
  if (from < 0 || to < 0 || from === to) return [];
  ordered.splice(from, 1);
  ordered.splice(to, 0, activeKey);
  let index = 0;
  return order.map((id, i) => ({
    id: members.has(id) ? ordered[index++]! : id,
    orderKey: slots[i]!,
  }));
}

// Split equal timestamps inside their original interval, including the next
// nonmember as an upper bound. A plain-tier reset would sink the whole group.
export function distinctMemberSlots(order: readonly string[], keys: ReadonlyMap<string, string>) {
  const slots: string[] = [];
  let upper: string | null = null;
  for (const id of order) {
    let key = keys.get(id);
    if (!key) return null;
    const previous = slots.at(-1);
    if (previous && key <= previous) {
      if (key !== keys.get(order[slots.length - 1]!)) return null;
      if (key === previous) {
        upper = null;
        for (const other of keys.values())
          if (other > key && (!upper || other < upper)) upper = other;
      }
      const between = pinOrderKeyBetween(previous, upper);
      if (!between) return null;
      key = between;
    }
    slots.push(key);
  }
  return slots;
}
