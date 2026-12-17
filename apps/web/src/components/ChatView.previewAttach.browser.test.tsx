import "../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// A 1x1 PNG: screenshots go through image intake, which decodes them.
const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

const desktop = vi.hoisted(() => {
  // Any bridge call the panel makes that this test does not care about resolves to a stub.
  const stub = (): unknown =>
    new Proxy(() => stub(), { get: (_target, key) => (key === "then" ? undefined : stub()) });
  const preview = {
    captureScreenshot: vi.fn(),
    readArtifact: vi.fn<(id: string, maxBytes: number) => Promise<Uint8Array>>(),
    revealArtifact: vi.fn(async () => undefined),
    recording: stub(),
  };
  const bridge = new Proxy(preview, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : stub()),
  });
  return {
    bridge,
    preview,
    recordingRuntimeTabId: null as string | null,
    stopBrowserRecording: vi.fn(),
    // While set, image compression waits on it, as a large screenshot would.
    compression: null as { started: boolean; gate: Promise<void> } | null,
  };
});

// The socket is the only fake layer of the app; the desktop preview host is stubbed above.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));
// Only the Electron preview host is stubbed; the rest of the app runs as on the web.
vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: desktop.bridge as never,
}));
// The desktop host owns tab state; every thread here shows one loaded desktop tab.
vi.mock(import("~/previewStateStore"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewSupportedInRuntime: () => true,
    useThreadPreviewState: ((ref: { threadId: string }) => ({
      ...actual.useThreadPreviewState(ref as never),
      activeTabId: "tab-1",
      desktopByTabId: {
        "tab-1": {
          hasWebContents: true,
          navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
          canGoBack: false,
          canGoForward: false,
          loading: false,
          zoomFactor: 1,
          pictureInPicture: false,
          colorScheme: "system",
          audioMuted: false,
          audible: false,
          controller: "none",
        },
      },
      sessions: {
        "tab-1": {
          threadId: ref.threadId,
          tabId: "tab-1",
          runtime: "desktop",
          navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
          canGoBack: false,
          canGoForward: false,
          updatedAt: "2026-07-13T00:00:00.000Z",
        },
      },
    })) as never,
  };
});
vi.mock(import("~/components/preview/usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (
      ...args: Parameters<typeof actual.prepareImageForAttachment>
    ) => {
      const held = desktop.compression;
      if (held) {
        held.started = true;
        await held.gate;
      }
      return actual.prepareImageForAttachment(...args);
    },
  };
});
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => desktop.recordingRuntimeTabId,
  stopBrowserRecording: desktop.stopBrowserRecording,
}));

// The vi.mock factories read this shared state, so each test starts from a clean copy.
function setup(recordingRuntimeTabId: string | null = null) {
  desktop.preview.captureScreenshot.mockReset();
  desktop.preview.readArtifact.mockReset();
  desktop.preview.revealArtifact.mockClear();
  desktop.stopBrowserRecording.mockReset();
  desktop.recordingRuntimeTabId = recordingRuntimeTabId;
  desktop.compression = null;
}

async function openThreadWithBrowser(threadIds: ReadonlyArray<string>) {
  // Wide enough for the docked right panel, as on a desktop window.
  await page.viewport(1600, 1000);
  await using stack = new AsyncDisposableStack();
  const threads = threadIds.map((id) => threadWithHistory(id, 1));
  stack.use(installFakeEnvironment(threads, { acceptCommands: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(`Answer 0 for ${threadIds[0]}.`)).toBeVisible();
  useRightPanelStore
    .getState()
    .openBrowser(scopeThreadRef(ENVIRONMENT_ID, threads[0]!.id), "tab-1");
  // Unmounts the app, then the fake environment, as the tests' own bindings did.
  return { app: stack.move(), router, threads };
}

const draftOf = (threadId: string) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, threadId as never));

const saved = (kind: "screenshot" | "recording") =>
  kind === "screenshot"
    ? {
        id: "shot",
        path: "/artifacts/shot.png",
        mimeType: "image/png",
        sizeBytes: PNG_BYTES.length,
      }
    : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes: 3 };

async function saveCapture(kind: "screenshot" | "recording") {
  const artifact = saved(kind);
  if (kind === "recording") {
    desktop.stopBrowserRecording.mockResolvedValue(artifact);
    desktop.preview.readArtifact.mockResolvedValue(new Uint8Array([1, 2, 3]));
    await userEvent.click(page.getByRole("button", { name: "Stop recording" }));
  } else {
    desktop.preview.captureScreenshot.mockResolvedValue(artifact);
    desktop.preview.readArtifact.mockResolvedValue(PNG_BYTES);
    await userEvent.click(page.getByRole("button", { name: "Capture screenshot" }));
  }
  await expect
    .element(page.getByText(kind === "screenshot" ? "Screenshot saved" : "Recording saved"))
    .toBeVisible();
  return artifact;
}

it.each(["screenshot", "recording"] as const)(
  "Attach to chat stages a saved %s in the open thread's composer",
  async (kind) => {
    setup(kind === "recording" ? "recording" : null);
    const { app, threads } = await openThreadWithBrowser([`thread-attach-${kind}`]);
    await using _app = app;
    const artifact = await saveCapture(kind);

    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => {
      const draft = draftOf(threads[0]!.id);
      const staged = kind === "screenshot" ? draft?.images : draft?.files;
      expect(staged?.map((attachment) => attachment.name)).toEqual([
        artifact.path.slice(artifact.path.lastIndexOf("/") + 1),
      ]);
    });
    expect(desktop.preview.readArtifact).toHaveBeenLastCalledWith(artifact.id, expect.any(Number));
    await expect.element(page.getByText("Unable to add to chat")).not.toBeInTheDocument();
  },
);

it.each([false, true])(
  "adds video time and frame to a real chat draft switch=%s",
  async (switchChat) => {
    setup();
    const { app, threads, router } = await openThreadWithBrowser([
      "video-citation" + switchChat,
      "next-chat",
    ]);
    await using _app = app;
    const ref = scopeThreadRef(ENVIRONMENT_ID, threads[0]!.id);
    useComposerDraftStore.getState().setPrompt(ref, "existing words");
    const { promise, resolve } = Promise.withResolvers<void>();
    if (switchChat) desktop.compression = { started: false, gate: promise };
    // Two seconds of solid blue VP9 at 2 fps. Chromium decodes the frame for canvas.
    const bytes = Uint8Array.from(
      atob(
        "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAH2EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggHg7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECfQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA5g4EBI+ODhB3NZQDgkLCBILqBEpqBAlWwhFW5gQESVMNn1HNz0WPAi2PFiAAAAAAAAAABZ8icRaOHRU5DT0RFUkSHj0xhdmMgbGlidnB4LXZwOWfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDAwMDAwMDAwAB9DtnXv54EAo6uBAACAgkmDQgAB8AEWADgkHBhKAAAwYAAAEN//+/07/////1HYf///9XwAo5OBAfQAhgBAkpwAUAAAAyAAAENAo5OBA+gAhgBAkpwATuAAAyAAAENAo5OBBdwAhgBAkpwAUAAAAyAAAENAHFO7a5G7j7OBALeK94EB8YIBbPCBAw==",
      ),
      (c) => c.charCodeAt(0),
    );
    const url = URL.createObjectURL(new Blob([bytes], { type: "video/webm" }));
    openExpandedImagePreview(
      scopedThreadKey(ref),
      {
        index: 0,
        images: [{ name: "review.webm", src: url, type: "video", autoPlay: false, ownsSrc: true }],
      },
      true,
    );
    await expect.element(page.getByLabelText("review.webm").first()).toBeVisible();
    const video = document.querySelector("video")!;
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(video.error);
      video.currentTime = 1.25;
      video.preload = "auto";
    });

    const buttons = page.getByRole("button", { name: "Open full screen" });
    expect(buttons.elements()).toHaveLength(2);
    await userEvent.click(switchChat ? buttons.last() : buttons.first());
    await vi.waitFor(() => expect(document.fullscreenElement).toBe(video.parentElement));
    if (!switchChat) {
      await userEvent.click(page.getByRole("button", { name: "Draw on image" }));
      await userEvent.click(page.getByRole("radio", { name: "White" }));
      const overlay = page.getByRole("img", { name: /Draw on review/ });
      await expect.element(overlay).toBeVisible();
      const box = overlay.element().getBoundingClientRect();
      const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
      for (const type of ["mousePressed", "mouseMoved", "mouseReleased"] as const) {
        await cdp().send("Input.dispatchMouseEvent", {
          type,
          x: frame.left + box.left + box.width * (type === "mousePressed" ? 0.2 : 0.8),
          y: frame.top + box.top + box.height / 2,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });
      }
      await userEvent.click(
        page
          .getByRole("dialog", { name: "Draw on image" })
          .getByRole("button", { name: "Quote frame" }),
      );
    } else {
      await userEvent.click(page.getByRole("button", { name: "Quote frame" }));
    }
    if (switchChat) {
      await vi.waitFor(() => expect(desktop.compression?.started).toBe(true));
      await router.navigate({ to: `/${ENVIRONMENT_ID}/${threads[1]!.id}` });
      await expect.element(page.getByText("Answer 0 for next-chat.")).toBeVisible();
      resolve();
    }
    await vi.waitFor(() => {
      const draft = draftOf(threads[0]!.id);
      expect(draft?.images.length).toBe(1);
      expect(draft?.prompt).toContain("existing words");
      expect(draft?.prompt).toContain("[review.webm @ 00:00:01.250]");
    });
    if (!switchChat) {
      await vi.waitFor(() => expect(document.fullscreenElement).toBeNull());
      const bitmap = await createImageBitmap(draftOf(threads[0]!.id)!.images[0]!.file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const red = (y: number) => ctx.getImageData(canvas.width / 2, y, 1, 1).data[0];
      expect(red(canvas.height / 2)).toBeGreaterThan(90);
      expect(red(canvas.height / 4)).toBeLessThan(30);
    }
    expect(draftOf(threads[1]!.id)?.images.length ?? 0).toBe(0);
  },
);
