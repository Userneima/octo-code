import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isGroupedThreadLineage,
  isListedThreadLineage,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { namedThreadGroupForKey } from "@t3tools/shared/threadGrouping";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadShell, useVisibleThreadShells } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadListV2ShelfPreferences } from "./use-thread-list-v2-shelf-preferences";

type GroupTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
};

// Fork: mobile's entry for grouping a thread under another one; web does it by dragging.
export function ThreadGroupSheet({ route }: StaticScreenProps<GroupTarget>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const thread = useThreadShell({ environmentId, threadId });
  const shells = useVisibleThreadShells();
  const { threadGroups } = useThreadListV2ShelfPreferences();
  const setParent = useAtomCommand(threadEnvironment.setLineageParent, { reportFailure: false });
  const [pending, setPending] = useState<ThreadId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => navigation.goBack();

  const sameProject = shells.filter(
    (shell) =>
      shell.environmentId === environmentId &&
      thread !== null &&
      shell.projectId === thread.projectId &&
      shell.archivedAt === null,
  );
  // A thread grouped (directly or further down) under this one would close a cycle.
  const parentOf = new Map(
    sameProject.map((shell) => [
      shell.id,
      isGroupedThreadLineage(shell.lineage) ? shell.lineage.groupParentThreadId : null,
    ]),
  );
  const isBelowThread = (candidate: ThreadId) => {
    const seen = new Set<ThreadId>();
    let current: ThreadId | null | undefined = candidate;
    while (current != null && !seen.has(current)) {
      if (current === threadId) return true;
      seen.add(current);
      current = parentOf.get(current);
    }
    return false;
  };
  const currentParentId =
    thread && isGroupedThreadLineage(thread.lineage) ? thread.lineage.groupParentThreadId : null;
  const candidates = sameProject
    .filter(
      (shell) =>
        shell.id !== threadId &&
        shell.id !== currentParentId &&
        isListedThreadLineage(shell.lineage) &&
        // A named group lists its members flat, so nothing nests under one.
        !namedThreadGroupForKey(threadGroups, scopedThreadKey(environmentId, shell.id)) &&
        !isBelowThread(shell.id),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const choose = async (parentThreadId: ThreadId) => {
    if (pending !== null) return;
    setPending(parentThreadId);
    setError(null);
    const result = await setParent({ environmentId, input: { threadId, parentThreadId } });
    setPending(null);
    if (result._tag === "Failure") {
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Could not group thread`,
      );
    } else if (navigation.isFocused()) {
      close();
    }
  };

  const title = gt`Group under…`;
  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-2 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) }}
    >
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      {candidates.length === 0 ? (
        <Text className="text-sm text-foreground-secondary">
          <T>No other threads in this project to group under.</T>
        </Text>
      ) : null}
      {candidates.map((candidate) => (
        <Pressable
          key={candidate.id}
          accessibilityRole="button"
          disabled={pending !== null}
          onPress={() => void choose(candidate.id)}
          className={
            pending === candidate.id
              ? "rounded-xl border border-primary bg-subtle p-3"
              : "rounded-xl border border-subtle-strong p-3 active:bg-subtle"
          }
        >
          <Text className="font-t3-medium" numberOfLines={2}>
            {candidate.title}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
  return Platform.OS === "ios" ? (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader presentation="native" title={title} onClose={close} />
      {content}
    </View>
  ) : (
    <View collapsable={false} className="flex-1 bg-header">
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
