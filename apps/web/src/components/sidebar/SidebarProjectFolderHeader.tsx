import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, PinIcon, PinOffIcon, PlusIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

const PROJECT_FOLDER_DRAG_TYPE = "application/x-t3code-project-folder";

export const SIDEBAR_FOLDER_ROW_PREFIX = "folder:";

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `${SIDEBAR_FOLDER_ROW_PREFIX}${projectKey}`;
}

/**
 * A project folder in the boring sidebar. It reads like a shelf header: a trailing
 * count and chevron, with the count only while closed and a status dot whenever hidden
 * threads need you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onTogglePin?: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  /** Set under Manual project order: the header drags to reorder folders. */
  reorder?: {
    readonly onDragStart: (group: SidebarProjectSnapshot) => void;
    readonly onDragOver: (group: SidebarProjectSnapshot) => boolean;
    readonly onDrop: (group: SidebarProjectSnapshot) => void;
    readonly onDragEnd: () => void;
  };
  dropIndicator?: "before" | "after" | null;
  /** Fork: a thread from another folder is held over this one. */
  threadMoveTarget?: "allowed" | "blocked" | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads, reorder, dropIndicator, threadMoveTarget } = props;
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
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
  const hasCount = collapsed && hiddenThreads.length > 0;
  const isPinned = group.pinned;
  const canPin = props.onTogglePin !== undefined;
  const showPinSlot = isPinned || canPin;
  const pinLabel = isPinned
    ? gt`Unpin ${{ name: group.displayName }}`
    : gt`Pin ${{ name: group.displayName }}`;
  return (
    <li
      data-testid="sidebar-project-folder"
      data-project-folder-key={group.projectKey}
      data-pinned={isPinned ? "true" : undefined}
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      {dropIndicator ? (
        <span
          aria-hidden
          data-testid="sidebar-project-folder-drop-indicator"
          className={cn(
            "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary",
            dropIndicator === "before" ? "-top-1" : "-bottom-px",
          )}
        />
      ) : null}
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        draggable={reorder !== undefined}
        onDragStart={
          reorder
            ? (event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData(PROJECT_FOLDER_DRAG_TYPE, group.projectKey);
                reorder.onDragStart(group);
              }
            : undefined
        }
        onDragOver={
          reorder
            ? (event) => {
                if (!event.dataTransfer.types.includes(PROJECT_FOLDER_DRAG_TYPE)) return;
                if (!reorder.onDragOver(group)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }
            : undefined
        }
        onDrop={
          reorder
            ? (event) => {
                if (!event.dataTransfer.types.includes(PROJECT_FOLDER_DRAG_TYPE)) return;
                event.preventDefault();
                reorder.onDrop(group);
              }
            : undefined
        }
        onDragEnd={reorder ? () => reorder.onDragEnd() : undefined}
        onClick={() => props.onToggle(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none group-hover/project-folder:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isPinned &&
            !threadMoveTarget &&
            "bg-sidebar-foreground/[0.045] dark:bg-sidebar-foreground/[0.055]",
          threadMoveTarget === "allowed" && "bg-primary/5 ring-2 ring-inset ring-primary/60",
          threadMoveTarget === "blocked" &&
            "bg-destructive/5 ring-2 ring-inset ring-destructive/60",
        )}
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            isPinned
              ? "font-semibold text-sidebar-foreground"
              : "font-medium text-sidebar-foreground/75",
          )}
        >
          {group.displayName}
        </span>
        {threadMoveTarget ? (
          <span
            role="status"
            className={cn(
              "pointer-events-none inline-flex h-5 shrink-0 items-center rounded-sm border px-1.5 text-2xs font-medium",
              threadMoveTarget === "blocked"
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : "border-primary/40 bg-primary/10 text-primary",
            )}
          >
            {threadMoveTarget === "blocked" ? <T>Can't move here</T> : <T>Move here</T>}
          </span>
        ) : null}
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {/* Widens to the action buttons while they show; pinned rows always reserve space for Pin. */}
        <span
          className={cn(
            "flex shrink-0 justify-end",
            threadMoveTarget
              ? cn("min-w-0", !hasCount && "-ml-2.5")
              : isPinned
                ? "min-w-12 sm:min-w-10"
                : cn(
                    "min-w-0",
                    showPinSlot
                      ? "group-hover/project-folder:min-w-12 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-12 pointer-coarse:min-w-12 sm:group-hover/project-folder:min-w-10 sm:group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-10 sm:pointer-coarse:min-w-10"
                      : "group-hover/project-folder:min-w-5 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-5 pointer-coarse:min-w-5 sm:group-hover/project-folder:min-w-4 sm:group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-4 sm:pointer-coarse:min-w-4",
                    !hasCount &&
                      "-ml-2.5 group-hover/project-folder:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ml-0 pointer-coarse:ml-0",
                  ),
          )}
        >
          {hasCount ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
              {hiddenThreads.length}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count/spacer, which reserves space on hover/focus/pinned, left of the chevron. */}
      <span
        className={cn(
          "absolute inset-y-0 right-6 flex items-center",
          !isPinned &&
            "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/project-folder:pointer-events-auto group-hover/project-folder:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
          threadMoveTarget && "hidden",
        )}
      >
        {showPinSlot ? (
          canPin ? (
            <span className="group/pin inline-flex">
              <SharedTooltipTrigger
                render={
                  <Button
                    data-sidebar-action-for={rowId}
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-pressed={isPinned}
                    aria-label={pinLabel}
                    onClick={() => props.onTogglePin?.(group)}
                  />
                }
                label={pinLabel}
              >
                {isPinned ? (
                  <>
                    <PinIcon
                      aria-hidden
                      className="fill-current text-sidebar-foreground/75 group-hover/pin:hidden group-has-[:focus-visible]/pin:hidden"
                    />
                    <PinOffIcon
                      aria-hidden
                      className="hidden group-hover/pin:block group-has-[:focus-visible]/pin:block"
                    />
                  </>
                ) : (
                  <PinIcon aria-hidden />
                )}
              </SharedTooltipTrigger>
            </span>
          ) : (
            <span className="pointer-events-none flex size-7 items-center justify-center sm:size-6">
              <PinIcon
                aria-label={gt`Pinned`}
                role="img"
                className="size-4 fill-current text-sidebar-foreground/70 sm:size-3.5"
              />
            </span>
          )
        ) : null}
        <span
          className={cn(
            "inline-flex",
            isPinned &&
              "pointer-events-none opacity-0 group-hover/project-folder:pointer-events-auto group-hover/project-folder:opacity-100 group-has-[[data-sidebar-action-for]:focus]/project-folder:pointer-events-auto group-has-[[data-sidebar-action-for]:focus]/project-folder:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
          )}
        >
          <SharedTooltipTrigger
            render={
              <Button
                data-sidebar-action-for={rowId}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`New thread in ${{ project: group.displayName }}`}
                onClick={() => props.onNewThread(group)}
              />
            }
            label={
              <>
                <T>
                  New thread in <Var>{group.displayName}</Var>
                </T>
              </>
            }
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      </span>
    </li>
  );
});
