import type { AssistantCitation, ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";

/** Fork: a passage of an assistant reply the reader pinned, kept on this device only. */
export interface ThreadPin {
  readonly id: string;
  readonly citation: AssistantCitation;
  readonly pinnedAt: string;
}

interface ThreadPinsStore {
  readonly pinsByThread: Readonly<Record<string, ReadonlyArray<ThreadPin>>>;
  readonly add: (citation: AssistantCitation) => void;
  readonly remove: (threadRef: ScopedThreadRef, pinId: string) => void;
}

const threadKey = (threadRef: ScopedThreadRef) =>
  `${threadRef.environmentId}\u0000${threadRef.threadId}`;

const EMPTY_PINS: ReadonlyArray<ThreadPin> = [];

const useThreadPinsStore = create<ThreadPinsStore>()(
  persist(
    (set) => ({
      pinsByThread: {},
      add: (citation) =>
        set((state) => {
          const key = threadKey(citation);
          const pins = state.pinsByThread[key] ?? EMPTY_PINS;
          // Pinning the same passage twice keeps one pin. HTML render selections all start at 0,
          // so offsets alone would merge different passages of the same length.
          if (
            pins.some(
              (pin) =>
                pin.citation.messageId === citation.messageId &&
                pin.citation.start === citation.start &&
                pin.citation.end === citation.end &&
                pin.citation.text === citation.text,
            )
          ) {
            return state;
          }
          const pin = { id: randomUUID(), citation, pinnedAt: new Date().toISOString() };
          return { pinsByThread: { ...state.pinsByThread, [key]: [...pins, pin] } };
        }),
      remove: (threadRef, pinId) =>
        set((state) => {
          const key = threadKey(threadRef);
          const pins = (state.pinsByThread[key] ?? EMPTY_PINS).filter((pin) => pin.id !== pinId);
          const { [key]: _removed, ...rest } = state.pinsByThread;
          return { pinsByThread: pins.length > 0 ? { ...rest, [key]: pins } : rest };
        }),
    }),
    {
      name: "t3code:fork-thread-pins:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ pinsByThread: state.pinsByThread }),
    },
  ),
);

export function useThreadPins(threadRef: ScopedThreadRef): ReadonlyArray<ThreadPin> {
  return useThreadPinsStore((state) => state.pinsByThread[threadKey(threadRef)] ?? EMPTY_PINS);
}

export function readThreadPins(threadRef: ScopedThreadRef): ReadonlyArray<ThreadPin> {
  return useThreadPinsStore.getState().pinsByThread[threadKey(threadRef)] ?? EMPTY_PINS;
}

export function pinAssistantText(citation: AssistantCitation): void {
  useThreadPinsStore.getState().add(citation);
}

export function unpinAssistantText(threadRef: ScopedThreadRef, pinId: string): void {
  useThreadPinsStore.getState().remove(threadRef, pinId);
}
