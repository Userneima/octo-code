import { composerLimits } from "@t3tools/shared/composerUsage";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useGT, useMessages } from "gt-react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { cn } from "~/lib/utils";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ThreadDetailsUsageInput } from "./ThreadDetailsUsage";

function limitTitle(label: string, fallback: string): string {
  return !["Weekly", "Session", "5-hour"].includes(label) ? label : fallback;
}

export function ComposerUsageBars({
  contextWindow,
  providerInstanceId,
  model,
  providers,
  sources,
}: ThreadDetailsUsageInput) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const { session, weekly } = composerLimits({
    providerInstanceId,
    model,
    providers,
    sources,
    now,
  });
  const shortSessionLabel = gt({ context: "compact 5-hour quota label" })`5h`;
  const shortWeeklyLabel = gt({ context: "compact weekly quota label" })`Weekly`;
  const fullSessionLabel = gt`5-hour limit`;
  const fullWeeklyLabel = gt`Weekly limit`;
  const contextLeft =
    contextWindow?.remainingPercentage != null
      ? Math.max(0, Math.min(100, Math.round(contextWindow.remainingPercentage)))
      : null;
  const activeLimits = [
    ...(session
      ? [
          {
            key: "session",
            label: shortSessionLabel,
            fallbackTitle: fullSessionLabel,
            window: session,
          },
        ]
      : []),
    ...(weekly
      ? [
          {
            key: "weekly",
            label: shortWeeklyLabel,
            fallbackTitle: fullWeeklyLabel,
            window: weekly,
          },
        ]
      : []),
  ];
  return (
    <div
      data-usage-bars
      className={cn(
        "me-1.5 flex max-w-[calc(100%-6rem)] shrink-0 items-center gap-3 text-xs tabular-nums",
        "in-data-[chat-composer-resting-controls]:max-w-none in-data-[chat-composer-resting-controls]:min-w-0 in-data-[chat-composer-resting-controls]:shrink",
        "@max-[480px]/composer-surface:gap-2.5 @max-[480px]/composer-surface:text-2xs",
        "@max-[480px]/composer-surface:in-data-[chat-composer-footer]:max-w-none @max-[480px]/composer-surface:in-data-[chat-composer-footer]:absolute inset-x-4 top-1",
      )}
    >
      <UsageBar
        label={gt({ context: "context window row label" })`Context`}
        title={gt`Context window`}
        left={contextLeft}
        detail={
          contextWindow?.remainingTokens != null && contextWindow.maxTokens
            ? `${formatContextWindowTokens(contextWindow.remainingTokens, locale)} / ${formatContextWindowTokens(contextWindow.maxTokens, locale)}`
            : null
        }
      />
      {activeLimits.length > 0 ? (
        activeLimits.map((entry) => {
          const resetsAt = entry.window.resetsAt
            ? formatUpcomingTimestamp(entry.window.resetsAt, timestampFormat, now, undefined, m)
            : null;
          return (
            <UsageBar
              key={entry.key}
              label={entry.label}
              title={limitTitle(entry.window.label, entry.fallbackTitle)}
              left={remainingPercent(entry.window)}
              detail={resetsAt ? gt`Resets ${{ resetsAt }}` : null}
            />
          );
        })
      ) : (
        <UsageBar
          key="unavailable"
          label={shortWeeklyLabel}
          title={fullWeeklyLabel}
          left={null}
          detail={null}
        />
      )}
    </div>
  );
}

function UsageBar({
  label,
  title,
  left,
  detail,
}: {
  label: string;
  title: string;
  left: number | null;
  detail: string | null;
}) {
  const gt = useGT();
  const text = left === null ? gt`Unavailable` : gt`${{ left }}% left`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            role="img"
            aria-label={[title, text, detail].filter(Boolean).join(" · ")}
          />
        }
        className="relative flex min-w-0 items-center gap-1 whitespace-nowrap pb-1.5 text-muted-foreground"
      >
        <span className="truncate">{label}</span>
        <span
          className={cn(
            "font-medium",
            left === null
              ? "text-muted-foreground"
              : left <= 10
                ? "text-error-foreground"
                : left <= 20
                  ? "text-warning-foreground"
                  : "text-foreground",
          )}
        >
          {left === null ? "–" : `${left}%`}
          <span
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden rounded-full bg-muted-foreground/15"
          >
            {left !== null && (
              <span
                className={cn(
                  "block h-full rounded-full",
                  left <= 20 ? "bg-current" : "bg-muted-foreground",
                )}
                style={{ width: `${left}%` }}
              />
            )}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div>
          {title} · {text}
        </div>
        {detail && <div>{detail}</div>}
      </TooltipPopup>
    </Tooltip>
  );
}
