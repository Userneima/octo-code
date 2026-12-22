import { useMakeThreadIndependent } from "./useMakeThreadIndependent";
import { useAtomValue } from "@effect/atom-react";
import {
  groupChildThreadsByParent,
  resolveProjectFolderDot,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult, Atom } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { environmentThreadShells, threadFamilies } from "../../state/threads";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { threadCanArchive } from "../home/threadArchive";
import {
  FOLDER_DOT_CLASS_NAME,
  type getThreadListV2RowAppearance,
} from "./thread-list-v2-row-appearance";

const childGroups = Atom.make((get) =>
  groupChildThreadsByParent(get(environmentThreadShells.quietThreadShellsAtom)),
);
const empty: readonly EnvironmentThreadShell[] = [];
const childrenFor = Atom.family((key: string) => {
  let previous = empty;
  return Atom.make((get) => {
    const rows = get(childGroups).get(key) ?? empty;
    if (rows.length !== previous.length || rows.some((row, i) => row !== previous[i]))
      previous = rows;
    return previous;
  });
});

const keyOf = (thread: EnvironmentThreadShell) => scopedThreadKey(thread.environmentId, thread.id);

export function showThreadChildren(parent: EnvironmentThreadShell, expand = true) {
  void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    transform: (current) => ({
      threadChildrenExpandedById: {
        ...current.threadChildrenExpandedById,
        [keyOf(parent)]: expand,
      },
    }),
  });
}

type ChildActions = Pick<
  ComponentProps<typeof ThreadSwipeable>,
  "onSwipeableWillOpen" | "onSwipeableClose" | "fullSwipeWidth" | "simultaneousWith"
> & {
  readonly appearance: ReturnType<typeof getThreadListV2RowAppearance>;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
  readonly onRename: (thread: EnvironmentThreadShell) => void;
  readonly onArchive: (thread: EnvironmentThreadShell) => void;
};

export function ThreadChildren(
  props: ChildActions & {
    readonly parent: EnvironmentThreadShell;
    readonly openChildKey: string | null | undefined;
    readonly inFolder: boolean;
    readonly children: ReactNode;
  },
) {
  const gt = useGT();
  const { parent, openChildKey, inFolder, children, ...actions } = props;
  const key = keyOf(parent);
  const rows = useAtomValue(childrenFor(key));
  const requested = useAtomValue(mobilePreferencesAtom, (result) =>
    AsyncResult.isSuccess(result) ? result.value.threadChildrenExpandedById?.[key] : undefined,
  );
  const selected = openChildKey != null && rows.some((row) => keyOf(row) === openChildKey);
  const expanded = requested === true || selected;
  const { environmentId, id } = parent;
  // A deliberately collapsed row still needs its family to keep the toggle after a restart.
  const readFamily = requested !== undefined || selected;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain idle children in the shell only while this visited row is mounted
  useEffect(() => {
    if (readFamily) return threadFamilies.mount(appAtomRegistry, environmentId, id);
  }, [readFamily, environmentId, id]);

  if (rows.length === 0 && !expanded) return <>{children}</>;

  const dot = resolveProjectFolderDot(rows);
  const label =
    rows.length === 0
      ? gt`Show subagents`
      : gt`${plural(
          { count: rows.length },
          {
            one: part`${{ count: rows.length }} subagent`,
            other: part`${{ count: rows.length }} subagents`,
          },
        )}`;
  return (
    <>
      {children}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Subagents of ${{ title: parent.title }}`}
        accessibilityState={{ expanded }}
        onPress={() => {
          showThreadChildren(parent, !expanded);
        }}
        className={cn(
          "flex-row items-center justify-center gap-2 active:bg-subtle",
          inFolder ? "absolute left-0 top-0 h-[38px] w-[38px] rounded-lg" : "min-h-11 px-5",
        )}
      >
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
        {!inFolder ? <Text className="flex-1 text-xs text-foreground-muted">{label}</Text> : null}
        {!expanded && dot ? (
          <View
            className={cn(
              "size-1.5 rounded-full",
              inFolder && "absolute right-1.5 top-2",
              FOLDER_DOT_CLASS_NAME[dot],
            )}
          />
        ) : null}
      </Pressable>
      {expanded ? (
        <View className={inFolder ? "ml-11" : "ml-5"}>
          {rows.map((row) => (
            <ChildThreadRow
              key={keyOf(row)}
              {...actions}
              thread={row}
              selected={keyOf(row) === openChildKey}
            />
          ))}
          <FamilyStatus parent={parent} empty={rows.length === 0} />
        </View>
      ) : null}
    </>
  );
}

function FamilyStatus({ parent, empty }: { parent: EnvironmentThreadShell; empty: boolean }) {
  const gt = useGT();
  const { environmentId, id } = parent;
  const status = useAtomValue(threadFamilies.familyAtom(environmentId, id), threadFamilyRead);
  if (status === "failed")
    return (
      <Pressable
        accessibilityRole="button"
        className="min-h-11 justify-center px-4"
        onPress={() => threadFamilies.refresh(appAtomRegistry, environmentId, id)}
      >
        <Text className="text-sm text-foreground-muted">{gt`Retry`}</Text>
      </Pressable>
    );
  if (!empty) return null;
  return (
    <Text className="px-4 py-3 text-sm text-foreground-muted">
      {status === "pending" ? gt`Loading…` : gt`No subagents`}
    </Text>
  );
}

function ChildThreadRow(
  props: ChildActions & { thread: EnvironmentThreadShell; selected: boolean },
) {
  const { thread, selected, appearance, onSelect, onRename, onArchive, ...swipe } = props;
  const gt = useGT();
  const m = useMessages();
  const canOperate = useAtomValue(
    threadRowPermissionsAtom,
    (permissions) => permissions.get(thread.environmentId)?.canOperateThread === true,
  );
  const independent = useMakeThreadIndependent(thread.environmentId);
  const canArchive = canOperate && threadCanArchive(thread.runtime);
  const dot = resolveProjectFolderDot([thread]);
  const archive = () => {
    if (canArchive) onArchive(thread);
  };
  const archiveLabel = gt({ context: "verb, thread action" })`Archive`;
  const content = (close: () => void) => (
    <Menu
      accessibilityLabel={thread.title}
      shouldOpenOnLongPress
      actions={[
        { id: "copy", title: gt`Copy thread`, image: "text.bubble" },
        ...(canOperate
          ? [
              {
                id: "rename",
                title: gt({ context: "verb, thread action" })`Rename`,
                image: "square.and.pencil",
              },
            ]
          : []),
        ...independent.actions(thread),
        ...(canArchive ? [{ id: "archive", title: archiveLabel, image: "archivebox" }] : []),
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "make-independent") independent.convert(thread);
        if (nativeEvent.event === "rename" && canOperate) onRename(thread);
        if (nativeEvent.event === "archive") archive();
        if (nativeEvent.event === "copy") {
          const target = threadChipCopyTarget(
            { environmentId: thread.environmentId, threadId: thread.id },
            thread.title,
            undefined,
            m,
          );
          void copyThreadReference(target).then((copied) => {
            if (!copied) Dialog.alert(target.failureTitle, gt`Try copying this thread again.`);
          });
        }
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        onPress={() => {
          close();
          onSelect(thread);
        }}
        className={cn(
          "min-h-11 flex-row items-center gap-2 rounded-xl px-4 active:bg-subtle",
          selected && "bg-thread-selected",
        )}
      >
        <View
          className={cn(
            "size-1.5 rounded-full",
            dot ? FOLDER_DOT_CLASS_NAME[dot] : "bg-foreground-muted/40",
          )}
        />
        <Text
          numberOfLines={1}
          className={cn(
            "flex-1 text-sm",
            selected ? "text-thread-selected-foreground" : appearance.foregroundClassName,
          )}
        >
          {thread.title}
        </Text>
      </Pressable>
    </Menu>
  );
  if (!canArchive) return content(() => {});
  return (
    <ThreadSwipeable
      {...swipe}
      backgroundColor={appearance.swipeBackgroundColor}
      threadKey={keyOf(thread)}
      threadTitle={thread.title}
      compactActions
      fullSwipeAction="primary"
      onDelete={archive}
      secondaryAction={null}
      primaryAction={{
        accessibilityLabel: gt`Archive ${{ title: thread.title }}`,
        icon: "archivebox",
        label: archiveLabel,
        onPress: archive,
      }}
    >
      {content}
    </ThreadSwipeable>
  );
}
