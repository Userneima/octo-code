import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ModelSelection, ServerConfig } from "@t3tools/contracts";
import { composerLimits } from "@t3tools/shared/composerUsage";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";

// Fork: the web composer's always-visible context and usage-limit bars, stacked with underlines so Context, 5h, and Weekly fit cleanly on one row.
export function ComposerUsageBars(props: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly selection: ModelSelection;
  readonly serverConfig: ServerConfig | null;
  readonly onPressLimit?: () => void;
}) {
  const gt = useGT();
  const now = useNowMinuteMs();
  const { session, weekly } = composerLimits({
    providerInstanceId: props.selection.instanceId,
    model: props.selection.model,
    providers: props.serverConfig?.providers ?? [],
    sources: props.serverConfig?.usageLimitSources ?? [],
    now,
  });
  const contextLeft =
    props.contextWindow?.remainingPercentage != null
      ? Math.max(0, Math.min(100, Math.round(props.contextWindow.remainingPercentage)))
      : null;
  if (contextLeft === null && session === null && weekly === null) return null;
  const contextLabel = gt({ context: "context window row label" })`Context`;
  const shortSessionLabel = gt({ context: "compact 5-hour quota label" })`5h`;
  const shortWeeklyLabel = gt({ context: "compact weekly quota label" })`Weekly`;
  const fullSessionLabel = gt`5-hour limit`;
  const fullWeeklyLabel = gt`Weekly limit`;
  const limits = [
    ...(session
      ? [
          {
            key: "session",
            shortLabel: shortSessionLabel,
            fullLabel: fullSessionLabel,
            left: remainingPercent(session),
          },
        ]
      : []),
    ...(weekly
      ? [
          {
            key: "weekly",
            shortLabel: shortWeeklyLabel,
            fullLabel: fullWeeklyLabel,
            left: remainingPercent(weekly),
          },
        ]
      : []),
  ];
  return (
    <View className="flex-row flex-wrap justify-end gap-x-3.5 gap-y-1.5 px-4 pb-1.5">
      {contextLeft !== null ? (
        <UsageBar
          accessible
          accessibilityLabel={`${contextLabel}, ${gt`${{ left: contextLeft }}% left`}`}
          label={contextLabel}
          left={contextLeft}
        />
      ) : null}
      {limits.map((entry) => (
        <Pressable
          key={entry.key}
          accessibilityLabel={`${entry.fullLabel}, ${gt`${{ left: entry.left }}% left`}`}
          accessibilityRole={props.onPressLimit ? "button" : undefined}
          disabled={!props.onPressLimit}
          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          onPress={props.onPressLimit}
          className="active:opacity-60"
        >
          <UsageBar label={entry.shortLabel} left={entry.left} />
        </Pressable>
      ))}
    </View>
  );
}

function UsageBar(props: {
  readonly accessible?: boolean;
  readonly accessibilityLabel?: string;
  readonly label: string;
  readonly left: number;
}) {
  const { left } = props;
  const percentTone =
    left <= 10
      ? "text-danger-foreground"
      : left <= 20
        ? "text-warning-foreground"
        : "text-foreground";
  const barTone =
    left <= 10
      ? "h-full rounded-full bg-red-500"
      : left <= 20
        ? "h-full rounded-full bg-amber-500"
        : "h-full rounded-full bg-foreground-muted";
  return (
    <View
      accessible={props.accessible}
      accessibilityLabel={props.accessibilityLabel}
      className="gap-0.5"
    >
      <View className="flex-row items-baseline gap-1">
        <Text className="text-xs text-foreground-muted">{props.label}</Text>
        <Text className={`text-xs font-t3-medium tabular-nums ${percentTone}`}>{`${left}%`}</Text>
      </View>
      <View className="h-0.5 flex-row overflow-hidden rounded-full bg-subtle">
        <View className={barTone} style={{ flex: left }} />
        <View style={{ flex: 100 - left }} />
      </View>
    </View>
  );
}
