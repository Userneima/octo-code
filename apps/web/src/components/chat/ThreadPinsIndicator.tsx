import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import { PinIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import { useQuietThreadShell } from "~/state/entities";
import { formatShortTimestamp } from "../../timestampFormat";
import { unpinAssistantText, useThreadPins } from "../../threadPinsStore";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

/** Fork: the thread's pinned passages; hover lists them, a click goes back to one. */
export function ThreadPinsIndicator({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const pins = useThreadPins(threadRef);
  const sourceThread = useQuietThreadShell(threadRef);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [open, setOpen] = useState(false);
  if (pins.length === 0) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover
        delay={100}
        closeDelay={200}
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="shrink-0"
            aria-label={gt`${plural(
              { count: pins.length },
              {
                one: part`${{ count: pins.length }} pin`,
                other: part`${{ count: pins.length }} pins`,
              },
            )}`}
          />
        }
      >
        <PinIcon aria-hidden="true" className="size-3.5" />
        {pins.length}
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" padding="compact" initialFocus={false}>
        <ul className="flex max-h-96 flex-col gap-0.5 overflow-y-auto">
          {pins.map((pin) => (
            <li key={pin.id} className="group/pin flex items-start gap-1">
              <button
                type="button"
                className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  setOpen(false);
                  void navigate(assistantCitationNavigation(pin.citation, sourceThread));
                }}
              >
                <span className="line-clamp-4 whitespace-pre-wrap break-words">
                  {pin.citation.text.trim()}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                  {formatShortTimestamp(pin.pinnedAt, timestampFormat)}
                </span>
              </button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                className="mt-1 shrink-0"
                aria-label={gt`Unpin`}
                onClick={() => unpinAssistantText(threadRef, pin.id)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
