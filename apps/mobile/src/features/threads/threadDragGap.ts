export function threadDragGapOffset(
  rowOffset: number,
  sourceOffset: number,
  sourceHeight: number,
  insertionOffset: number,
): number {
  if (rowOffset === sourceOffset) return 0;
  if (insertionOffset <= sourceOffset) {
    return rowOffset >= insertionOffset && rowOffset < sourceOffset ? sourceHeight : 0;
  }
  return rowOffset > sourceOffset && rowOffset < insertionOffset ? -sourceHeight : 0;
}

// The planner takes an item index after removal, while a drag lands between items.
export function folderDropOverKey(
  keys: readonly string[],
  source: string,
  target: string,
  placement: "before" | "after",
) {
  const from = keys.indexOf(source);
  const to = keys.indexOf(target);
  if (from < 0 || to < 0) return null;
  const gap = to + (placement === "after" ? 1 : 0);
  const over = keys[gap > from ? gap - 1 : gap];
  return over && over !== source ? over : null;
}
