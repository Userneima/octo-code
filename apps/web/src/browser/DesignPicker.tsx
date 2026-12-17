import { rememberFrame, sameRegion } from "@t3tools/client-runtime/preview/server-browser-stream";
import type {
  PreviewStreamDesignPick,
  PreviewStreamInput,
  PreviewStreamViewport,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { PreviewAnnotationSubmissionResult } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import { toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";

export type DesignPickerHandle = { receive: (result: PreviewStreamDesignPick) => void };

export function DesignPicker({
  ref,
  paintedFrame,
  canvasRef,
  viewportRef,
  pagePoint,
  send,
  finish,
}: {
  ref: Ref<DesignPickerHandle>;
  paintedFrame: RefObject<number>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  viewportRef: RefObject<PreviewStreamViewport | null>;
  pagePoint: (x: number, y: number, clamp: boolean) => { x: number; y: number } | null;
  send: (input: PreviewStreamInput) => void;
  finish: (result: PreviewAnnotationSubmissionResult | null) => void;
}) {
  const gt = useGT();
  const pending = useRef<{
    id: string;
    detail: boolean;
    frame: number;
    before: CanvasRenderingContext2D | null;
    viewport: PreviewStreamViewport | null;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlight, setHighlight] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    tag: string;
  } | null>(null);
  const reset = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    pending.current = null;
    setHighlight(null);
  };
  const fail = () => {
    reset();
    toastManager.add({ type: "error", title: gt`Could not capture the picked element` });
  };
  const exit = useEffectEvent(() => finish(null));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- intercept Escape before the panel closes and discard pending stream requests
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      exit();
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);
  const pick = (clientX: number, clientY: number, detail: boolean) => {
    if (pending.current?.detail) return;
    const point = pagePoint(clientX, clientY, false);
    if (!point) return reset();
    if (timer.current !== null) clearTimeout(timer.current);
    const requestId = randomUUID();
    pending.current = {
      id: requestId,
      detail,
      frame: paintedFrame.current,
      before: detail ? rememberFrame(canvasRef.current) : null,
      viewport: viewportRef.current,
    };
    const request = () => send({ type: "designPick", requestId, x: point.x, y: point.y, detail });
    if (detail) {
      timer.current = setTimeout(fail, 5000);
      request();
    } else {
      timer.current = setTimeout(request, 45);
    }
  };
  useImperativeHandle(ref, () => ({
    receive(result) {
      if (result.requestId !== pending.current?.id) return;
      const { detail, frame, before, viewport: requestedViewport } = pending.current;
      const { rect, element } = result;
      const canvas = canvasRef.current;
      const viewport = viewportRef.current;
      reset();
      if (!rect || !canvas || !viewport) {
        if (detail) fail();
        return;
      }
      if (!detail) {
        const fit = Math.min(
          canvas.clientWidth / canvas.width,
          canvas.clientHeight / canvas.height,
        );
        const width = canvas.width * fit;
        const height = canvas.height * fit;
        setHighlight({
          left: (canvas.clientWidth - width) / 2 + (rect.x * width) / viewport.width,
          top: (canvas.clientHeight - height) / 2 + (rect.y * height) / viewport.height,
          width: (rect.width * width) / viewport.width,
          height: (rect.height * height) / viewport.height,
          tag: result.tagName,
        });
        return;
      }
      if (
        !element ||
        requestedViewport?.width !== viewport.width ||
        requestedViewport.height !== viewport.height ||
        (frame !== paintedFrame.current && !sameRegion(before, canvas, viewport, rect))
      )
        return fail();
      const id = randomUUID();
      finish({
        submission: "attach",
        annotation: {
          id,
          pageUrl: element.pageUrl,
          pageTitle: element.pageTitle,
          comment: "",
          elements: [{ id, element, rect }],
          regions: [],
          strokes: [],
          styleChanges: [],
          screenshot: result.screenshot,
          createdAt: element.pickedAt,
        },
      });
    },
  }));
  return (
    <div
      data-design-picker=""
      className="absolute inset-0 cursor-crosshair touch-none overflow-hidden"
      onPointerMove={(event) => pick(event.clientX, event.clientY, false)}
      onPointerLeave={() => {
        if (!pending.current?.detail) reset();
      }}
      onPointerDown={(event) => event.preventDefault()}
      onPointerUp={(event) => {
        if (event.isPrimary && event.button === 0) pick(event.clientX, event.clientY, true);
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {highlight && (
        <div
          className="pointer-events-none absolute bg-primary/15 ring-2 ring-inset ring-primary"
          style={{
            left: highlight.left,
            top: highlight.top,
            width: highlight.width,
            height: highlight.height,
          }}
        >
          <span
            className="absolute left-0 rounded-sm bg-primary px-1.5 py-0.5 font-mono text-xs text-primary-foreground"
            style={{ top: highlight.top >= 22 ? -21 : 0 }}
          >
            {highlight.tag}
          </span>
        </div>
      )}
    </div>
  );
}
