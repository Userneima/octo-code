import type { AssistantCitation } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { requestThreadMessageJump } from "./threadMessageJump";
import { pinKey, updateThreadPins } from "./threadPins";

export function ThreadPinsSheet(props: {
  readonly pins: readonly AssistantCitation[];
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(saveMobilePreferences);
  return (
    <Sheet title={gt`Pinned passages`} onClose={props.onClose}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-3 p-4">
        {props.pins.map((pin) => (
          <View key={pinKey(pin)} className="rounded-2xl bg-subtle">
            <Pressable
              accessibilityRole="button"
              accessibilityHint={gt`Jump to original message`}
              className="p-4"
              onPress={() => {
                props.onClose();
                requestThreadMessageJump(
                  scopedThreadKey(pin.environmentId, pin.threadId),
                  pin.messageId,
                  pin,
                );
              }}
            >
              <Text>{pin.text}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center self-end px-4"
              onPress={() => {
                void save({
                  transform: (current) => ({
                    threadPins: updateThreadPins(current.threadPins, pin, true),
                  }),
                });
                if (props.pins.length === 1) props.onClose();
              }}
            >
              <Text className="text-foreground-secondary">{gt`Unpin`}</Text>
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </Sheet>
  );
}
