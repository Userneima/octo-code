import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { memo, useId, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { type SidebarProjectGroup, useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

const GROUP_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const GROUP_DOT_LABEL = {
  attention: msg(", needs you", { $context: "project group status, read after its name" }),
  failed: msg(", failed", { $context: "project group status, read after its name" }),
  unread: msg(", done", { $context: "project group status, read after its name" }),
  working: msg(", working", { $context: "project group status, read after its name" }),
} as const;

/**
 * A user-made group of project folders. Closed, it hides its folders but keeps the most
 * urgent state among all their threads and subagents, and how many threads it holds.
 */
export const SidebarProjectGroupHeader = memo(function SidebarProjectGroupHeader(props: {
  group: SidebarProjectGroup;
  /** Every thread in the group's folders, with their subagents, for the status dot. */
  threads: readonly EnvironmentThreadShell[];
  /** Threads in the group's folders, counted as folders count them. */
  threadCount: number;
  onToggle: (groupId: string, collapsed: boolean) => void;
  onContextMenu: (
    group: SidebarProjectGroup,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const m = useMessages();
  const { group, threads, threadCount } = props;
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = group.collapsed
    ? resolveSidebarFolderDot(
        threads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  return (
    <li data-testid="sidebar-project-group" className="mt-3 list-none first:mt-0">
      <button
        type="button"
        data-sidebar-row={`project-group:${group.id}`}
        aria-expanded={!group.collapsed}
        onClick={() => props.onToggle(group.id, !group.collapsed)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-sidebar-muted-foreground">
          {group.name}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", GROUP_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(GROUP_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {group.collapsed && threadCount > 0 ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
            {threadCount}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            group.collapsed && "-rotate-90",
          )}
        />
      </button>
    </li>
  );
});

export type ProjectGroupNameRequest =
  | { readonly kind: "create"; readonly projectKey: string }
  | { readonly kind: "rename"; readonly groupId: string; readonly name: string };

/** Asks for a group's name, to create one holding a project or to rename one. */
export function SidebarProjectGroupNameDialog(props: {
  request: ProjectGroupNameRequest | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const createProjectGroup = useUiStateStore((state) => state.createProjectGroup);
  const renameProjectGroup = useUiStateStore((state) => state.renameProjectGroup);
  const moveProjectToGroup = useUiStateStore((state) => state.moveProjectToGroup);
  const { request } = props;
  const requestKey =
    request === null ? null : request.kind === "create" ? request.projectKey : request.groupId;
  const [draft, setDraft] = useState({ key: requestKey, name: "" });
  if (draft.key !== requestKey) {
    setDraft({ key: requestKey, name: request?.kind === "rename" ? request.name : "" });
  }
  const name = draft.name.trim();
  const save = () => {
    if (request === null || name.length === 0) return;
    if (request.kind === "rename") {
      renameProjectGroup(request.groupId, name);
    } else {
      const groupId = randomUUID();
      createProjectGroup({ id: groupId, name });
      moveProjectToGroup(request.projectKey, groupId);
    }
    props.onClose();
  };
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {request?.kind === "rename" ? gt("Rename group") : gt("New project group")}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              id={inputId}
              autoFocus
              value={draft.name}
              aria-label={gt("Group name")}
              placeholder={gt("School, Work…")}
              onChange={(event) => setDraft({ key: requestKey, name: event.target.value })}
            />
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={name.length === 0}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
