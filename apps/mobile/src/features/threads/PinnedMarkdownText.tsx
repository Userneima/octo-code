import { useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";
import { renderedPassageRange } from "../../lib/assistantCitationSelection";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";

export function PinnedMarkdownText(
  props: SelectableMarkdownTextProps & {
    readonly passage: Parameters<typeof renderedPassageRange>[1];
    readonly onLocated: (top: number) => void;
  },
) {
  const { passage, onLocated, ...markdown } = props;
  const container = useRef<ViewInstance>(null);
  const [shown, setShown] = useState("");
  const range = renderedPassageRange(shown, passage);
  return (
    <View ref={container} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
      <SelectableMarkdownText
        {...markdown}
        onRenderedTextChange={({ text }) => setShown(text)}
        highlights={range ? [{ ...range, color: "rgba(240, 171, 30, 0.35)", borderRadius: 4 }] : []}
        onHighlightLayout={({ highlights }) => {
          const rect = highlights[0];
          if (rect) container.current?.measureInWindow((_x, y) => onLocated(y + rect.y));
        }}
      />
    </View>
  );
}
