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
