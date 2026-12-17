import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext, use } from "react";
import { create } from "zustand";

export type Side = "left" | "right";
export const splitQuery = "(min-width: 960px)";
export function opposite(side: Side) {
  return side === "left" ? "right" : "left";
}
interface Split {
  left: ScopedThreadRef;
  right: ScopedThreadRef;
  active: Side;
  maximized: boolean;
}
export const useThreadSplit = create<{
  pair: Split | null;
  single: Side;
  drop: Side | null;
}>(() => ({ pair: null, single: "left", drop: null }));

export function closeSplit(single: Side = "left") {
  useThreadSplit.setState({ pair: null, single, drop: null });
}

export function routeSplit(pair: Split, current: ScopedThreadRef): Split {
  const other = opposite(pair.active);
  if (scopedThreadKey(current) === scopedThreadKey(pair[other])) {
    return { ...pair, active: other };
  }
  return scopedThreadKey(current) === scopedThreadKey(pair[pair.active])
    ? pair
    : { ...pair, [pair.active]: current };
}

export function openBeside(current: ScopedThreadRef, next: ScopedThreadRef, side: Side) {
  const { pair } = useThreadSplit.getState();
  const active = pair ? routeSplit(pair, current) : null;
  if (scopedThreadKey(current) === scopedThreadKey(next)) return;
  if (active && scopedThreadKey(active[opposite(active.active)]) === scopedThreadKey(next)) {
    useThreadSplit.setState({ pair: { ...active, maximized: false } });
    return;
  }
  if (active?.active === side) {
    useThreadSplit.setState({ pair: { ...active, maximized: false } });
    return next;
  }
  const left = side === "left" ? next : (active?.left ?? current);
  const right = side === "right" ? next : (active?.right ?? current);
  useThreadSplit.setState({ pair: { left, right, active: opposite(side), maximized: false } });
}

export function splitDropSide(point: { x: number; y: number }) {
  const hit = document.elementFromPoint(point.x, point.y);
  if (!hit || hit.closest("[data-thread-context-drop], [data-chat-composer-overlay], form"))
    return null;
  const pane = hit.closest<HTMLElement>("[data-thread-pane]");
  if (!pane || !hit.closest("[data-chat-column]")) return null;
  const { pair } = useThreadSplit.getState();
  if (pair && !pair.maximized) return pane.dataset.threadPane === "left" ? "left" : "right";
  const bounds = pane.getBoundingClientRect();
  return point.x >= bounds.left + bounds.width / 2 ? "right" : null;
}

export const SplitPaneContext = createContext<{
  side: Side;
  passive: boolean;
  maximized: boolean;
  toggle: () => void;
  close: () => void;
} | null>(null);
export function useSplitPane() {
  return use(SplitPaneContext);
}
