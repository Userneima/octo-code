import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "../../components/ui/AppText";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { useStableCallback } from "../../lib/useStableCallback";
import type { ProjectFolderOrdering } from "./useThreadListV2";

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

type Drag = {
  rows: ProjectFolderOrdering["visible"];
  from: number;
  to: number;
  start: number;
  y: number;
  offset: number;
  height: number;
  top: number;
  size: number;
};

function step(d: Drag, y: number, elapsed: number): Drag {
  const local = y - d.top;
  const edge = Math.min(64, d.height / 3);
  const speed = clamp((local - d.height + edge) / edge, 1) - clamp((edge - local) / edge, 1);
  const delta = speed * elapsed * 0.55;
  const offset =
    delta > 0
      ? Math.min(d.offset + delta, Math.max(d.offset, d.rows.length * d.size - d.height))
      : Math.max(d.offset + delta, Math.min(d.offset, 0));
  const to = clamp(Math.floor((offset + local) / d.size), d.rows.length - 1);
  return { ...d, y, to, offset };
}

export function ProjectFolderDrag({
  folderKey,
  ordering,
  children,
}: {
  folderKey: string;
  ordering: ProjectFolderOrdering;
  children: ReactNode;
}) {
  const { height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [preview, setPreview] = useState<Drag | null>(null);
  const current = useRef<Drag | null>(null);
  const frame = useRef<number | null>(null);
  const stop = useStableCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    current.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop edge scrolling when the list recycles a header.
  useEffect(() => () => stop(), [stop]);
  const start = useStableCallback((y: number) => {
    const source = ordering.visible.find((row) => row.key === folderKey);
    if (!source) return;
    const rows = ordering.visible.filter((row) => row.pinned === source.pinned);
    const from = rows.indexOf(source);
    const size = Math.max(48, Math.ceil(30 * fontScale));
    const top = insets.top + 12;
    const available = Math.max(size, height - insets.bottom - top - 12);
    // Keep the grabbed title under the finger even when the compact list is shorter than the screen.
    const offset = (from + 0.5) * size - (y - top);
    const drag = { rows, from, to: from, size, height: available, top, start: y, y, offset };
    current.current = drag;
    setPreview(drag);
  });
  const update = useStableCallback((y: number) => {
    const drag = current.current;
    if (!drag || (drag.y === drag.start && Math.abs(y - drag.start) < 5)) return;
    current.current = step(drag, y, 0);
    setPreview(current.current);
    if (frame.current !== null) return;
    let last: number | undefined;
    function tick(now: number) {
      frame.current = null;
      const active = current.current;
      if (!active) return;
      const next = step(active, active.y, last === undefined ? 16 : clamp(now - last, 40));
      last = now;
      if (next.offset === active.offset) return;
      current.current = next;
      setPreview(next);
      frame.current = requestAnimationFrame(tick);
    }
    frame.current = requestAnimationFrame(tick);
  });
  const finish = useStableCallback((success: boolean) => {
    const drag = current.current;
    stop();
    setPreview(null);
    if (!success || !drag || drag.from === drag.to || drag.rows[drag.from]?.key !== folderKey)
      return;
    const rows = ordering.visible.filter((row) => row.pinned === drag.rows[drag.from]?.pinned);
    if (rows.length === drag.rows.length && rows.every((row, i) => row.key === drag.rows[i]?.key)) {
      ordering.moveTo(folderKey, drag.rows[drag.to]!.key);
    }
  });
  const { canMoveUp, canMoveDown } = ordering.availability(folderKey);
  const enabled = canMoveUp || canMoveDown;
  const gesture = useMemo(
    () =>
      // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pan creates a native recognizer.
      Gesture.Pan()
        .enabled(enabled)
        .activateAfterLongPress(350)
        .maxPointers(1)
        .shouldCancelWhenOutside(false)
        .runOnJS(true)
        .onStart((event) => start(event.absoluteY))
        .onUpdate((event) => update(event.absoluteY))
        .onEnd((event, success) => {
          if (success) update(event.absoluteY);
        })
        .onFinalize((_, success) => finish(success)),
    [enabled, start, update, finish],
  );
  return (
    <>
      <GestureDetector gesture={gesture}>
        <View collapsable={false} className="flex-1">
          {children}
        </View>
      </GestureDetector>
      {preview && preview.rows[preview.from]?.key === folderKey ? (
        <OverlayPortal>
          <FolderPreview drag={preview} />
        </OverlayPortal>
      ) : null}
    </>
  );
}

function FolderPreview({ drag: d }: { drag: Drag }) {
  const rows = [...d.rows];
  const source = rows.splice(d.from, 1)[0]!;
  rows.splice(d.to, 0, source);
  const first = Math.max(0, Math.floor(d.offset / d.size));
  return (
    <View className="absolute inset-0 bg-black/40">
      <View
        className="absolute inset-x-3 overflow-hidden rounded-2xl bg-screen"
        style={{ top: d.top, height: d.height }}
      >
        {rows.slice(first, first + Math.ceil(d.height / d.size) + 1).map((row, index) => (
          <View
            key={row.key}
            className={
              row === source
                ? "absolute inset-x-2 justify-center rounded-xl bg-foreground/10 px-4"
                : "absolute inset-x-2 justify-center px-4"
            }
            style={{ top: (index + first) * d.size - d.offset, height: d.size }}
          >
            {row !== source ? (
              <AppText numberOfLines={1} className="text-base text-foreground">
                {row.title}
              </AppText>
            ) : null}
          </View>
        ))}
        <View
          className="absolute inset-x-2 justify-center rounded-xl bg-foreground px-4"
          style={{ height: d.size, top: clamp(d.y - d.top - d.size / 2, d.height - d.size) }}
        >
          <AppText numberOfLines={1} className="font-t3-semibold text-base text-screen">
            {source.title}
          </AppText>
        </View>
      </View>
    </View>
  );
}
