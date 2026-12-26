import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer.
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

// Its own file: the app's connection outlives a test, so a second app test in one file sees
// the first one's threads.
it("moves a thread into another project folder over its rows or header", async () => {
  await page.viewport(1400, 900);
  const otherProjectId = ProjectId.make("project-other");
  const mover = threadWithHistory("mover", 1);
  const neighbor = threadWithHistory("neighbor", 1);
  const resident = { ...threadWithHistory("resident", 1), projectId: otherProjectId };
  using _environment = installFakeEnvironment([mover, neighbor, resident], {
    extraProjects: [{ id: otherProjectId, title: "other" }],
    threadProjectMove: true,
  });
  const moves: unknown[] = [];
  using _move = answerRpc(WS_METHODS.threadsMoveToProject, (input: unknown) => {
    moves.push(input);
    return Effect.never;
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${resident.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const otherFolder = page.getByRole("button", { name: /^other/ });
  const moverRow = page.getByTestId("sidebar-row-folder").filter({ hasText: mover.title });
  await expect.element(moverRow).toBeInTheDocument();
  await expect.element(otherFolder).toBeInTheDocument();
  // The drop is hit-tested at the pointer, so the sidebar must sit inside the window.
  moverRow.element().scrollIntoView({ block: "center" });
  const from = moverRow.element().getBoundingClientRect();
  const pointer = (type: string, x: number, y: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    });
  const x = from.x + 40;
  await act(() => {
    moverRow.element().dispatchEvent(pointer("pointerdown", x, from.y + 10));
    document.dispatchEvent(pointer("pointermove", x, from.y + 30));
  });
  // Crossing the same row's middle and edge must switch between grouping and sorting
  // before the pointer leaves the project.
  const neighborRow = page.getByTestId("sidebar-row-folder").filter({ hasText: neighbor.title });
  const nearby = neighborRow.element().getBoundingClientRect();
  const middle = nearby.y + nearby.height / 2;
  const edge = nearby.y < from.y ? nearby.top + 2 : nearby.bottom - 2;
  await act(() => document.dispatchEvent(pointer("pointermove", x, middle)));
  await vi.waitFor(() => expect(neighborRow.element().textContent).toContain("Group"));
  await act(() => document.dispatchEvent(pointer("pointermove", x, edge)));
  await expect.element(page.getByTestId("sidebar-folder-drop-line")).toBeInTheDocument();
  expect(neighborRow.element().textContent).not.toContain("Group");
  await act(() => document.dispatchEvent(pointer("pointermove", x, middle)));
  await vi.waitFor(() => expect(neighborRow.element().textContent).toContain("Group"));
  const residentRow = page.getByTestId("sidebar-row-folder").filter({ hasText: resident.title });
  const over = residentRow.element().getBoundingClientRect();
  await act(() => document.dispatchEvent(pointer("pointermove", x, over.y + over.height / 2)));
  await vi.waitFor(() => expect(otherFolder.element().textContent).toContain("Move here"));
  const to = otherFolder.element().getBoundingClientRect();
  await act(() => document.dispatchEvent(pointer("pointermove", x, to.y + to.height / 2)));
  await vi.waitFor(() => expect(otherFolder.element().textContent).toContain("Move here"));
  await act(() => document.dispatchEvent(pointer("pointerup", x, to.y + to.height / 2)));
  // A drop asks first; nothing moves until it is confirmed.
  const confirm = page.getByRole("alertdialog");
  await vi.waitFor(() =>
    expect(confirm.element().textContent).toContain(`Move "${mover.title}" to other?`),
  );
  expect(moves).toEqual([]);
  // The popup ignores input for a moment after it opens; a confirmed dialog ignores repeats.
  const accept = confirm.getByRole("button", { name: "Confirm" });
  await vi.waitFor(() => {
    if (moves.length === 0) (accept.query() as HTMLElement | null)?.click();
    expect(moves).toEqual([
      expect.objectContaining({ threadId: mover.id, projectId: otherProjectId }),
    ]);
  });
  await vi.waitFor(() => expect(otherFolder.element().textContent).not.toContain("Move here"));
});
