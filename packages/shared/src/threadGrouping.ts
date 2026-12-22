// Fork: shared by the web sidebar and the mobile thread list.
/**
 * A user-grouped thread sits directly under its parent when both are in the same section, one
 * indent per level. A child whose parent is in another section keeps its sorted place, and a
 * chain the sorted split breaks leaves the rest in their order.
 */
export function arrangeGroupedThreads<T>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly keyOf: (thread: T) => string;
  readonly parentKeyOf: (thread: T) => string | null;
}): {
  readonly threads: ReadonlyArray<T>;
  readonly depthByKey: ReadonlyMap<string, number>;
  readonly parentKeyByKey: ReadonlyMap<string, string>;
} {
  const keys = new Set(input.threads.map(input.keyOf));
  const childrenByParent = new Map<string, T[]>();
  const roots: T[] = [];
  const detachedRoots = new Set<string>();
  for (const thread of input.threads) {
    const key = input.keyOf(thread);
    const parentKey = input.parentKeyOf(thread);
    if (parentKey === null) {
      roots.push(thread);
      continue;
    }
    if (!keys.has(parentKey)) {
      // The parent sits in another section; the child keeps its place but stays indented.
      roots.push(thread);
      detachedRoots.add(key);
      continue;
    }
    const siblings = childrenByParent.get(parentKey);
    if (siblings) siblings.push(thread);
    else childrenByParent.set(parentKey, [thread]);
  }
  const threads: T[] = [];
  const depthByKey = new Map<string, number>();
  const parentKeyByKey = new Map<string, string>();
  const visited = new Set<string>();
  const visit = (thread: T, depth: number) => {
    const key = input.keyOf(thread);
    if (visited.has(key)) return;
    visited.add(key);
    threads.push(thread);
    const parentKey = input.parentKeyOf(thread);
    if (depth > 0) depthByKey.set(key, depth);
    if (parentKey !== null) parentKeyByKey.set(key, parentKey);
    for (const child of childrenByParent.get(key) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, detachedRoots.has(input.keyOf(root)) ? 1 : 0);
  for (const thread of input.threads) visit(thread, 0);
  return { threads, depthByKey, parentKeyByKey };
}

export interface NamedThreadGroup {
  readonly id: string;
  readonly name: string;
  /** Scoped thread keys (`environmentId:threadId`), each in at most one group. */
  readonly threadKeys: readonly string[];
}

export type NamedThreadGroupEdit =
  | {
      readonly type: "create";
      readonly id: string;
      readonly name: string;
      readonly threadKeys: readonly string[];
    }
  | { readonly type: "add"; readonly id: string; readonly threadKeys: readonly string[] }
  | { readonly type: "remove-threads"; readonly threadKeys: readonly string[] }
  | { readonly type: "rename"; readonly id: string; readonly name: string }
  | { readonly type: "delete"; readonly id: string };

export type NamedThreadGroupBlock<T> =
  | { readonly kind: "thread"; readonly thread: T }
  | {
      readonly kind: "group";
      readonly group: NamedThreadGroup;
      readonly threads: readonly T[];
      readonly visibleThreads: readonly T[];
      readonly collapsed: boolean;
    };

function uniqueNonEmptyStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function sanitizeNamedThreadGroups(value: unknown): NamedThreadGroup[] {
  if (!Array.isArray(value)) return [];
  const claimedIds = new Set<string>();
  const claimedThreads = new Set<string>();
  const result: NamedThreadGroup[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name, threadKeys } = entry as Record<string, unknown>;
    if (typeof id !== "string" || typeof name !== "string") continue;
    const trimmedId = id.trim();
    const trimmedName = name.trim();
    if (trimmedId.length === 0 || trimmedName.length === 0 || claimedIds.has(trimmedId)) continue;
    const keys = uniqueNonEmptyStrings(threadKeys).filter((key) => !claimedThreads.has(key));
    if (keys.length === 0) continue;
    claimedIds.add(trimmedId);
    for (const key of keys) claimedThreads.add(key);
    result.push({ id: trimmedId, name: trimmedName, threadKeys: keys });
  }
  return result;
}

export function sameNamedThreadGroups(
  left: readonly NamedThreadGroup[],
  right: readonly NamedThreadGroup[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (a.id !== b.id || a.name !== b.name || a.threadKeys.length !== b.threadKeys.length) {
      return false;
    }
    for (let j = 0; j < a.threadKeys.length; j += 1) {
      if (a.threadKeys[j] !== b.threadKeys[j]) return false;
    }
  }
  return true;
}

export function threadKeyEnvironmentId(threadKey: string): string | null {
  const separatorIndex = threadKey.indexOf(":");
  if (separatorIndex <= 0) return null;
  return threadKey.slice(0, separatorIndex);
}

export function singleEnvironmentIdForThreadKeys(threadKeys: readonly string[]): string | null {
  let envId: string | null = null;
  for (const key of threadKeys) {
    const keyEnvId = threadKeyEnvironmentId(key);
    if (keyEnvId === null) return null;
    if (envId === null) envId = keyEnvId;
    else if (envId !== keyEnvId) return null;
  }
  return envId;
}

export function threadGroupEnvironmentId(group: NamedThreadGroup): string | null {
  return singleEnvironmentIdForThreadKeys(group.threadKeys);
}

export function filterNamedThreadGroupsForEnvironment(
  groups: readonly NamedThreadGroup[],
  environmentId: string,
): NamedThreadGroup[] {
  return sanitizeNamedThreadGroups(
    groups.map((group) => ({
      ...group,
      threadKeys: group.threadKeys.filter((key) => threadKeyEnvironmentId(key) === environmentId),
    })),
  );
}

export function mergeEnvironmentNamedThreadGroups(input: {
  readonly environmentGroups: ReadonlyArray<{
    readonly environmentId: string;
    readonly groups: readonly NamedThreadGroup[] | undefined;
  }>;
  readonly localGroups: readonly NamedThreadGroup[];
}): NamedThreadGroup[] {
  const serverOwnedEnvIds = new Set<string>();
  const serverGroups: NamedThreadGroup[] = [];
  for (const entry of input.environmentGroups) {
    if (entry.groups === undefined) continue;
    serverOwnedEnvIds.add(entry.environmentId);
    serverGroups.push(...filterNamedThreadGroupsForEnvironment(entry.groups, entry.environmentId));
  }
  const remainingLocalGroups = input.localGroups.map((group) => ({
    ...group,
    threadKeys: group.threadKeys.filter((key) => {
      const envId = threadKeyEnvironmentId(key);
      return envId === null || !serverOwnedEnvIds.has(envId);
    }),
  }));
  return sanitizeNamedThreadGroups([...serverGroups, ...remainingLocalGroups]);
}

export function replaceEnvironmentNamedThreadGroups(
  groups: readonly NamedThreadGroup[],
  environmentId: string,
  nextForEnvironment: readonly NamedThreadGroup[],
): NamedThreadGroup[] {
  const remaining = groups.map((group) => ({
    ...group,
    threadKeys: group.threadKeys.filter((key) => threadKeyEnvironmentId(key) !== environmentId),
  }));
  return sanitizeNamedThreadGroups([
    ...remaining,
    ...filterNamedThreadGroupsForEnvironment(nextForEnvironment, environmentId),
  ]);
}

export function namedThreadGroupForKey(
  groups: readonly NamedThreadGroup[],
  threadKey: string,
): NamedThreadGroup | undefined {
  return groups.find((group) => group.threadKeys.includes(threadKey));
}

export function editNamedThreadGroups(
  groups: readonly NamedThreadGroup[],
  edit: NamedThreadGroupEdit,
): NamedThreadGroup[] {
  switch (edit.type) {
    case "create": {
      const id = edit.id.trim();
      const name = edit.name.trim();
      const keys = uniqueNonEmptyStrings(edit.threadKeys);
      const envIds = new Set<string>();
      for (const key of keys) {
        const envId = threadKeyEnvironmentId(key);
        if (envId !== null) envIds.add(envId);
      }
      if (
        id.length === 0 ||
        name.length === 0 ||
        keys.length === 0 ||
        envIds.size > 1 ||
        groups.some((group) => group.id === id)
      ) {
        return [...groups];
      }
      const keySet = new Set(keys);
      const next = groups
        .map((group) => {
          const remaining = group.threadKeys.filter((key) => !keySet.has(key));
          return remaining.length === group.threadKeys.length
            ? group
            : { ...group, threadKeys: remaining };
        })
        .filter((group) => group.threadKeys.length > 0);
      next.push({ id, name, threadKeys: keys });
      return next;
    }
    case "add": {
      const targetGroup = groups.find((group) => group.id === edit.id);
      if (!targetGroup) return [...groups];
      const targetEnvId = threadGroupEnvironmentId(targetGroup);
      const keys = uniqueNonEmptyStrings(edit.threadKeys).filter(
        (key) => targetEnvId === null || threadKeyEnvironmentId(key) === targetEnvId,
      );
      if (keys.length === 0) {
        return [...groups];
      }
      const keySet = new Set(keys);
      return groups
        .map((group) => {
          if (group.id === edit.id) {
            const existing = new Set(group.threadKeys);
            const additions = keys.filter((key) => !existing.has(key));
            return additions.length === 0
              ? group
              : { ...group, threadKeys: [...group.threadKeys, ...additions] };
          }
          const remaining = group.threadKeys.filter((key) => !keySet.has(key));
          return remaining.length === group.threadKeys.length
            ? group
            : { ...group, threadKeys: remaining };
        })
        .filter((group) => group.threadKeys.length > 0);
    }
    case "remove-threads": {
      const keys = uniqueNonEmptyStrings(edit.threadKeys);
      if (keys.length === 0) return [...groups];
      const keySet = new Set(keys);
      return groups
        .map((group) => {
          const remaining = group.threadKeys.filter((key) => !keySet.has(key));
          return remaining.length === group.threadKeys.length
            ? group
            : { ...group, threadKeys: remaining };
        })
        .filter((group) => group.threadKeys.length > 0);
    }
    case "rename": {
      const name = edit.name.trim();
      if (name.length === 0) return [...groups];
      return groups.map((group) => (group.id === edit.id ? { ...group, name } : group));
    }
    case "delete":
      return groups.filter((group) => group.id !== edit.id);
  }
}

function buildGroupLookup(groups: readonly NamedThreadGroup[]): Map<string, NamedThreadGroup> {
  const byKey = new Map<string, NamedThreadGroup>();
  for (const group of groups) {
    for (const key of group.threadKeys) {
      if (!byKey.has(key)) byKey.set(key, group);
    }
  }
  return byKey;
}

export function partitionCrossFolderThreadGroups<T>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly keyOf: (thread: T) => string;
  readonly folderKeyOf: (thread: T) => string | null;
  readonly groups: readonly NamedThreadGroup[];
  readonly collapsedGroupIds: ReadonlySet<string>;
  readonly routeThreadKey: string | null;
}): {
  readonly crossFolderBlocks: Array<Extract<NamedThreadGroupBlock<T>, { kind: "group" }>>;
  readonly remainingThreads: T[];
} {
  if (input.groups.length === 0) {
    return { crossFolderBlocks: [], remainingThreads: [...input.threads] };
  }
  const groupByKey = buildGroupLookup(input.groups);
  const membersByGroupId = new Map<string, T[]>();
  const foldersByGroupId = new Map<string, Set<string>>();
  const firstOrder: NamedThreadGroup[] = [];
  const seenGroups = new Set<string>();
  for (const thread of input.threads) {
    const group = groupByKey.get(input.keyOf(thread));
    if (!group) continue;
    let members = membersByGroupId.get(group.id);
    if (!members) {
      members = [];
      membersByGroupId.set(group.id, members);
    }
    members.push(thread);
    const folderKey = input.folderKeyOf(thread);
    if (folderKey !== null) {
      let folders = foldersByGroupId.get(group.id);
      if (!folders) {
        folders = new Set<string>();
        foldersByGroupId.set(group.id, folders);
      }
      folders.add(folderKey);
    }
    if (!seenGroups.has(group.id)) {
      seenGroups.add(group.id);
      firstOrder.push(group);
    }
  }
  const crossFolderIds = new Set<string>();
  const crossFolderBlocks: Array<Extract<NamedThreadGroupBlock<T>, { kind: "group" }>> = [];
  for (const group of firstOrder) {
    if ((foldersByGroupId.get(group.id)?.size ?? 0) < 2) continue;
    crossFolderIds.add(group.id);
    const members = membersByGroupId.get(group.id)!;
    const collapsed = input.collapsedGroupIds.has(group.id);
    const visibleThreads = collapsed
      ? members.filter((member) => input.keyOf(member) === input.routeThreadKey)
      : members;
    crossFolderBlocks.push({
      kind: "group",
      group,
      threads: members,
      visibleThreads,
      collapsed,
    });
  }
  if (crossFolderIds.size === 0) {
    return { crossFolderBlocks: [], remainingThreads: [...input.threads] };
  }
  const remainingThreads = input.threads.filter((thread) => {
    const group = groupByKey.get(input.keyOf(thread));
    return group === undefined || !crossFolderIds.has(group.id);
  });
  return { crossFolderBlocks, remainingThreads };
}

export function arrangeNamedThreadGroups<T>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly keyOf: (thread: T) => string;
  readonly groups: readonly NamedThreadGroup[];
  readonly collapsedGroupIds: ReadonlySet<string>;
  readonly routeThreadKey: string | null;
}): NamedThreadGroupBlock<T>[] {
  if (input.groups.length === 0) {
    return input.threads.map((thread) => ({ kind: "thread", thread }));
  }
  const groupByKey = buildGroupLookup(input.groups);
  const membersByGroupId = new Map<string, T[]>();
  for (const thread of input.threads) {
    const group = groupByKey.get(input.keyOf(thread));
    if (!group) continue;
    let members = membersByGroupId.get(group.id);
    if (!members) {
      members = [];
      membersByGroupId.set(group.id, members);
    }
    members.push(thread);
  }
  const emitted = new Set<string>();
  const blocks: NamedThreadGroupBlock<T>[] = [];
  for (const thread of input.threads) {
    const group = groupByKey.get(input.keyOf(thread));
    if (!group) {
      blocks.push({ kind: "thread", thread });
      continue;
    }
    if (emitted.has(group.id)) continue;
    emitted.add(group.id);
    const members = membersByGroupId.get(group.id)!;
    const collapsed = input.collapsedGroupIds.has(group.id);
    const visibleThreads = collapsed
      ? members.filter((member) => input.keyOf(member) === input.routeThreadKey)
      : members;
    blocks.push({
      kind: "group",
      group,
      threads: members,
      visibleThreads,
      collapsed,
    });
  }
  return blocks;
}

export function sliceNamedThreadGroupBlocks<T>(input: {
  readonly blocks: ReadonlyArray<NamedThreadGroupBlock<T>>;
  readonly keyOf: (thread: T) => string;
  readonly folderCollapsed: boolean;
  readonly showAll: boolean;
  readonly previewCount: number;
  readonly routeThreadKey: string | null;
}): {
  readonly shownBlocks: NamedThreadGroupBlock<T>[];
  readonly visibleThreads: T[];
  readonly hiddenThreads: T[];
  readonly allThreads: T[];
  readonly canShowLess: boolean;
} {
  const allThreads = input.blocks.flatMap((block) =>
    block.kind === "thread" ? [block.thread] : block.threads,
  );
  if (input.folderCollapsed) {
    const routeThread =
      input.routeThreadKey === null
        ? undefined
        : allThreads.find((thread) => input.keyOf(thread) === input.routeThreadKey);
    const shownBlocks: NamedThreadGroupBlock<T>[] =
      routeThread === undefined ? [] : [{ kind: "thread", thread: routeThread }];
    return {
      shownBlocks,
      visibleThreads: routeThread === undefined ? [] : [routeThread],
      hiddenThreads: allThreads.filter((thread) => input.keyOf(thread) !== input.routeThreadKey),
      allThreads,
      canShowLess: false,
    };
  }
  const previewBlocks: NamedThreadGroupBlock<T>[] = [];
  const overflowBlocks: NamedThreadGroupBlock<T>[] = [];
  let slots = 0;
  for (const block of input.blocks) {
    if (slots < input.previewCount) {
      previewBlocks.push(block);
      slots += block.kind === "thread" ? 1 : block.collapsed ? 1 : block.threads.length;
    } else {
      overflowBlocks.push(block);
    }
  }
  const routeOverflowBlocks: NamedThreadGroupBlock<T>[] = [];
  for (const block of overflowBlocks) {
    if (input.routeThreadKey === null) break;
    if (block.kind === "thread") {
      if (input.keyOf(block.thread) === input.routeThreadKey) {
        routeOverflowBlocks.push(block);
      }
      continue;
    }
    if (block.threads.some((thread) => input.keyOf(thread) === input.routeThreadKey)) {
      routeOverflowBlocks.push(block);
    }
  }
  const routeOverflowSet = new Set(routeOverflowBlocks);
  const hiddenOverflowThreads = overflowBlocks
    .filter((block) => !routeOverflowSet.has(block))
    .flatMap((block) => (block.kind === "thread" ? [block.thread] : block.threads));
  const listsAll = input.showAll || hiddenOverflowThreads.length === 0;
  if (listsAll) {
    const visibleThreads = input.blocks.flatMap((block) =>
      block.kind === "thread" ? [block.thread] : block.visibleThreads,
    );
    return {
      shownBlocks: [...input.blocks],
      visibleThreads,
      hiddenThreads: [],
      allThreads,
      canShowLess: input.showAll && hiddenOverflowThreads.length > 0,
    };
  }
  const shownBlocks = [...previewBlocks, ...routeOverflowBlocks];
  const visibleThreads = shownBlocks.flatMap((block) =>
    block.kind === "thread" ? [block.thread] : block.visibleThreads,
  );
  return {
    shownBlocks,
    visibleThreads,
    hiddenThreads: hiddenOverflowThreads,
    allThreads,
    canShowLess: false,
  };
}
