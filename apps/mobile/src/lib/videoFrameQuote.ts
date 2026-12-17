import type { VideoPlayer } from "expo-video";
import { createContext } from "react";

import type { AttachPreviewFile } from "./mediaActionsSource";

/** Present only where a paused video's frame can go into the current thread's draft. */
export const VideoFrameQuoteContext = createContext<AttachPreviewFile | undefined>(undefined);

export function videoFrameTimestamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return (
    [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
}

export interface CapturedVideoFrame {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
  readonly name: string;
  readonly citation: string;
}

export function videoFrameNames(videoName: string, seconds: number) {
  const time = videoFrameTimestamp(seconds);
  const basename =
    videoName
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/[\r\n]/g, " ")
      .slice(-64) || "frame";
  return {
    name: `${basename}-${time.replaceAll(":", "-")}.jpg`,
    citation: `[${videoName.replace(/[\r\n]/g, " ")} @ ${time}] `,
  };
}

export async function captureVideoFrame(
  player: VideoPlayer,
  videoName: string,
): Promise<CapturedVideoFrame> {
  const seconds = player.currentTime;
  const [thumbnail] = await player.generateThumbnailsAsync([seconds], {
    maxWidth: 1920,
    maxHeight: 1920,
  });
  if (!thumbnail) throw new Error("No frame at this time.");
  const { ImageManipulator, SaveFormat } = await import("expo-image-manipulator");
  const image = await ImageManipulator.manipulate(thumbnail).renderAsync();
  try {
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.94 });
    return {
      uri: saved.uri,
      width: saved.width,
      height: saved.height,
      ...videoFrameNames(videoName, seconds),
    };
  } finally {
    image.release();
  }
}

export async function deleteCachedFrame(uri: string) {
  const { File } = await import("expo-file-system");
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {}
}

export async function writeDrawnFrame(frameName: string, base64: string): Promise<string> {
  const { File, Paths } = await import("expo-file-system");
  const file = new File(
    Paths.cache,
    "t3-frame-quotes",
    `${Date.now().toString(36)}-${frameName.replace(/\.jpg$/, ".png")}`,
  );
  file.create({ intermediates: true, overwrite: true });
  file.write(base64.replace(/\s/g, ""), { encoding: "base64" });
  return file.uri;
}
