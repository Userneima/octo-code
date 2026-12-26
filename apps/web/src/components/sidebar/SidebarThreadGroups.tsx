import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuSource } from "@t3tools/contracts";
import {
  namedThreadGroupForKey,
  singleEnvironmentIdForThreadKeys,
  threadGroupEnvironmentId,
  threadKeyEnvironmentId,
  type NamedThreadGroup,
} from "@t3tools/shared/threadGrouping";
import { ChevronDownIcon, LayersIcon, XIcon } from "lucide-react";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { memo, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import {
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
  type SidebarSection,
} from "../Sidebar.logic";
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
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

const SIDEBAR_THREAD_GROUP_ROW_PREFIX = "thread-group:";

export function sidebarThreadGroupRowId(groupId: string) {
  return `${SIDEBAR_THREAD_GROUP_ROW_PREFIX}${groupId}`;
}

const GROUP_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const GROUP_DOT_LABEL = {
  attention: msg({ context: "thread group status, read after its name" })`, needs you`,
  failed: msg({ context: "thread group status, read after its name" })`, failed`,
  unread: msg({ context: "thread group status, read after its name" })`, done`,
  working: msg({ context: "thread group status, read after its name" })`, working`,
} as const;

export const SidebarThreadGroupHeader = memo(function SidebarThreadGroupHeader(props: {
  group: NamedThreadGroup;
  dropTarget?: boolean;
  collapsed: boolean;
  threads: readonly EnvironmentThreadShell[];
  threadCount: number;
  nestedInFolder: boolean;
  folderRow?: string | undefined;
  onToggle: (groupId: string) => void;
  onContextMenu: (
    group: NamedThreadGroup,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const m = useMessages();
  const { group, collapsed, threads, threadCount, nestedInFolder, folderRow } = props;
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = collapsed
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
    <li
      data-testid={nestedInFolder ? "sidebar-thread-group" : "sidebar-thread-group-top"}
      data-thread-group-id={group.id}
      className={cn(
        "list-none",
        props.dropTarget && "rounded-(--control-radius) bg-primary/10",
        nestedInFolder ? "mt-1 first:mt-0" : "mt-2 first:mt-0",
      )}
    >
      <button
        type="button"
        data-sidebar-row={sidebarThreadGroupRowId(group.id)}
        data-sidebar-parent={folderRow}
        aria-expanded={!collapsed}
        onClick={() => props.onToggle(group.id)}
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
        <LayersIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground/80">
          {group.name}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", GROUP_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(GROUP_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {collapsed && threadCount > 0 ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
            {threadCount}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
    </li>
  );
});

export type ThreadGroupNameRequest =
  | { readonly kind: "create"; readonly threadKeys: readonly string[] }
  | { readonly kind: "rename"; readonly groupId: string; readonly name: string };

export function SidebarThreadGroupNameDialog(props: {
  request: ThreadGroupNameRequest | null;
  onClose: () => void;
  onSubmit: (request: ThreadGroupNameRequest, name: string) => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const { request } = props;
  const requestKey =
    request === null
      ? null
      : request.kind === "rename"
        ? `rename:${request.groupId}`
        : `create:${request.threadKeys.join(",")}`;
  const [draft, setDraft] = useState({ key: requestKey, name: "" });
  if (draft.key !== requestKey) {
    setDraft({ key: requestKey, name: request?.kind === "rename" ? request.name : "" });
  }
  const name = draft.name.trim();
  const save = () => {
    if (request === null || name.length === 0) return;
    props.onSubmit(request, name);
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
              {request?.kind === "rename" ? gt`Rename thread group` : gt`New thread group`}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              id={inputId}
              autoFocus
              value={draft.name}
              aria-label={gt`Thread group name`}
              placeholder={gt`Feature work, Bug triage…`}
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

export function SidebarThreadSelectionBar(props: {
  sectionByThreadKey: ReadonlyMap<string, SidebarSection>;
  threadGroups: readonly NamedThreadGroup[];
  canEditEnvironment?: (envId: string | null) => boolean;
  onRequestCreateGroup: (threadKeys: readonly string[]) => void;
  onAddToGroup: (groupId: string, threadKeys: readonly string[]) => void;
  onRemoveFromGroup: (threadKeys: readonly string[]) => void;
}) {
  const gt = useGT();
  const selectedThreadKeys = useThreadSelectionStore((state) => state.selectedThreadKeys);
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  if (selectedThreadKeys.size === 0) return null;

  const selectedKeys = [...selectedThreadKeys].filter((key) => props.sectionByThreadKey.has(key));
  const count = selectedKeys.length;
  if (count === 0) return null;

  const activeSelectedKeys = selectedKeys.filter(
    (key) => props.sectionByThreadKey.get(key) === "active",
  );
  const groupedSelectedKeys = selectedKeys.filter(
    (key) => namedThreadGroupForKey(props.threadGroups, key) !== undefined,
  );
  const selectedEnvId = singleEnvironmentIdForThreadKeys(activeSelectedKeys);
  const canCreateOrAdd =
    selectedEnvId !== null && (props.canEditEnvironment?.(selectedEnvId) ?? true);
  const eligibleGroups = canCreateOrAdd
    ? props.threadGroups.filter((group) => threadGroupEnvironmentId(group) === selectedEnvId)
    : [];
  const removableSelectedKeys = groupedSelectedKeys.filter(
    (key) => props.canEditEnvironment?.(threadKeyEnvironmentId(key)) ?? true,
  );
  const hasGroupActions = canCreateOrAdd || removableSelectedKeys.length > 0;

  return (
    <div
      data-testid="sidebar-thread-selection-bar"
      className="mx-2 mb-1.5 flex shrink-0 items-center gap-1.5 rounded-md border border-sidebar-border bg-sidebar-row-hover/80 px-2 py-1.5"
    >
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground tabular-nums">
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} selected`,
            other: part`${{ count }} selected`,
          },
        )}`}
      </span>
      {canCreateOrAdd && eligibleGroups.length === 0 && removableSelectedKeys.length === 0 ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => props.onRequestCreateGroup(activeSelectedKeys)}
        >
          <LayersIcon aria-hidden />
          <T>Set group…</T>
        </Button>
      ) : hasGroupActions ? (
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="outline" />}>
            <LayersIcon aria-hidden />
            <T context="sidebar thread group action">Group</T>
          </MenuTrigger>
          <MenuPopup align="end" side="top">
            {canCreateOrAdd ? (
              <MenuItem onClick={() => props.onRequestCreateGroup(activeSelectedKeys)}>
                <MenuItemLabel>
                  <T>New group…</T>
                </MenuItemLabel>
              </MenuItem>
            ) : null}
            {canCreateOrAdd && eligibleGroups.length > 0 ? (
              <>
                <MenuSeparator />
                {eligibleGroups.map((group) => (
                  <MenuItem
                    key={group.id}
                    onClick={() => props.onAddToGroup(group.id, activeSelectedKeys)}
                  >
                    <MenuItemLabel>{group.name}</MenuItemLabel>
                  </MenuItem>
                ))}
              </>
            ) : null}
            {removableSelectedKeys.length > 0 ? (
              <>
                {canCreateOrAdd ? <MenuSeparator /> : null}
                <MenuItem onClick={() => props.onRemoveFromGroup(removableSelectedKeys)}>
                  <MenuItemLabel>
                    <T>Remove from group</T>
                  </MenuItemLabel>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Clear selection`}
        onClick={clearSelection}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}
