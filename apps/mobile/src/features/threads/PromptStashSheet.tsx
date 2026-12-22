import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { msg, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import {
  changeStashedPrompt,
  composerDraftsAtom,
  flushComposerDrafts,
  stashComposerPrompt,
  visiblePromptStash,
} from "../../state/use-composer-drafts";

function persistStash() {
  void flushComposerDrafts().catch(() => {
    Dialog.alert(m(msg("Could not save stash changes to this device")));
  });
}

export function savePromptToStash(draftKey: string, environmentId: EnvironmentId) {
  if (stashComposerPrompt(draftKey, environmentId)) persistStash();
}

export function PromptStashSheet(props: {
  readonly draftKey: string;
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const drafts = useAtomValue(composerDraftsAtom);
  const visible = visiblePromptStash(drafts, props.draftKey);
  const local = visible.filter(([, draft]) => draft.stash?.threadKey !== null);
  const global = visible.filter(([, draft]) => draft.stash?.threadKey === null);
  const [showGlobal, setShowGlobal] = useState(local.length === 0 && global.length > 0);
  const entries = showGlobal ? global : local;

  function change(id: string, action: "move" | "restore" | "delete") {
    const result = changeStashedPrompt(id, props.draftKey, props.environmentId, action);
    if (result === "full") {
      Dialog.alert(gt`Remove attachments or references before restoring this prompt.`);
    } else if (result === "environment") {
      Dialog.alert(
        gt`Open a thread on the original machine to restore these attachments or references.`,
      );
    } else if (result === "ok") {
      persistStash();
      if (action === "restore") props.onClose();
    }
  }

  return (
    <Sheet title={gt`Stashed prompts`} onClose={props.onClose}>
      <ScrollView
        className="flex-1"
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
          gap: 12,
        }}
      >
        <View className="flex-row gap-1 rounded-xl bg-secondary p-1">
          {[false, true].map((isGlobal) => {
            const label = isGlobal ? gt`Global stash` : gt`This thread`;
            return (
              <Pressable
                key={label}
                accessibilityRole="tab"
                accessibilityState={{ selected: isGlobal === showGlobal }}
                onPress={() => setShowGlobal(isGlobal)}
                className={cn(
                  "min-h-11 flex-1 items-center justify-center rounded-lg px-2",
                  isGlobal === showGlobal && "bg-card",
                )}
              >
                <Text className="text-center text-sm font-t3-medium text-foreground">
                  {label} · {isGlobal ? global.length : local.length}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {entries.length === 0 ? (
          <Text className="py-8 text-center text-foreground-muted">{gt`Nothing stashed yet.`}</Text>
        ) : null}
        {entries.map(([id, draft]) => {
          const snippet =
            replaceComposerContextReferences(draft.text, (reference) => reference.label).trim() ||
            gt`Attachments`;
          return (
            <View key={id} className="rounded-xl border border-border-subtle bg-card px-3 pt-3">
              <Text numberOfLines={4} className="text-base text-foreground">
                {snippet}
              </Text>
              <View className="mt-1 flex-row flex-wrap items-center gap-x-4">
                <Pressable
                  accessibilityRole="button"
                  className="min-h-11 justify-center active:opacity-60"
                  onPress={() => change(id, "restore")}
                >
                  <Text className="font-t3-semibold text-primary">{gt`Restore`}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  className="min-h-11 justify-center active:opacity-60"
                  onPress={() => change(id, "move")}
                >
                  <Text className="text-sm text-foreground">
                    {showGlobal ? gt`Move to this thread` : gt`Move to global stash`}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  className="ml-auto min-h-11 justify-center active:opacity-60"
                  onPress={() =>
                    Dialog.confirm({
                      title: gt`Delete stashed prompt?`,
                      message: snippet.slice(0, 120),
                      confirmText: gt`Delete`,
                      destructive: true,
                      onConfirm: () => change(id, "delete"),
                    })
                  }
                >
                  <Text className="text-sm text-danger-foreground">{gt`Delete`}</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}
