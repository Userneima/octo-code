import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

/** Each action button is `w-[4.75rem]`; keep this in step with their classes. */
export const SIDEBAR_SWIPE_ACTION_WIDTH = 76;
const SIDEBAR_SWIPE_OPEN_DISTANCE = 48;
const SIDEBAR_SWIPE_DIRECTION_RATIO = 1.2;
// dnd-kit activates a sidebar drag at 6px, so the direction is decided by 8px.
const SIDEBAR_SWIPE_AXIS_SLOP = 8;
const SIDEBAR_SWIPE_FULL_RATIO = 0.6;
// Past the revealed rail, a full swipe needs this much further travel.
const SIDEBAR_SWIPE_FULL_MARGIN = 44;
const SIDEBAR_SWIPE_TRANSITION_MS = 160;
const SIDEBAR_SWIPE_TRANSITION = `transform ${SIDEBAR_SWIPE_TRANSITION_MS}ms ease-out`;

interface SwipeGesture {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly startOffset: number;
  readonly width: number;
  readonly openWidth: number;
  axis: "undecided" | "horizontal" | "vertical";
}

interface TransitionCleanup {
  current: (() => void) | null;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), maximum);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function applyTransform(element: HTMLElement, offset: number) {
  element.style.transform = offset > 0 ? `translate3d(${-offset}px, 0, 0)` : "";
}

/**
 * Moves the row to its settled position with a short transition, then restores whatever
 * transition the row's classes carry.
 */
function settleRowTransform(element: HTMLElement, offset: number, cleanup: TransitionCleanup) {
  cleanup.current?.();
  cleanup.current = null;
  if (prefersReducedMotion()) {
    element.style.removeProperty("transition");
    applyTransform(element, offset);
    return;
  }
  element.style.transition = SIDEBAR_SWIPE_TRANSITION;
  applyTransform(element, offset);
  const restore = () => {
    element.style.removeProperty("transition");
    cleanup.current?.();
    cleanup.current = null;
  };
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target === element && event.propertyName === "transform") restore();
  };
  const timeout = window.setTimeout(restore, SIDEBAR_SWIPE_TRANSITION_MS + 60);
  element.addEventListener("transitionend", onTransitionEnd);
  cleanup.current = () => {
    window.clearTimeout(timeout);
    element.removeEventListener("transitionend", onTransitionEnd);
  };
}

function resolveRelease(
  offset: number,
  width: number,
  openWidth: number,
): "primary" | "open" | "closed" {
  if (offset <= 0) return "closed";
  // Revealing the rail (or dragging an open row further) must never count as a full swipe.
  if (offset >= Math.max(width * SIDEBAR_SWIPE_FULL_RATIO, openWidth + SIDEBAR_SWIPE_FULL_MARGIN)) {
    return "primary";
  }
  return offset >= SIDEBAR_SWIPE_OPEN_DISTANCE ? "open" : "closed";
}

/**
 * Swipe-left actions for one sidebar thread row, touch only. The offset is written straight to
 * the row element during the gesture so pointer moves do not re-render the row; state changes
 * once the gesture settles.
 */
export function useSidebarSwipeRow(input: {
  enabled: boolean;
  /** How far the row slides to show its actions; one button plus snooze when offered. */
  openWidth: number;
  onPrimary: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const elementRef = useRef<HTMLElement | null>(null);
  const gestureRef = useRef<SwipeGesture | null>(null);
  const gestureDetachRef = useRef<(() => void) | null>(null);
  const openDetachRef = useRef<(() => void) | null>(null);
  const transitionCleanupRef = useRef<(() => void) | null>(null);
  const previousOpenWidthRef = useRef(input.openWidth);
  const wasOpenRef = useRef(false);
  const suppressClickRef = useRef(false);
  const onPrimary = useStableCallback(input.onPrimary);

  // The row can no longer swipe: drop the rail and its listeners before the effect resets the offset.
  if (!input.enabled && open) setOpen(false);

  const detachOpenListeners = () => {
    openDetachRef.current?.();
    openDetachRef.current = null;
  };

  const detachGestureListeners = () => {
    gestureDetachRef.current?.();
    gestureDetachRef.current = null;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- settles the row's transform after opening, closing, an action change, or losing permission; a gesture owns it until it releases.
  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    const element = elementRef.current;
    if (!open) {
      openDetachRef.current?.();
      openDetachRef.current = null;
      if (wasOpen && element !== null) settleRowTransform(element, 0, transitionCleanupRef);
      return;
    }
    if (element === null) return;
    if (!wasOpen) {
      previousOpenWidthRef.current = input.openWidth;
      return;
    }
    if (previousOpenWidthRef.current !== input.openWidth) {
      previousOpenWidthRef.current = input.openWidth;
      settleRowTransform(element, input.openWidth, transitionCleanupRef);
    }
  }, [open, input.openWidth]);

  const openRow = () => {
    setOpen(true);
    const element = elementRef.current;
    if (element !== null) settleRowTransform(element, input.openWidth, transitionCleanupRef);
    if (openDetachRef.current !== null) return;
    const closeOutside = (event: PointerEvent) => {
      const element = elementRef.current;
      const container = element?.closest("[data-sidebar-swipe-container]") ?? element;
      if (container !== null && event.target instanceof Node && container.contains(event.target)) {
        return;
      }
      setOpen(false);
    };
    const closeOnScroll = (event: Event) => {
      const element = elementRef.current;
      // The chat behind the sidebar scrolls on its own; only the list holding this row closes it.
      if (element !== null && event.target instanceof Node && event.target.contains(element)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("scroll", closeOnScroll, { capture: true, passive: true });
    document.addEventListener("keydown", closeOnEscape, true);
    openDetachRef.current = () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("scroll", closeOnScroll, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  };

  const close = () => {
    setOpen(false);
  };

  const finishGesture = (event: PointerEvent | null, cancelled: boolean) => {
    const gesture = gestureRef.current;
    if (gesture === null) return;
    gestureRef.current = null;
    detachGestureListeners();
    setDragging(false);
    if (gesture.axis !== "horizontal") return;
    suppressClickRef.current = true;
    const element = elementRef.current;
    if (cancelled || event === null) {
      if (element !== null) {
        settleRowTransform(element, open ? gesture.openWidth : 0, transitionCleanupRef);
      }
      return;
    }
    const offset = clamp(gesture.startOffset - (event.clientX - gesture.startX), 0, gesture.width);
    const release = resolveRelease(offset, gesture.width, gesture.openWidth);
    if (release === "primary") {
      setOpen(false);
      if (element !== null) settleRowTransform(element, 0, transitionCleanupRef);
      onPrimary();
      return;
    }
    if (release === "open") {
      openRow();
      return;
    }
    setOpen(false);
    if (element !== null) settleRowTransform(element, 0, transitionCleanupRef);
  };

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (!event.isPrimary) return;
    // Reset before the type check so a touch swipe cannot swallow the next mouse click.
    suppressClickRef.current = false;
    if (!input.enabled || event.pointerType !== "touch") return;
    if (gestureRef.current !== null) return;
    const element = elementRef.current;
    if (element === null) return;
    const width = element.getBoundingClientRect().width;
    if (width <= 0) return;
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffset: open ? input.openWidth : 0,
      width,
      openWidth: input.openWidth,
      axis: "undecided",
    };
    const move = (moveEvent: PointerEvent) => {
      const gesture = gestureRef.current;
      if (gesture === null || moveEvent.pointerId !== gesture.pointerId) return;
      const dx = moveEvent.clientX - gesture.startX;
      const dy = moveEvent.clientY - gesture.startY;
      if (gesture.axis === "undecided") {
        if (Math.hypot(dx, dy) < SIDEBAR_SWIPE_AXIS_SLOP) {
          // Hold the drag off until the gesture says whether it is a scroll or a swipe.
          moveEvent.stopImmediatePropagation();
          return;
        }
        if (Math.abs(dx) < Math.abs(dy) * SIDEBAR_SWIPE_DIRECTION_RATIO) {
          // A scroll owns this pointer now; the next touch must start a fresh gesture.
          gestureRef.current = null;
          detachGestureListeners();
          return;
        }
        gesture.axis = "horizontal";
        transitionCleanupRef.current?.();
        transitionCleanupRef.current = null;
        element.style.transition = "none";
        setDragging(true);
      }
      if (gesture.axis !== "horizontal") return;
      moveEvent.stopImmediatePropagation();
      if (moveEvent.cancelable) moveEvent.preventDefault();
      applyTransform(element, clamp(gesture.startOffset - dx, 0, gesture.width));
    };
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== gestureRef.current?.pointerId) return;
      finishGesture(endEvent, false);
    };
    const cancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== gestureRef.current?.pointerId) return;
      finishGesture(cancelEvent, true);
    };
    document.addEventListener("pointermove", move, { capture: true, passive: false });
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", cancel, true);
    gestureDetachRef.current = () => {
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", cancel, true);
    };
  };

  const handleRowClick = (event: ReactMouseEvent<HTMLElement>, onClick: () => void) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    onClick();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document listeners exist only while this row is open or swiping; unmounting must remove them.
  useEffect(
    () => () => {
      gestureRef.current = null;
      openDetachRef.current?.();
      gestureDetachRef.current?.();
      transitionCleanupRef.current?.();
    },
    [],
  );

  return {
    isOpen: open,
    isDragging: dragging,
    setRowElement: (element: HTMLElement | null) => {
      elementRef.current = element;
    },
    handlePointerDown,
    handleRowClick,
    close,
    holdOpen: detachOpenListeners,
  };
}
