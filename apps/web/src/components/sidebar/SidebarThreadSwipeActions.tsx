import type { EnvironmentId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { ThreadSwipeAction } from "@t3tools/client-runtime/state/thread-settled";
import { T, useGT } from "gt-react";
import {
  AlarmClockOffIcon,
  ArchiveIcon,
  CheckIcon,
  Undo2Icon,
  type LucideIcon,
} from "lucide-react";

import type { SnoozePreset } from "../Sidebar.snooze";
import { cn } from "~/lib/utils";
import { SnoozeMenuButton } from "./SidebarSnoozeMenuButton";

type PrimaryAction = Exclude<ThreadSwipeAction, "snooze">;

const swipeActionClassName =
  "flex h-full w-[4.75rem] shrink-0 cursor-pointer items-center justify-center text-2xs font-medium";

const primaryIcon: Record<PrimaryAction, LucideIcon> = {
  archive: ArchiveIcon,
  settle: CheckIcon,
  unsettle: Undo2Icon,
  unsnooze: AlarmClockOffIcon,
};

function PrimaryLabel(props: { action: PrimaryAction }) {
  const gt = useGT();
  switch (props.action) {
    case "archive":
      return gt("Archive");
    case "unsettle":
      return <T>Un-settle</T>;
    case "unsnooze":
      return <T>Wake</T>;
    default:
      return <T>Settle</T>;
  }
}

/**
 * The buttons a swiped thread row reveals on its right edge. Rendered behind the row and hidden
 * (so unreachable) until the swipe opens it.
 */
export function SidebarThreadSwipeActions(props: {
  primary: PrimaryAction;
  /** The context menu's gate, such as archive while the thread runs. */
  primaryDisabled?: boolean;
  compact?: boolean;
  secondary: "snooze" | null;
  snooze?: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  };
  open: boolean;
  dragging: boolean;
  environmentId: EnvironmentId;
  timestampFormat: TimestampFormat;
  onPrimary: () => void;
}) {
  const gt = useGT();
  const Icon = primaryIcon[props.primary];
  const ariaLabel =
    props.primary === "archive"
      ? gt("Archive thread")
      : props.primary === "unsettle"
        ? gt("Un-settle thread")
        : props.primary === "unsnooze"
          ? gt("Wake thread")
          : gt("Settle thread");
  const visible = props.open || props.dragging;
  return (
    <div
      data-testid="sidebar-swipe-actions"
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open}
      onPointerDown={(event) => event.stopPropagation()}
      className={cn("absolute inset-y-0 right-0 z-0 flex", visible ? "visible" : "invisible")}
    >
      {props.secondary === "snooze" && props.snooze !== undefined ? (
        <SnoozeMenuButton
          variant="swipe"
          open={props.snooze.open}
          onOpenChange={props.snooze.onOpenChange}
          onSnooze={props.snooze.onSnooze}
          timestampFormat={props.timestampFormat}
          environmentId={props.environmentId}
        />
      ) : null}
      <button
        type="button"
        aria-label={ariaLabel}
        disabled={props.primaryDisabled}
        onClick={(event) => {
          event.stopPropagation();
          props.onPrimary();
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        className={cn(
          swipeActionClassName,
          props.compact ? "flex-row gap-1" : "flex-col gap-0.5",
          "border-s border-sidebar-border/60 bg-sidebar-row-active text-sidebar-foreground hover:bg-sidebar-row-selected disabled:cursor-default disabled:bg-sidebar-row-active disabled:opacity-50 disabled:hover:bg-sidebar-row-active",
        )}
      >
        <Icon aria-hidden className="size-4" />
        <PrimaryLabel action={props.primary} />
      </button>
    </div>
  );
}
