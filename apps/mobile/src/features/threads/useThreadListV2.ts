import {
  buildBoringProjectFolderScopes,
  resolveProjectFolderNewThreadProject,
  toProjectFolderGroups,
  type HomeProjectScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  resolveOlderSettledScopes,
  type ThreadListV2ProjectFolders,
} from "@t3tools/client-runtime/state/thread-list";
import { groupForProject, type ProjectGroup } from "../../lib/projectGroups";
import { type NamedThreadGroup } from "@t3tools/shared/threadGrouping";
import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { useLocale, useMessages } from "gt-react-native";
import { useMemo, useState, useSyncExternalStore } from "react";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  getThreadListV2OrderedSection,
  resolveThreadListV2SnoozePresetsByEnvironment,
  threadListInboxReturns,
  threadListV2LayoutTime,
  type ThreadListV2Item,
} from "./threadListV2";
import { computeThreadMoveAvailability } from "./threadOrder";

/**
 * Screens' select handlers read the content-only key set; a fresh one per list rebuild gave
 * every row a new handler whenever any thread shell changed. Keyed by a string, the set keeps
 * its identity until its keys change.
 */
function useKeySet(newlineSeparatedKeys: string): ReadonlySet<string> {
  return useMemo(
    () => new Set(newlineSeparatedKeys.length === 0 ? [] : newlineSeparatedKeys.split("\n")),
    [newlineSeparatedKeys],
  );
}

export function useThreadListV2SnoozePresets(
  settings: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
) {
  const resolve = useMessages();
  const locale = useLocale();
  const minute = threadListMinute(now);
  const presetsByEnvironment = useMemo(
    () => resolveThreadListV2SnoozePresetsByEnvironment(settings, minute, resolve, locale),
    [settings, minute, resolve, locale],
  );
  return { locale, presetsByEnvironment };
}

function threadListMinute(now: string) {
  return `${now.slice(0, 16)}:00.000Z`;
}

type LayoutInput = Parameters<typeof buildThreadListV2Items>[0];

const EMPTY_ENVIRONMENT_IDS: ReadonlySet<EnvironmentId> = new Set();

function reorderableSectionMask(
  ordered: ReadonlyArray<LayoutInput["threads"][number]>,
  reorderableEnvironmentIds: ReadonlySet<EnvironmentId>,
): string {
  if (ordered.length < 2) return "";
  let mask = "";
  let hasReorderable = false;
  for (const thread of ordered) {
    if (reorderableEnvironmentIds.has(thread.environmentId)) {
      mask += "1";
      hasReorderable = true;
    } else {
      mask += "0";
    }
  }
  return hasReorderable ? mask : "";
}

function reorderableEnvironmentIdsForMask(
  ordered: ReadonlyArray<LayoutInput["threads"][number]>,
  mask: string,
): ReadonlySet<EnvironmentId> {
  if (mask.length === 0) return EMPTY_ENVIRONMENT_IDS;
  const ids = new Set<EnvironmentId>();
  for (let index = 0; index < ordered.length; index += 1) {
    const thread = ordered[index];
    if (thread !== undefined && mask[index] === "1") {
      ids.add(thread.environmentId);
    }
  }
  return ids;
}

function visibleReorderSupportMask(
  items: ReadonlyArray<ThreadListV2Item>,
  pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>,
  activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>,
  workingShelfEnabled: boolean,
): string {
  let mask = "";
  let hasReorderable = false;
  for (const item of items) {
    const supported =
      !item.snoozed &&
      (item.pinned
        ? pinReorderEnvironmentIds.has(item.thread.environmentId)
        : !workingShelfEnabled && activeReorderEnvironmentIds.has(item.thread.environmentId));
    if (supported) {
      mask += "1";
      hasReorderable = true;
    } else {
      mask += "0";
    }
  }
  return hasReorderable ? mask : "";
}

function visibleReorderEnvironmentIdsForMask(
  items: ReadonlyArray<ThreadListV2Item>,
  mask: string,
): {
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
} {
  if (mask.length === 0) {
    return {
      pinReorderEnvironmentIds: EMPTY_ENVIRONMENT_IDS,
      activeReorderEnvironmentIds: EMPTY_ENVIRONMENT_IDS,
    };
  }
  const pinReorderEnvironmentIds = new Set<EnvironmentId>();
  const activeReorderEnvironmentIds = new Set<EnvironmentId>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined || mask[index] !== "1") continue;
    if (item.pinned) {
      pinReorderEnvironmentIds.add(item.thread.environmentId);
    } else {
      activeReorderEnvironmentIds.add(item.thread.environmentId);
    }
  }
  return { pinReorderEnvironmentIds, activeReorderEnvironmentIds };
}

/**
 * The React Compiler drops unread dependencies, so pass the expired-grace version through
 * this call to keep inbox updates tied to its subscription.
 */
function observeInbox(
  threads: Parameters<typeof threadListInboxReturns.observe>[0],
  _expiredGraceVersion: number,
) {
  return threadListInboxReturns.observe(threads);
}

/**
 * Shelf callbacks prevent compiler caching across the whole derivation, so each stage keeps
 * its own memo boundary to preserve the list's identity during unrelated navigation renders.
 */
export function useThreadListV2(input: {
  readonly threads: LayoutInput["threads"];
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs: LayoutInput["projectRefs"];
  readonly searchQuery: string;
  /** Threads that match the search by content, keyed like `threadSearchMatchKey`. */
  readonly searchMatches: ReadonlyMap<string, unknown>;
  readonly projectTitleByKey?: LayoutInput["projectTitleByKey"];
  readonly environmentLabelById?: LayoutInput["environmentLabelById"];
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys: ReadonlySet<string>;
  readonly settledLimit: number;
  readonly now: string;
  readonly pendingOrder: LayoutInput["pendingOrder"];
  readonly shelfPreferencesLoaded: boolean;
  readonly workingShelfEnabled: boolean;
  readonly workingShelfExpanded: boolean;
  readonly projectFolders?: ThreadListV2ProjectFolders | null;
  readonly namedGroups?: readonly ProjectGroup[] | undefined;
  readonly threadGroups?: readonly NamedThreadGroup[] | undefined;
  readonly collapsedThreadGroupIds?: ReadonlySet<string> | undefined;
  readonly snoozedShelfExpanded: boolean;
  readonly settledShelfExpanded: boolean;
  readonly selectedThreadKey: string | null;
}) {
  // Rows hold resolved text, so two builds of an unchanged row compare equal; a language switch rebuilds them.
  const messages = useMessages();
  const { threads, workingShelfEnabled, projectFolders = null } = input;
  const activeReorderDisabled = workingShelfEnabled || projectFolders !== null;
  const layoutTime = useMemo(
    () => threadListV2LayoutTime({ threads, now: input.now, searchQuery: input.searchQuery }),
    [threads, input.now, input.searchQuery],
  );
  // A thread can stop working when the threads change, or when its exit grace expires.
  const inboxVersion = useSyncExternalStore(
    threadListInboxReturns.subscribe,
    threadListInboxReturns.getSnapshot,
  );
  const inbox = useMemo(
    () =>
      observeInbox(workingShelfEnabled && projectFolders === null ? threads : null, inboxVersion),
    [threads, workingShelfEnabled, projectFolders, inboxVersion],
  );
  // Section order does not depend on reorder permissions, so host readiness updates skip re-sorting.
  const orderedReorderSections = useMemo(
    () => ({
      pinned: getThreadListV2OrderedSection({
        threads,
        section: "pinned",
        pendingOrder: input.pendingOrder,
        now: layoutTime,
        settlementEnvironmentIds: input.settlementEnvironmentIds,
        snoozeEnvironmentIds: input.snoozeEnvironmentIds,
        queuedThreadKeys: input.queuedThreadKeys,
      }),
      active: activeReorderDisabled
        ? []
        : getThreadListV2OrderedSection({
            threads,
            section: "active",
            pendingOrder: input.pendingOrder,
            now: layoutTime,
            settlementEnvironmentIds: input.settlementEnvironmentIds,
            snoozeEnvironmentIds: input.snoozeEnvironmentIds,
            queuedThreadKeys: input.queuedThreadKeys,
          }),
    }),
    [
      threads,
      input.pendingOrder,
      layoutTime,
      input.settlementEnvironmentIds,
      input.snoozeEnvironmentIds,
      input.queuedThreadKeys,
      activeReorderDisabled,
    ],
  );
  const pinnedReorderMask =
    input.pendingOrder != null
      ? ""
      : reorderableSectionMask(orderedReorderSections.pinned, input.pinReorderEnvironmentIds);
  const activeReorderMask =
    input.pendingOrder != null || activeReorderDisabled
      ? ""
      : reorderableSectionMask(orderedReorderSections.active, input.activeReorderEnvironmentIds);
  // Compute move availability per section; per-row planning is quadratic.
  const moveAvailability = useMemo(() => {
    const sectionAvailability = (
      section: "pinned" | "active",
      ordered: ReadonlyArray<LayoutInput["threads"][number]>,
      reorderMask: string,
    ) =>
      ordered.length === 0
        ? []
        : computeThreadMoveAvailability({
            allThreads: threads,
            section,
            pendingOrder: input.pendingOrder,
            reorderableEnvironmentIds: reorderableEnvironmentIdsForMask(ordered, reorderMask),
            ordered,
          });
    return new Map([
      ...sectionAvailability("pinned", orderedReorderSections.pinned, pinnedReorderMask),
      ...(activeReorderDisabled
        ? []
        : sectionAvailability("active", orderedReorderSections.active, activeReorderMask)),
    ]);
  }, [
    threads,
    input.pendingOrder,
    orderedReorderSections,
    pinnedReorderMask,
    activeReorderMask,
    activeReorderDisabled,
  ]);
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const scopes = useMemo(
    () =>
      resolveOlderSettledScopes({
        environmentIds:
          input.environmentId === null
            ? [...input.settlementEnvironmentIds]
            : [input.environmentId],
        projectRefs: input.projectRefs,
      }),
    [input.environmentId, input.projectRefs, input.settlementEnvironmentIds],
  );
  const olderSettledShelf = useOlderSettledShelf({
    scopes,
    expanded: input.settledShelfExpanded,
    // A search lists only matches, so the shelf would page forever; loaded pages stay.
    visibleCount: input.searchQuery.trim().length === 0 ? input.settledLimit : 0,
  });
  const { isListed, unloadedCount } = olderSettledShelf;
  const layout = useMemo(
    () =>
      buildThreadListV2Items({
        pendingOrder: input.pendingOrder,
        threads: threads.filter((thread) => thread.archivedAt === null),
        environmentId: input.environmentId,
        projectRefs: input.projectRefs,
        searchQuery: input.searchQuery,
        matchedThreadKeys: new Set(input.searchMatches.keys()),
        ...(input.projectTitleByKey === undefined
          ? {}
          : { projectTitleByKey: input.projectTitleByKey }),
        ...(input.environmentLabelById === undefined
          ? {}
          : { environmentLabelById: input.environmentLabelById }),
        settlementEnvironmentIds: input.settlementEnvironmentIds,
        snoozeEnvironmentIds: input.snoozeEnvironmentIds,
        queuedThreadKeys: input.queuedThreadKeys,
        settledLimit: input.settledLimit,
        now: layoutTime,
        workingShelfEnabled,
        workingShelfExpanded: input.workingShelfExpanded,
        projectFolders,
        threadGroups: input.searchQuery.trim() ? undefined : input.threadGroups,
        collapsedThreadGroupIds: input.collapsedThreadGroupIds,
        inboxReturnAt: inbox.returnedAt,
        isWorking: inbox.isWorking,
        snoozedShelfExpanded: input.snoozedShelfExpanded,
        settledShelfExpanded: input.settledShelfExpanded,
        selectedThreadKey: input.selectedThreadKey,
        isListedSettled: isListed,
        unloadedSettledCount: unloadedCount(
          threads.filter(
            (thread) =>
              thread.archivedAt === null &&
              scopes.some(
                (scope) =>
                  scope.environmentId === thread.environmentId &&
                  (scope.projectIds === null || scope.projectIds.includes(thread.projectId)),
              ),
          ),
        ),
      }),
    [
      input.pendingOrder,
      threads,
      input.environmentId,
      input.projectRefs,
      input.searchQuery,
      input.searchMatches,
      input.projectTitleByKey,
      input.environmentLabelById,
      input.settlementEnvironmentIds,
      input.snoozeEnvironmentIds,
      input.queuedThreadKeys,
      input.settledLimit,
      layoutTime,
      workingShelfEnabled,
      input.workingShelfExpanded,
      projectFolders,
      input.threadGroups,
      input.collapsedThreadGroupIds,
      inbox.returnedAt,
      inbox.isWorking,
      input.snoozedShelfExpanded,
      input.settledShelfExpanded,
      input.selectedThreadKey,
      isListed,
      unloadedCount,
      scopes,
    ],
  );
  useOlderSettledShelfGrowth(olderSettledShelf, layout.listedSettledThreads);
  const contentOnlyThreadKeys = useKeySet([...layout.contentOnlyThreadKeys].sort().join("\n"));
  const pendingTasks = useMemo(() => {
    const scopedProjectKeys =
      input.projectRefs == null
        ? null
        : new Set(
            input.projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId)),
          );
    const searchQuery = input.searchQuery.trim().toLocaleLowerCase();
    return input.pendingTasks.filter(
      (pendingTask) =>
        (input.environmentId === null || pendingTask.environmentId === input.environmentId) &&
        (scopedProjectKeys === null ||
          scopedProjectKeys.has(
            scopedProjectKey(pendingTask.environmentId, pendingTask.projectId),
          )) &&
        (searchQuery.length === 0 || pendingTask.title.toLocaleLowerCase().includes(searchQuery)),
    );
  }, [input.projectRefs, input.searchQuery, input.pendingTasks, input.environmentId]);
  const visibleReorderMask = visibleReorderSupportMask(
    layout.items,
    input.pinReorderEnvironmentIds,
    input.activeReorderEnvironmentIds,
    activeReorderDisabled,
  );
  const folderReorderEnvironmentIds =
    projectFolders !== null && input.pendingOrder == null
      ? input.activeReorderEnvironmentIds
      : undefined;
  const items = useMemo(() => {
    const visibleReorderEnvironmentIds = visibleReorderEnvironmentIdsForMask(
      layout.items,
      visibleReorderMask,
    );
    return buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks,
      projectFolders: layout.projectFolders,
      crossFolderThreadGroups: layout.crossFolderThreadGroups,
      folderThreadGroupBlocks: layout.folderThreadGroupBlocks,
      flatActiveThreadGroupBlocks: layout.flatActiveThreadGroupBlocks,
      namedGroups:
        input.searchQuery.trim() || input.projectRefs !== null ? undefined : input.namedGroups,
      selectedThreadKey: input.selectedThreadKey,
      workingCount: layout.workingCount,
      workingShelfExpanded: input.workingShelfExpanded,
      workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
      snoozedCount: layout.snoozedCount,
      snoozedShelfExpanded: input.snoozedShelfExpanded,
      snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
      settledCount: layout.settledCount,
      settledShelfExpanded: input.settledShelfExpanded,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
      snoozeLabelNow: threadListMinute(input.now),
      snoozeEnvironmentIds: input.snoozeEnvironmentIds,
      pinReorderEnvironmentIds: visibleReorderEnvironmentIds.pinReorderEnvironmentIds,
      activeReorderEnvironmentIds: visibleReorderEnvironmentIds.activeReorderEnvironmentIds,
      workingShelfEnabled: activeReorderDisabled,
      ...(folderReorderEnvironmentIds ? { folderReorderEnvironmentIds } : {}),
      queuedThreadKeys: input.queuedThreadKeys,
      moveAvailability,
      shelfPreferencesLoading: !input.shelfPreferencesLoaded,
      resolve: messages,
    });
  }, [
    layout,
    input.namedGroups,
    input.searchQuery,
    input.projectRefs,
    input.selectedThreadKey,
    pendingTasks,
    input.workingShelfExpanded,
    input.snoozedShelfExpanded,
    input.settledShelfExpanded,
    input.now,
    input.snoozeEnvironmentIds,
    visibleReorderMask,
    activeReorderDisabled,
    folderReorderEnvironmentIds,
    input.queuedThreadKeys,
    moveAvailability,
    input.shelfPreferencesLoaded,
    messages,
  ]);
  // Recycled folder headers keep their menu handlers until the list sees a new order.
  const visibleFolderOrder = JSON.stringify(layout.projectFolders?.map((folder) => folder.key));
  return { layout, items, contentOnlyThreadKeys, olderSettledShelf, visibleFolderOrder };
}

const EMPTY_PROJECT_SCOPES: ReadonlyMap<string, HomeProjectScope> = new Map();

/** fork: saved order entries are physical project keys, the same ones desktop drags. */
function scopeOrderKeys(scope: HomeProjectScope): ReadonlyArray<string> {
  return scope.projects.map(getProjectOrderKey);
}

/** Also matches the folder key the phone saved before the order was shared. */
const scopeRankKeys = (scope: HomeProjectScope) => [scope.key, ...scopeOrderKeys(scope)];

/** fork: applies the saved folder order within the pinned and unpinned groups; unsaved folders lead. */
function orderProjectFolderScopes(
  scopes: ReadonlyArray<HomeProjectScope>,
  order: ReadonlyArray<string> | null,
): ReadonlyArray<HomeProjectScope> {
  if (order === null || order.length === 0) return scopes;
  const rank = new Map(order.map((key, index) => [key, index] as const));
  const scopeRank = new Map<string, number>();
  for (const scope of scopes) {
    const ranks = scopeRankKeys(scope).flatMap((key) => rank.get(key) ?? []);
    if (ranks.length > 0) scopeRank.set(scope.key, Math.min(...ranks));
  }
  const arrange = (group: ReadonlyArray<HomeProjectScope>) => [
    ...group.filter((scope) => !scopeRank.has(scope.key)),
    ...group
      .filter((scope) => scopeRank.has(scope.key))
      .sort((left, right) => scopeRank.get(left.key)! - scopeRank.get(right.key)!),
  ];
  const open = scopes.filter((scope) => !scope.archived);
  return [
    ...arrange(open.filter((scope) => scope.pinned)),
    ...arrange(open.filter((scope) => !scope.pinned)),
    ...scopes.filter((scope) => scope.archived),
  ];
}

export interface ProjectFolderOrdering {
  readonly visible: ReadonlyArray<HomeProjectScope>;
  readonly moveTo: (folderKey: string, targetKey: string) => void;
  readonly availability: (folderKey: string) => {
    readonly canMoveUp: boolean;
    readonly canMoveDown: boolean;
  };
  readonly move: (folderKey: string, direction: "up" | "down") => void;
  /** Present once folders keep a saved order; returns them to latest-activity order. */
  readonly reset: (() => void) | undefined;
}

export function useThreadListProjectFolders(input: {
  readonly enabled: boolean;
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly filterScope: HomeProjectScope | null;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly arrangedKeys: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
  readonly savedOrder?: ReadonlyArray<string> | null;
  readonly onSaveOrder?: (keys: ReadonlyArray<string>) => void;
  /** This device lists folders by latest activity; moves still keep the saved order's other keys. */
  readonly byActivity?: boolean;
}) {
  const savedOrder = input.savedOrder ?? null;
  const appliedOrder = input.byActivity === true ? null : savedOrder;
  const onSaveOrder = input.onSaveOrder;
  const {
    enabled,
    projectScopes,
    threads,
    filterScope,
    collapsedKeys,
    arrangedKeys,
    selectedThreadKey,
  } = input;
  const [showAllKeys, setShowAllKeys] = useState<ReadonlySet<string>>(() => new Set());
  const scopeByKey = useMemo(() => {
    if (!enabled) return EMPTY_PROJECT_SCOPES;
    const scopes = filterScope !== null ? [filterScope] : projectScopes;
    return new Map(scopes.map((scope) => [scope.key, scope] as const));
  }, [enabled, projectScopes, filterScope]);
  const orderedScopes = useMemo(
    () =>
      enabled
        ? orderProjectFolderScopes(
            buildBoringProjectFolderScopes({ projectScopes, threads, filterScope }),
            filterScope === null ? appliedOrder : null,
          )
        : [],
    [enabled, projectScopes, threads, filterScope, appliedOrder],
  );
  const projectFolders = useMemo((): ThreadListV2ProjectFolders | null => {
    if (!enabled) return null;
    return {
      groups: toProjectFolderGroups(orderedScopes, filterScope !== null),
      collapsedKeys,
      showAllKeys,
      arrangedKeys,
    };
  }, [enabled, orderedScopes, filterScope, collapsedKeys, showAllKeys, arrangedKeys]);
  const openScopes = orderedScopes.filter((scope) => !scope.archived);
  // Moves step between folders the list shows: unpinned folders without active threads are hidden.
  const folderOrderingFor = (
    visibleKeys: ReadonlyArray<string>,
    folderKey?: string,
    groups?: readonly ProjectGroup[],
  ): ProjectFolderOrdering | null => {
    if (!enabled || filterScope !== null || !onSaveOrder) return null;
    const shown = new Set(visibleKeys);
    const section = groups && folderKey ? groupForProject(groups, folderKey) : undefined;
    const visible = openScopes.filter(
      (scope) =>
        shown.has(scope.key) && (!groups || groupForProject(groups, scope.key) === section),
    );
    const neighbor = (folderKey: string, direction: "up" | "down") => {
      const index = visible.findIndex((scope) => scope.key === folderKey);
      const next = visible[index + (direction === "up" ? -1 : 1)];
      // Pinned folders stay above the rest, so a move never crosses that boundary.
      return index >= 0 && next && next.pinned === visible[index]!.pinned ? next : null;
    };
    const moveTo = (folderKey: string, targetKey: string) => {
      const from = visible.findIndex((scope) => scope.key === folderKey);
      const to = visible.findIndex((scope) => scope.key === targetKey);
      const moved = visible[from];
      const target = visible[to];
      if (!moved || !target || from === to || moved.pinned !== target.pinned) return;
      const scopes = openScopes.filter((scope) => scope.key !== folderKey);
      scopes.splice(scopes.indexOf(target) + (from < to ? 1 : 0), 0, moved);
      onSaveOrder(scopes.flatMap(scopeOrderKeys));
    };
    return {
      visible,
      moveTo,
      availability: (folderKey) => ({
        canMoveUp: neighbor(folderKey, "up") !== null,
        canMoveDown: neighbor(folderKey, "down") !== null,
      }),
      move: (folderKey, direction) => {
        const target = neighbor(folderKey, direction);
        if (target) moveTo(folderKey, target.key);
      },
      reset: appliedOrder !== null && appliedOrder.length > 0 ? () => onSaveOrder([]) : undefined,
    };
  };
  const selectedThread =
    selectedThreadKey === null
      ? undefined
      : threads.find((t) => scopedThreadKey(t.environmentId, t.id) === selectedThreadKey);
  const preferredProjectRef = selectedThread
    ? { environmentId: selectedThread.environmentId, projectId: selectedThread.projectId }
    : null;
  const toggleShowAll = (folderKey: string) =>
    setShowAllKeys((current) => {
      const next = new Set(current);
      if (!next.delete(folderKey)) next.add(folderKey);
      return next;
    });
  return {
    projectFolders,
    folderOrderingFor,
    scopeByKey,
    preferredProjectKey: preferredProjectRef
      ? scopedProjectKey(preferredProjectRef.environmentId, preferredProjectRef.projectId)
      : null,
    toggleShowAll,
    resolveNewThreadProject: (
      scope: HomeProjectScope,
      canOperate: (environmentId: EnvironmentId) => boolean,
    ): EnvironmentProject | undefined =>
      resolveProjectFolderNewThreadProject({ scope, preferredProjectRef, canOperate }),
  };
}
