import type { AgentIconId } from "@t3tools/contracts";
import {
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  CalendarCheckIcon,
  Code2Icon,
  CompassIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";

const ICON_TONE_CLASSES: Record<AgentIconId, string> = {
  bot: "bg-primary/12 text-primary",
  compass: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
  "code-2": "bg-violet-500/12 text-violet-600 dark:text-violet-400",
  wrench: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
  "book-open": "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  "calendar-check": "bg-rose-500/12 text-rose-600 dark:text-rose-400",
  brain: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-400",
  terminal: "bg-fuchsia-500/12 text-fuchsia-600 dark:text-fuchsia-400",
};

export function AgentIconGlyph({
  icon,
  className,
}: {
  readonly icon: AgentIconId;
  readonly className?: string;
}) {
  switch (icon) {
    case "compass":
      return <CompassIcon className={className} />;
    case "code-2":
      return <Code2Icon className={className} />;
    case "wrench":
      return <WrenchIcon className={className} />;
    case "book-open":
      return <BookOpenIcon className={className} />;
    case "calendar-check":
      return <CalendarCheckIcon className={className} />;
    case "brain":
      return <BrainIcon className={className} />;
    case "terminal":
      return <TerminalIcon className={className} />;
    case "bot":
    default:
      return <BotIcon className={className} />;
  }
}

export function AgentAvatar({
  icon,
  size = "sm",
  className,
}: {
  readonly icon: AgentIconId;
  readonly size?: "xs" | "sm" | "md" | "lg";
  readonly className?: string;
}) {
  const boxClass =
    size === "xs"
      ? "size-5 rounded-md"
      : size === "sm"
        ? "size-6 rounded-md"
        : size === "md"
          ? "size-8 rounded-lg"
          : "size-11 rounded-xl";
  const glyphClass =
    size === "xs" ? "size-3" : size === "sm" ? "size-3.5" : size === "md" ? "size-4" : "size-5";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        boxClass,
        ICON_TONE_CLASSES[icon],
        className,
      )}
    >
      <AgentIconGlyph icon={icon} className={glyphClass} />
    </span>
  );
}
