import { Debouncer } from "@tanstack/react-pacer";
import { PullRequestMergeMethod } from "@t3tools/contracts";
import {
  editNamedThreadGroups,
  type NamedThreadGroup,
  type NamedThreadGroupEdit,
  sanitizeNamedThreadGroups,
} from "@t3tools/shared/threadGrouping";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";

export const PERSISTED_STATE_KEY = "t3code:ui-state:v1";
const LEGACY_PERSISTED_STATE_KEYS = [
  "t3code:renderer-state:v8",
  "t3code:renderer-state:v7",
  "t3code:renderer-state:v6",
  "t3code:renderer-state:v5",
  "t3code:renderer-state:v4",
  "t3code:renderer-state:v3",
  "codething:renderer-state:v4",
  "codething:renderer-state:v3",
  "codething:renderer-state:v2",
  "codething:renderer-state:v1",
] as const;

export interface PersistedUiState {
  projectExpandedById?: Record<string, boolean>;
  projectOrder?: string[];
  threadLastVisitedAtById?: Record<string, string>;
  collapsedProjectCwds?: string[];
  expandedProjectCwds?: string[];
  projectOrderCwds?: string[];
  defaultAdvertisedEndpointKey?: string | null;
  sidebarProjectScopeKey?: string | null;
  sidebarProjectScopeKeys?: string[];
  pullRequestMergeMethod?: string;
  arrangedFolderKeys?: string[];
  threadChildrenExpandedById?: Record<string, boolean>;
  projectGroups?: unknown;
  threadGroups?: unknown;
  collapsedThreadGroupIds?: readonly string[];
}

export interface UiProjectState {
  projectExpandedById: Record<string, boolean>;
  projectOrder: string[];
  sidebarProjectScopeKeys: string[];
  /** Boring-sidebar folders the user arranged by hand; they list threads by saved order. */
  arrangedFolderKeys: string[];
}

/** A user-named shelf of boring-sidebar project folders, such as "School" or "Work". */
export interface SidebarProjectGroup {
  readonly id: string;
  readonly name: string;
  /** Folder (logical project) keys, each in at most one group. */
  readonly projectKeys: readonly string[];
  readonly collapsed: boolean;
}

export interface UiProjectGroupState {
  projectGroups: readonly SidebarProjectGroup[];
}

export interface UiThreadGroupState {
  threadGroups: readonly NamedThreadGroup[];
  collapsedThreadGroupIds: readonly string[];
}

export interface UiThreadChildrenState {
  /** Sidebar rows the user opened or closed the subagents of; open ones list them below. */
  threadChildrenExpandedById: Record<string, boolean>;
}

export interface UiThreadState {
  threadLastVisitedAtById: Record<string, string>;
}

export interface UiEndpointState {
  defaultAdvertisedEndpointKey: string | null;
}

export interface UiPullRequestState {
  pullRequestMergeMethod: PullRequestMergeMethod;
}

export interface UiState
  extends
    UiProjectState,
    UiThreadState,
    UiEndpointState,
    UiPullRequestState,
    UiThreadChildrenState,
    UiProjectGroupState,
    UiThreadGroupState {}

const initialState: UiState = {
  projectExpandedById: {},
  projectOrder: [],
  sidebarProjectScopeKeys: [],
  arrangedFolderKeys: [],
  threadChildrenExpandedById: {},
  projectGroups: [],
  threadGroups: [],
  collapsedThreadGroupIds: [],
  threadLastVisitedAtById: {},
  defaultAdvertisedEndpointKey: null,
  pullRequestMergeMethod: "merge",
};

const LEGACY_PROJECT_CWD_PREFERENCE_PREFIX = "legacy-project-cwd:";
const LEGACY_PROJECT_EXPANSION_DEFAULT_KEY = "legacy-project-expansion-default";
let legacyKeysCleanedUp = false;

export function legacyProjectCwdPreferenceKey(cwd: string): string {
  return `${LEGACY_PROJECT_CWD_PREFERENCE_PREFIX}${normalizeProjectPathForComparison(cwd)}`;
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0),
    ),
  ];
}

function sanitizeBooleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => entry[0].length > 0 && typeof entry[1] === "boolean",
    ),
  );
}

function sanitizeOptionalKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const isPullRequestMergeMethod = Schema.is(PullRequestMergeMethod);

function sanitizeTimestampRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        entry[0].length > 0 &&
        typeof entry[1] === "string" &&
        entry[1].length > 0 &&
        Number.isFinite(Date.parse(entry[1])),
    ),
  );
}

function sanitizeProjectGroups(value: unknown): SidebarProjectGroup[] {
  if (!Array.isArray(value)) return [];
  const claimed = new Set<string>();
  return value.flatMap((entry): SidebarProjectGroup[] => {
    if (!entry || typeof entry !== "object") return [];
    const { id, name, projectKeys, collapsed } = entry as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || typeof name !== "string") return [];
    const keys = sanitizeStringArray(projectKeys).filter((key) => !claimed.has(key));
    for (const key of keys) claimed.add(key);
    return [{ id, name, projectKeys: keys, collapsed: collapsed === true }];
  });
}

export function parsePersistedState(parsed: PersistedUiState): UiState {
  const projectExpandedById =
    parsed.projectExpandedById === undefined
      ? (() => {
          const migrated: Record<string, boolean> = {};
          const collapsedProjectCwds = sanitizeStringArray(parsed.collapsedProjectCwds);
          const expandedProjectCwds = sanitizeStringArray(parsed.expandedProjectCwds);
          for (const cwd of collapsedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = false;
          }
          for (const cwd of expandedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = true;
          }
          if (!Array.isArray(parsed.collapsedProjectCwds) && expandedProjectCwds.length > 0) {
            migrated[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] = false;
          }
          return migrated;
        })()
      : sanitizeBooleanRecord(parsed.projectExpandedById);
  const projectOrder =
    parsed.projectOrder === undefined
      ? sanitizeStringArray(parsed.projectOrderCwds).map(legacyProjectCwdPreferenceKey)
      : sanitizeStringArray(parsed.projectOrder);

  return {
    projectExpandedById,
    projectOrder,
    threadLastVisitedAtById: sanitizeTimestampRecord(parsed.threadLastVisitedAtById),
    defaultAdvertisedEndpointKey: sanitizeOptionalKey(parsed.defaultAdvertisedEndpointKey),
    sidebarProjectScopeKeys: sanitizeStringArray(
      parsed.sidebarProjectScopeKeys ?? [parsed.sidebarProjectScopeKey],
    ),
    pullRequestMergeMethod: isPullRequestMergeMethod(parsed.pullRequestMergeMethod)
      ? parsed.pullRequestMergeMethod
      : initialState.pullRequestMergeMethod,
    arrangedFolderKeys: sanitizeStringArray(parsed.arrangedFolderKeys),
    threadChildrenExpandedById: sanitizeBooleanRecord(parsed.threadChildrenExpandedById),
    projectGroups: sanitizeProjectGroups(parsed.projectGroups),
    threadGroups: sanitizeNamedThreadGroups(parsed.threadGroups),
    collapsedThreadGroupIds: sanitizeStringArray(parsed.collapsedThreadGroupIds),
  };
}

function readPersistedState(): UiState {
  if (typeof window === "undefined") {
    return initialState;
  }
  try {
    const raw = window.localStorage.getItem(PERSISTED_STATE_KEY);
    if (!raw) {
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        const legacyRaw = window.localStorage.getItem(legacyKey);
        if (!legacyRaw) {
          continue;
        }
        return parsePersistedState(JSON.parse(legacyRaw) as PersistedUiState);
      }
      return initialState;
    }
    return parsePersistedState(JSON.parse(raw) as PersistedUiState);
  } catch {
    return initialState;
  }
}

export function persistState(state: UiState): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        projectExpandedById: state.projectExpandedById,
        projectOrder: state.projectOrder,
        threadLastVisitedAtById: state.threadLastVisitedAtById,
        defaultAdvertisedEndpointKey: state.defaultAdvertisedEndpointKey,
        sidebarProjectScopeKeys: state.sidebarProjectScopeKeys,
        // Older clients read only this field.
        sidebarProjectScopeKey:
          state.sidebarProjectScopeKeys.length === 1
            ? (state.sidebarProjectScopeKeys[0] ?? null)
            : null,
        pullRequestMergeMethod: state.pullRequestMergeMethod,
        arrangedFolderKeys: state.arrangedFolderKeys,
        threadChildrenExpandedById: state.threadChildrenExpandedById,
        projectGroups: state.projectGroups,
        threadGroups: state.threadGroups,
        collapsedThreadGroupIds: state.collapsedThreadGroupIds,
      } satisfies PersistedUiState),
    );
    if (!legacyKeysCleanedUp) {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        window.localStorage.removeItem(legacyKey);
      }
    }
  } catch {}
}

const debouncedPersistState = new Debouncer(persistState, { wait: 500 });

export function markThreadVisited(state: UiState, threadId: string, visitedAt: string): UiState {
  const visitedAtMs = Date.parse(visitedAt);
  if (!Number.isFinite(visitedAtMs)) {
    return state;
  }
  const previousVisitedAt = state.threadLastVisitedAtById[threadId];
  const previousVisitedAtMs = previousVisitedAt ? Date.parse(previousVisitedAt) : NaN;
  if (
    Number.isFinite(previousVisitedAtMs) &&
    Number.isFinite(visitedAtMs) &&
    previousVisitedAtMs >= visitedAtMs
  ) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: visitedAt,
    },
  };
}

export function markThreadUnread(
  state: UiState,
  threadId: string,
  latestTurnCompletedAt: string | null | undefined,
): UiState {
  if (!latestTurnCompletedAt) {
    return state;
  }
  const latestTurnCompletedAtMs = Date.parse(latestTurnCompletedAt);
  if (Number.isNaN(latestTurnCompletedAtMs)) {
    return state;
  }
  const unreadVisitedAt = new Date(latestTurnCompletedAtMs - 1).toISOString();
  if (state.threadLastVisitedAtById[threadId] === unreadVisitedAt) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: unreadVisitedAt,
    },
  };
}

function setDefaultAdvertisedEndpointKey(state: UiState, key: string | null): UiState {
  const nextKey = key && key.length > 0 ? key : null;
  if (state.defaultAdvertisedEndpointKey === nextKey) {
    return state;
  }
  return {
    ...state,
    defaultAdvertisedEndpointKey: nextKey,
  };
}

function setSidebarProjectScopeKeys(state: UiState, projectKeys: readonly string[]): UiState {
  const nextKeys = sanitizeStringArray(projectKeys);
  if (
    nextKeys.length === state.sidebarProjectScopeKeys.length &&
    nextKeys.every((key, index) => key === state.sidebarProjectScopeKeys[index])
  ) {
    return state;
  }
  return {
    ...state,
    sidebarProjectScopeKeys: nextKeys,
  };
}

function setPullRequestMergeMethod(state: UiState, method: PullRequestMergeMethod): UiState {
  return state.pullRequestMergeMethod === method
    ? state
    : { ...state, pullRequestMergeMethod: method };
}

export function resolveProjectExpanded(
  projectExpandedById: Readonly<Record<string, boolean>>,
  preferenceKeys: readonly string[],
): boolean {
  for (const key of preferenceKeys) {
    const expanded = projectExpandedById[key];
    if (expanded !== undefined) {
      return expanded;
    }
  }
  return projectExpandedById[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] ?? true;
}

function setProjectExpanded(
  state: UiState,
  projectIds: string | readonly string[],
  expanded: boolean,
): UiState {
  const ids = typeof projectIds === "string" ? [projectIds] : projectIds;
  const nextEntries = ids.filter((projectId) => state.projectExpandedById[projectId] !== expanded);
  if (nextEntries.length === 0) {
    return state;
  }
  const projectExpandedById = { ...state.projectExpandedById };
  for (const projectId of nextEntries) {
    projectExpandedById[projectId] = expanded;
  }
  return {
    ...state,
    projectExpandedById,
  };
}

export function reorderProjects(
  state: UiState,
  currentProjectOrder: readonly string[],
  draggedProjectIds: readonly string[],
  targetProjectIds: readonly string[],
): UiState {
  if (draggedProjectIds.length === 0) {
    return state;
  }
  const draggedSet = new Set(draggedProjectIds);
  const targetSet = new Set(targetProjectIds);
  if (draggedProjectIds.every((id) => targetSet.has(id))) {
    return state;
  }

  const originalTargetIndex = currentProjectOrder.findIndex((id) => targetSet.has(id));
  if (originalTargetIndex < 0) {
    return state;
  }

  const projectOrder = [...currentProjectOrder];

  const removed: string[] = [];
  let draggedBeforeTarget = 0;
  for (let i = projectOrder.length - 1; i >= 0; i--) {
    if (draggedSet.has(projectOrder[i]!)) {
      removed.unshift(projectOrder.splice(i, 1)[0]!);
      if (i < originalTargetIndex) {
        draggedBeforeTarget++;
      }
    }
  }
  if (removed.length === 0) {
    return state;
  }

  // Moving down lands after every key of a multi-checkout target, so it stays together.
  const insertIndex =
    draggedBeforeTarget > 0
      ? projectOrder.findLastIndex((id) => targetSet.has(id)) + 1
      : originalTargetIndex;
  projectOrder.splice(insertIndex, 0, ...removed);
  return {
    ...state,
    projectOrder,
  };
}

export function setFolderArranged(state: UiState, folderKey: string, arranged: boolean): UiState {
  if (state.arrangedFolderKeys.includes(folderKey) === arranged) return state;
  return {
    ...state,
    arrangedFolderKeys: arranged
      ? [...state.arrangedFolderKeys, folderKey]
      : state.arrangedFolderKeys.filter((key) => key !== folderKey),
  };
}

export function setThreadChildrenExpanded(
  state: UiState,
  threadKey: string,
  expanded: boolean,
): UiState {
  if (state.threadChildrenExpandedById[threadKey] === expanded) return state;
  return {
    ...state,
    threadChildrenExpandedById: { ...state.threadChildrenExpandedById, [threadKey]: expanded },
  };
}

export function createProjectGroup(
  state: UiState,
  group: { readonly id: string; readonly name: string },
): UiState {
  const name = group.name.trim();
  if (name.length === 0 || state.projectGroups.some((existing) => existing.id === group.id)) {
    return state;
  }
  return {
    ...state,
    projectGroups: [
      ...state.projectGroups,
      { id: group.id, name, projectKeys: [], collapsed: false },
    ],
  };
}

export function renameProjectGroup(state: UiState, groupId: string, name: string): UiState {
  const trimmed = name.trim();
  if (trimmed.length === 0) return state;
  return {
    ...state,
    projectGroups: state.projectGroups.map((group) =>
      group.id === groupId ? { ...group, name: trimmed } : group,
    ),
  };
}

/** Deleting a group keeps its projects; their folders go back among the ungrouped ones. */
export function deleteProjectGroup(state: UiState, groupId: string): UiState {
  if (!state.projectGroups.some((group) => group.id === groupId)) return state;
  return { ...state, projectGroups: state.projectGroups.filter((group) => group.id !== groupId) };
}

/** Moves a folder into a group, out of any other one; `null` leaves it ungrouped. */
export function moveProjectToGroup(
  state: UiState,
  projectKey: string,
  groupId: string | null,
): UiState {
  const current = state.projectGroups.find((group) => group.projectKeys.includes(projectKey));
  if ((current?.id ?? null) === groupId) return state;
  if (groupId !== null && !state.projectGroups.some((group) => group.id === groupId)) return state;
  return {
    ...state,
    projectGroups: state.projectGroups.map((group) =>
      group.id === groupId
        ? { ...group, projectKeys: [...group.projectKeys, projectKey] }
        : group.projectKeys.includes(projectKey)
          ? { ...group, projectKeys: group.projectKeys.filter((key) => key !== projectKey) }
          : group,
    ),
  };
}

export function setProjectGroupCollapsed(
  state: UiState,
  groupId: string,
  collapsed: boolean,
): UiState {
  const group = state.projectGroups.find((candidate) => candidate.id === groupId);
  if (!group || group.collapsed === collapsed) return state;
  return {
    ...state,
    projectGroups: state.projectGroups.map((candidate) =>
      candidate.id === groupId ? { ...candidate, collapsed } : candidate,
    ),
  };
}

function pruneCollapsedThreadGroupIds(
  groups: readonly NamedThreadGroup[],
  collapsedIds: readonly string[],
): string[] {
  const validIds = new Set(groups.map((group) => group.id));
  return collapsedIds.filter((id) => validIds.has(id));
}

export function setThreadGroups(state: UiState, groups: readonly NamedThreadGroup[]): UiState {
  const threadGroups = sanitizeNamedThreadGroups(groups);
  return {
    ...state,
    threadGroups,
    collapsedThreadGroupIds: pruneCollapsedThreadGroupIds(
      threadGroups,
      state.collapsedThreadGroupIds,
    ),
  };
}

export function applyThreadGroupEdit(state: UiState, edit: NamedThreadGroupEdit): UiState {
  const threadGroups = editNamedThreadGroups(state.threadGroups, edit);
  const autoExpandId = edit.type === "create" || edit.type === "add" ? edit.id : null;
  const collapsedThreadGroupIds = pruneCollapsedThreadGroupIds(
    threadGroups,
    autoExpandId === null
      ? state.collapsedThreadGroupIds
      : state.collapsedThreadGroupIds.filter((id) => id !== autoExpandId),
  );
  return { ...state, threadGroups, collapsedThreadGroupIds };
}

export function setThreadGroupCollapsed(
  state: UiState,
  groupId: string,
  collapsed: boolean,
): UiState {
  if (!state.threadGroups.some((group) => group.id === groupId)) return state;
  const isCollapsed = state.collapsedThreadGroupIds.includes(groupId);
  if (isCollapsed === collapsed) return state;
  return {
    ...state,
    collapsedThreadGroupIds: collapsed
      ? [...state.collapsedThreadGroupIds, groupId]
      : state.collapsedThreadGroupIds.filter((id) => id !== groupId),
  };
}

export function toggleThreadGroupCollapsed(state: UiState, groupId: string): UiState {
  return setThreadGroupCollapsed(state, groupId, !state.collapsedThreadGroupIds.includes(groupId));
}

interface UiStateStore extends UiState {
  markThreadVisited: (threadId: string, visitedAt: string) => void;
  markThreadUnread: (threadId: string, latestTurnCompletedAt: string | null | undefined) => void;
  setDefaultAdvertisedEndpointKey: (key: string | null) => void;
  setSidebarProjectScopeKeys: (projectKeys: readonly string[]) => void;
  setPullRequestMergeMethod: (method: PullRequestMergeMethod) => void;
  setProjectExpanded: (projectIds: string | readonly string[], expanded: boolean) => void;
  reorderProjects: (
    currentProjectOrder: readonly string[],
    draggedProjectIds: readonly string[],
    targetProjectIds: readonly string[],
  ) => void;
  /** fork: adopts the project order another client saved on the server. */
  setProjectOrder: (projectOrder: readonly string[]) => void;
  setFolderArranged: (folderKey: string, arranged: boolean) => void;
  setThreadChildrenExpanded: (threadKey: string, expanded: boolean) => void;
  createProjectGroup: (group: { readonly id: string; readonly name: string }) => void;
  renameProjectGroup: (groupId: string, name: string) => void;
  deleteProjectGroup: (groupId: string) => void;
  moveProjectToGroup: (projectKey: string, groupId: string | null) => void;
  setProjectGroupCollapsed: (groupId: string, collapsed: boolean) => void;
  setThreadGroups: (groups: readonly NamedThreadGroup[]) => void;
  applyThreadGroupEdit: (edit: NamedThreadGroupEdit) => void;
  setThreadGroupCollapsed: (groupId: string, collapsed: boolean) => void;
  toggleThreadGroupCollapsed: (groupId: string) => void;
}

export const useUiStateStore = create<UiStateStore>((set) => ({
  ...readPersistedState(),
  markThreadVisited: (threadId, visitedAt) =>
    set((state) => markThreadVisited(state, threadId, visitedAt)),
  markThreadUnread: (threadId, latestTurnCompletedAt) =>
    set((state) => markThreadUnread(state, threadId, latestTurnCompletedAt)),
  setDefaultAdvertisedEndpointKey: (key) =>
    set((state) => setDefaultAdvertisedEndpointKey(state, key)),
  setSidebarProjectScopeKeys: (projectKeys) =>
    set((state) => setSidebarProjectScopeKeys(state, projectKeys)),
  setPullRequestMergeMethod: (method) => set((state) => setPullRequestMergeMethod(state, method)),
  setProjectExpanded: (projectIds, expanded) =>
    set((state) => setProjectExpanded(state, projectIds, expanded)),
  reorderProjects: (currentProjectOrder, draggedProjectIds, targetProjectIds) =>
    set((state) =>
      reorderProjects(state, currentProjectOrder, draggedProjectIds, targetProjectIds),
    ),
  setProjectOrder: (projectOrder) =>
    set((state) => ({ ...state, projectOrder: [...projectOrder] })),
  setFolderArranged: (folderKey, arranged) =>
    set((state) => setFolderArranged(state, folderKey, arranged)),
  setThreadChildrenExpanded: (threadKey, expanded) =>
    set((state) => setThreadChildrenExpanded(state, threadKey, expanded)),
  createProjectGroup: (group) => set((state) => createProjectGroup(state, group)),
  renameProjectGroup: (groupId, name) => set((state) => renameProjectGroup(state, groupId, name)),
  deleteProjectGroup: (groupId) => set((state) => deleteProjectGroup(state, groupId)),
  moveProjectToGroup: (projectKey, groupId) =>
    set((state) => moveProjectToGroup(state, projectKey, groupId)),
  setProjectGroupCollapsed: (groupId, collapsed) =>
    set((state) => setProjectGroupCollapsed(state, groupId, collapsed)),
  setThreadGroups: (groups) => set((state) => setThreadGroups(state, groups)),
  applyThreadGroupEdit: (edit) => set((state) => applyThreadGroupEdit(state, edit)),
  setThreadGroupCollapsed: (groupId, collapsed) =>
    set((state) => setThreadGroupCollapsed(state, groupId, collapsed)),
  toggleThreadGroupCollapsed: (groupId) =>
    set((state) => toggleThreadGroupCollapsed(state, groupId)),
}));

useUiStateStore.subscribe((state) => debouncedPersistState.maybeExecute(state));

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", () => {
    debouncedPersistState.flush();
  });
}
