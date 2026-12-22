import {
  shouldLoadEarlierWhileReadingBack,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadViewport,
  type ThreadHistoryAutoLoadTransition,
} from "@t3tools/client-runtime/state/threads";

// A short feed or the initial scroll to bottom must not start downloading the
// whole thread. Only a deliberate upward drag opts into continued prefetch.
export function createHistoryReading() {
  let reading = false;
  let lastLoaded: string | null | undefined;
  return (input: {
    readonly next: ThreadHistoryAutoLoadTransition;
    readonly viewport: ThreadHistoryAutoLoadViewport;
    readonly boundary: ThreadHistoryAutoLoadBoundary;
    readonly draggedUp: boolean;
  }) => {
    const { next, viewport, boundary, draggedUp } = input;
    if (viewport.suppressed || boundary.error !== null || !boundary.hasMoreHistory) reading = false;
    else if (draggedUp) reading = true;
    else if (viewport.scrollOffset + viewport.viewportSize >= viewport.contentSize - 2)
      reading = false;
    const load =
      next.effect?.target.kind === "top" ||
      (reading &&
        next.state.phase === "idle" &&
        shouldLoadEarlierWhileReadingBack({
          viewport,
          boundary,
          lastLoadedLeadingItemId: lastLoaded,
        }));
    if (load) lastLoaded = boundary.leadingItemId;
    return load;
  };
}
