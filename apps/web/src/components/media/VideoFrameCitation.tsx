import { useGT } from "gt-react";
import { MaximizeIcon, MinimizeIcon, PencilIcon, QuoteIcon, XIcon } from "lucide-react";
import { createContext, useState } from "react";
import { ImageAnnotationOverlay } from "../chat/ImageAnnotationOverlay";
import { ZoomableImageNaturalSize } from "../chat/ZoomableImage";
import { Button } from "../ui/button";

type CiteFrame = (
  read: () => Promise<File>,
  citation: string,
  onAttached?: () => void,
) => Promise<void>;
export const VideoFrameContext = createContext<CiteFrame | undefined>(undefined);

function timestamp(seconds: number) {
  const ms = Math.round(seconds * 1000);
  return (
    [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
}

async function capture(video: HTMLVideoElement, name: string, failure: string, draw: boolean) {
  if (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
    throw new Error(failure);
  const canvas = document.createElement("canvas");
  // A four-pixel pen on an enlarged low-resolution clip can disappear when flattened at source size.
  const longest = Math.max(video.videoWidth, video.videoHeight);
  const scale = Math.min(1920, Math.max(draw ? 1280 : 0, longest)) / longest;
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(failure);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.94),
  ).catch(() => null);
  if (!blob) throw new Error(failure);
  return {
    file: new File([blob], name, { type: blob.type }),
    width: canvas.width,
    height: canvas.height,
  };
}

type Frame = Awaited<ReturnType<typeof capture>> & { citation: string; player: HTMLElement };

export function VideoFrameCitation({
  name,
  cite,
  paused,
  fullscreen,
  toggleFullscreen,
  onAttached,
}: {
  name: string;
  cite: CiteFrame;
  paused: boolean;
  fullscreen: boolean;
  toggleFullscreen: ((target: HTMLElement) => void) | undefined;
  onAttached?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [frame, setFrame] = useState<Frame | null>(null);
  const failure = gt`Can't capture this frame. Wait for the video to load or try a local copy.`;
  const attach = async (player: HTMLElement, read: () => Promise<File>, citation: string) => {
    let accepted = false;
    await cite(read, citation, () => {
      accepted = true;
      if (!player.isConnected) return;
      if (document.fullscreenElement === player) void document.exitFullscreen().catch(() => {});
      setFrame(null);
      onAttached?.();
    });
    return accepted;
  };
  const quote = (button: HTMLButtonElement, draw: boolean) => {
    const player = button.closest<HTMLElement>("[data-video-player]");
    const video = player?.querySelector("video");
    if (!player || !video || busy) return;
    video.pause();
    const time = timestamp(video.currentTime);
    const basename =
      name
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/[\r\n]/g, " ")
        .slice(-64) || "frame";
    const filename = basename + "-" + time.replaceAll(":", "-") + ".jpg";
    const citation = "[" + name.replace(/[\r\n]/g, " ") + " @ " + time + "] ";
    setBusy(true);
    setFailed(false);
    const read = () => capture(video, filename, failure, draw);
    const work = draw
      ? read().then((image) => setFrame({ ...image, citation, player }))
      : attach(player, async () => (await read()).file, citation).then((ok) => setFailed(!ok));
    void work.catch(() => setFailed(true)).finally(() => setBusy(false));
  };
  const fullscreenButton = toggleFullscreen ? (
    <Button
      variant="overlay"
      size="icon-sm"
      aria-label={fullscreen ? gt`Exit full screen` : gt`Open full screen`}
      onClick={(event) => toggleFullscreen(event.currentTarget)}
    >
      {fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
    </Button>
  ) : null;
  return (
    <>
      {fullscreenButton ? (
        <span
          className="absolute right-3 bottom-16 z-10 supports-[selector(::-webkit-media-controls-panel)]:bottom-9"
          onClick={(event) => event.stopPropagation()}
        >
          {fullscreenButton}
        </span>
      ) : null}
      <span
        className="absolute top-2 right-2 z-10 flex items-center gap-1"
        onClick={(event) => event.stopPropagation()}
      >
        {failed ? (
          <span role="alert" className="rounded bg-black/80 px-2 py-1 text-xs text-white">
            {failure}
          </span>
        ) : null}
        {paused ? (
          <>
            <Button
              variant="overlay"
              size="icon-sm"
              aria-label={gt`Draw on image`}
              title={gt`Draw on image`}
              disabled={busy}
              onClick={(event) => quote(event.currentTarget, true)}
            >
              <PencilIcon />
            </Button>
            <Button
              variant="overlay"
              size="sm"
              disabled={busy}
              onClick={(event) => quote(event.currentTarget, false)}
            >
              <QuoteIcon />
              {gt`Quote frame`}
            </Button>
          </>
        ) : null}
        {fullscreenButton}
        {frame ? <FrameEditor frame={frame} cancel={() => setFrame(null)} attach={attach} /> : null}
      </span>
    </>
  );
}

function openEditor(node: HTMLDialogElement | null) {
  if (!node) return;
  node.showModal();
  return () => node.close();
}

function FrameEditor({
  frame,
  cancel,
  attach,
}: {
  frame: Frame;
  cancel: () => void;
  attach: (player: HTMLElement, read: () => Promise<File>, citation: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [saving, setSaving] = useState(false);

  return (
    <dialog
      ref={openEditor}
      aria-label={gt`Draw on image`}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) cancel();
      }}
      onKeyDown={(event) => {
        if (event.key.startsWith("Arrow")) event.stopPropagation();
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-black p-0 text-white open:flex open:items-center open:justify-center"
    >
      <span className="absolute top-2 right-2 z-20">
        <Button
          variant="overlay"
          size="icon-sm"
          aria-label={gt`Cancel`}
          disabled={saving}
          onClick={cancel}
        >
          <XIcon />
        </Button>
      </span>
      <span
        className="relative mt-16 block [--frame-toolbar:5rem] max-sm:mt-28 max-sm:[--frame-toolbar:8rem]"
        style={{
          width: `min(100vw, calc((100dvh - var(--frame-toolbar)) * ${frame.width / frame.height}))`,
          aspectRatio: frame.width / frame.height,
        }}
      >
        <img
          className="block size-full"
          alt={frame.file.name}
          ref={(image) => {
            if (!image) return;
            const url = URL.createObjectURL(frame.file);
            image.src = url;
            return () => URL.revokeObjectURL(url);
          }}
        />
        <ZoomableImageNaturalSize value={{ width: frame.width, height: frame.height }}>
          <ImageAnnotationOverlay
            quoteFrame
            target={{
              file: frame.file,
              name: frame.file.name,
              mimeType: frame.file.type,
              save: async (file) => {
                return (await attach(frame.player, async () => file, frame.citation))
                  ? { file, src: "" }
                  : null;
              },
            }}
            onStatusChange={(status) => setSaving(status.saving)}
            onExit={cancel}
            onSaved={cancel}
          />
        </ZoomableImageNaturalSize>
      </span>
    </dialog>
  );
}
