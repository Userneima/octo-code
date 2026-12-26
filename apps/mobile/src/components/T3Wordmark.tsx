import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 20 / 19;
  return (
    <Svg
      accessible={false}
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="2 2 20 19"
    >
      <ThemedPath
        fillRule="evenodd"
        d="M2 12a10 10 0 1 1 20 0v7a2 2 0 0 1-4 0v-2h-1v2a2 2 0 0 1-4 0v-2h-2v2a2 2 0 0 1-4 0v-2H6v2a2 2 0 0 1-4 0ZM7 10a1 2 0 1 0 2 0a1 2 0 1 0-2 0ZM15 10a1 2 0 1 0 2 0a1 2 0 1 0-2 0ZM11 13.15a1 1.15 0 1 0 2 0a1 1.15 0 1 0-2 0Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
