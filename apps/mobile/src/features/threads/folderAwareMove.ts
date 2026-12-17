import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ThreadListV2ProjectFolder } from "@t3tools/client-runtime/state/thread-list";

import { scopedThreadKey } from "../../lib/scopedEntities";
import type { ThreadMoveDestination } from "./threadOrder";

/** Routes Move up/down on a project-folder row to the folder's own order. */
export function folderAwareMove(input: {
  readonly move: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => Promise<boolean>;
  readonly moveInFolder: (
    thread: EnvironmentThreadShell,
    direction: "up" | "down",
    folder: { readonly threadKeys: ReadonlyArray<string>; readonly arranged: boolean },
  ) => Promise<boolean>;
  readonly folders: ReadonlyArray<ThreadListV2ProjectFolder> | null | undefined;
  readonly arrangedKeys: ReadonlySet<string>;
  readonly setArranged: (folderKey: string, arranged: boolean) => void;
}) {
  return async (thread: EnvironmentThreadShell, direction: ThreadMoveDestination) => {
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (direction !== "up" && direction !== "down") return input.move(thread, direction);
    const folder =
      thread.pinnedAt == null
        ? input.folders?.find((candidate) => candidate.threadKeys.includes(key))
        : undefined;
    if (folder === undefined) return input.move(thread, direction);
    const moved = await input.moveInFolder(thread, direction, {
      threadKeys: folder.threadKeys,
      arranged: input.arrangedKeys.has(folder.key),
    });
    if (moved) input.setArranged(folder.key, true);
    return moved;
  };
}
