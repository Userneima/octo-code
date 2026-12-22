import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { ChevronRightIcon } from "lucide-react";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { memo, useEffect, type PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentScope } from "../../state/session";
import { threadFamilies } from "../../state/threads";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { SIDEBAR_SWIPE_ACTION_WIDTH, useSidebarSwipeRow } from "./useSidebarSwipeRow";
import { SidebarThreadSwipeActions } from "./SidebarThreadSwipeActions";
import { ThreadRenameInput } from "./SidebarThreadRow";

type ChildDot = ReturnType<typeof resolveSidebarFolderDot>;

const CHILD_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const CHILD_DOT_LABEL = {
  attention: msg({ context: "subagent thread status, read after its name" })`, needs you`,
  failed: msg({ context: "subagent thread status, read after its name" })`, failed`,
  unread: msg({ context: "subagent thread status, read after its name" })`, done`,
  working: msg({ context: "subagent thread status, read after its name" })`, working`,
} as const;

/** The most urgent state among a row's subagents, with read state applied as rows apply it. */
function useChildThreadsDot(threads: readonly EnvironmentThreadShell[]): ChildDot {
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  return resolveSidebarFolderDot(
    threads.map((thread) => ({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
    })),
  );
}

function StatusDot(props: { dot: ChildDot; className?: string }) {
  const m = useMessages();
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        props.dot === null ? "bg-sidebar-muted-foreground/40" : CHILD_DOT_CLASS_NAME[props.dot],
        props.className,
      )}
    >
      {props.dot === null ? null : <span className="sr-only">{m(CHILD_DOT_LABEL[props.dot])}</span>}
    </span>
  );
}

/**
 * The chevron in a folder row's leading gutter that opens its subagents. While closed it
 * carries the most urgent subagent state, so a running or blocked child is never hidden.
 */
export const SidebarChildThreadsToggle = memo(function SidebarChildThreadsToggle(props: {
  parentKey: string;
  title: string;
  childThreads: readonly EnvironmentThreadShell[];
  expanded: boolean;
  onToggle: (parentKey: string, expanded: boolean) => void;
}) {
  const gt = useGT();
  const dot = useChildThreadsDot(props.childThreads);
  return (
    <button
      type="button"
      data-testid="sidebar-child-threads-toggle"
      aria-expanded={props.expanded}
      aria-label={gt`Subagents of ${{ title: props.title }}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => props.onToggle(props.parentKey, !props.expanded)}
      className="absolute start-3 top-2.5 z-10 flex size-4 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronRightIcon
        aria-hidden
        className={cn("size-3 transition-transform", props.expanded && "rotate-90")}
      />
      {props.expanded || dot === null ? null : (
        <StatusDot dot={dot} className="absolute -end-0.5 -top-0.5" />
      )}
    </button>
  );
});

/** A line under a card or shelf row, which has no free gutter, that opens its subagents. */
export const SidebarChildThreadsLine = memo(function SidebarChildThreadsLine(props: {
  parentKey: string;
  childThreads: readonly EnvironmentThreadShell[];
  expanded: boolean;
  onToggle: (parentKey: string, expanded: boolean) => void;
}) {
  const gt = useGT();
  const dot = useChildThreadsDot(props.childThreads);
  return (
    <li className="list-none">
      <button
        type="button"
        data-testid="sidebar-child-threads-line"
        aria-expanded={props.expanded}
        onClick={() => props.onToggle(props.parentKey, !props.expanded)}
        className="flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md ps-5 pe-2.5 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", props.expanded && "rotate-90")}
        />
        <span className="min-w-0 flex-1 truncate">
          {gt`${plural(
            { count: props.childThreads.length },
            {
              one: part`${{ count: props.childThreads.length }} subagent`,
              other: part`${{ count: props.childThreads.length }} subagents`,
            },
          )}`}
        </span>
        {props.expanded || dot === null ? null : <StatusDot dot={dot} />}
      </button>
    </li>
  );
});

/**
 * A child thread listed under the row that started it, indented one level, with its status dot.
 * Its context menu is the thread menu every row has, so it can be archived, renamed or copied.
 */
export const SidebarChildThreadRow = memo(function SidebarChildThreadRow(props: {
  thread: EnvironmentThreadShell;
  parentKey: string;
  canDetach: boolean;
  onChildDrag: (thread: EnvironmentThreadShell | null) => void;
  isActive: boolean;
  timestampFormat: TimestampFormat;
  onActivate: (threadRef: ScopedThreadRef) => void;
  onArchive: (threadRef: ScopedThreadRef, title: string) => void;
  onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  isRenaming: boolean;
  renamingTitle: string;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: (threadRef: ScopedThreadRef, title: string) => void;
  onCancelRename: () => void;
}) {
  const { thread } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const dot = useChildThreadsDot([thread]);
  const canOperateThread = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  // The child row's menu keeps every list-placement action off, so its one swipe action is Archive.
  const swipeEnabled = canOperateThread && !props.isRenaming;
  const swipePrimaryDisabled = !threadRuntimeCanArchive(thread.runtime);
  const runSwipePrimary = () => {
    if (!swipePrimaryDisabled) props.onArchive(threadRef, thread.title);
  };
  const swipe = useSidebarSwipeRow({
    enabled: swipeEnabled,
    openWidth: SIDEBAR_SWIPE_ACTION_WIDTH,
    onPrimary: runSwipePrimary,
  });
  const setSwipeRowElement = (element: HTMLButtonElement | null) => {
    swipe.setRowElement(element);
  };
  const handleRowPointerDown = (event: ReactPointerEvent) => {
    swipe.handlePointerDown(event);
  };
  const swipeRail =
    swipeEnabled && (swipe.isOpen || swipe.isDragging) ? (
      <SidebarThreadSwipeActions
        primary="archive"
        primaryDisabled={swipePrimaryDisabled}
        compact
        secondary={null}
        open={swipe.isOpen}
        dragging={swipe.isDragging}
        environmentId={thread.environmentId}
        timestampFormat={props.timestampFormat}
        onPrimary={() => {
          swipe.close();
          runSwipePrimary();
        }}
      />
    ) : null;
  const rowClassName = cn(
    "flex h-7 w-full items-center gap-2 rounded-md ps-12 pe-2.5 text-left text-xs outline-none",
    props.isActive ? "bg-sidebar-row-active text-sidebar-foreground" : "text-sidebar-foreground/80",
  );
  if (props.isRenaming) {
    return (
      <li className="list-none">
        <div
          data-testid="sidebar-child-thread"
          data-sidebar-row={threadKey}
          className={rowClassName}
        >
          <StatusDot dot={dot} />
          <ThreadRenameInput
            title={props.renamingTitle}
            onTitleChange={props.onRenameTitleChange}
            onCommit={() => props.onCommitRename(threadRef, props.renamingTitle)}
            onCancel={props.onCancelRename}
          />
        </div>
      </li>
    );
  }
  return (
    <li
      data-sidebar-swipe-container={swipeEnabled ? "true" : undefined}
      className={cn("list-none", swipeEnabled && "relative overflow-hidden")}
    >
      {swipeRail}
      <button
        ref={setSwipeRowElement}
        type="button"
        data-testid="sidebar-child-thread"
        data-sidebar-row={threadKey}
        draggable={props.canDetach && canOperateThread && !swipePrimaryDisabled}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-t3-independent-thread", threadKey);
          props.onChildDrag(thread);
        }}
        onDragEnd={() => props.onChildDrag(null)}
        data-sidebar-parent={props.parentKey}
        aria-current={props.isActive ? "page" : undefined}
        onClick={(event) => swipe.handleRowClick(event, () => props.onActivate(threadRef))}
        onPointerDown={handleRowPointerDown}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            threadRef,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        onKeyDown={openContextMenuFromKeyboard}
        className={cn(
          rowClassName,
          "cursor-pointer hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          swipeEnabled && "[touch-action:pan-y_pinch-zoom]",
          (swipe.isOpen || swipe.isDragging) && "relative z-10 !bg-sidebar",
        )}
      >
        <StatusDot dot={dot} />
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {thread.title}
        </span>
      </button>
    </li>
  );
});

/**
 * Shells leave out idle subagents, so a row the user has opened or closed reads its whole
 * family: finished subagents stay listed, and its chevron stays after they finish.
 */
export function SidebarThreadFamilyMount(props: { threadKey: string }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds an open row's thread family in the family registry while the row stays open
  useEffect(() => {
    const ref = parseScopedThreadKey(props.threadKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [props.threadKey]);
  return null;
}
