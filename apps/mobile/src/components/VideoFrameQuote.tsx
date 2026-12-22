import { arrowPath, extendMark, type FrameMark } from "../lib/videoFrameMarks";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { VideoPlayer } from "expo-video";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Modal, PanResponder, Pressable, View, Keyboard, KeyboardAvoidingView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Image as SvgImage, Path, Text as SvgText } from "react-native-svg";

import { m } from "../i18n/messages";
import type { AttachPreviewFile } from "../lib/mediaActionsSource";
import {
  captureVideoFrame,
  deleteCachedFrame,
  writeDrawnFrame,
  type CapturedVideoFrame,
} from "../lib/videoFrameQuote";
import { AppActivityIndicator } from "./ui/AppActivityIndicator";
import { AppText, AppTextInput as TextInput } from "./ui/AppText";
import { SymbolView } from "./ui/AppSymbol";
import * as Dialog from "./ui/Dialog";

export function VideoFrameQuoteControls(props: {
  readonly player: VideoPlayer;
  readonly name: string;
  readonly cite: AttachPreviewFile;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [frame, setFrame] = useState<CapturedVideoFrame | null>(null);
  const fail = (error: unknown) =>
    Dialog.alert(
      gt`Could not capture this frame`,
      errorDisplayMessage(error, m) ?? gt`Wait for the video to load and try again.`,
    );
  const quote = (draw: boolean) => {
    if (busy) return;
    props.player.pause();
    setBusy(true);
    void captureVideoFrame(props.player, props.name)
      .then(async (captured) => {
        if (draw) {
          setFrame(captured);
          return;
        }
        await props.cite(
          async () => ({
            uri: captured.uri,
            name: captured.name,
            mimeType: "image/jpeg",
            dispose: () => void deleteCachedFrame(captured.uri),
          }),
          captured.citation,
        );
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    // Centered so it clears the native player's corner buttons, which stay visible while paused.
    <View
      pointerEvents="box-none"
      className="absolute top-2 right-0 left-0 flex-row items-center justify-center gap-1.5"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Draw on frame`}
        disabled={busy}
        onPress={() => quote(true)}
        className="size-9 items-center justify-center rounded-full bg-black/60 active:opacity-70"
      >
        <SymbolView name="pencil.circle" size={18} tintColor="#ffffff" type="monochrome" />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => quote(false)}
        className="h-9 flex-row items-center gap-1.5 rounded-full bg-black/60 px-3 active:opacity-70"
      >
        {busy ? (
          <AppActivityIndicator size="small" color="#ffffff" />
        ) : (
          <SymbolView name="text.bubble" size={15} tintColor="#ffffff" type="monochrome" />
        )}
        <AppText className="font-t3-medium text-xs text-white">{gt`Quote frame`}</AppText>
      </Pressable>
      {frame ? (
        <FrameEditor
          frame={frame}
          onCancel={() => {
            void deleteCachedFrame(frame.uri);
            setFrame(null);
          }}
          onDone={async (drawn) => {
            const original = frame.uri;
            setFrame(null);
            await props
              .cite(
                async () => ({
                  uri: drawn,
                  name: frame.name.replace(/\.jpg$/, ".png"),
                  mimeType: "image/png",
                  dispose: () => {
                    void deleteCachedFrame(drawn);
                    void deleteCachedFrame(original);
                  },
                }),
                frame.citation,
              )
              .catch(fail);
          }}
        />
      ) : null}
    </View>
  );
}

const PEN_COLOR = "#ff3b30";

function FrameEditor(props: {
  readonly frame: CapturedVideoFrame;
  readonly onCancel: () => void;
  readonly onDone: (uri: string) => Promise<void>;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { frame } = props;
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const [tool, setTool] = useState<FrameMark["tool"]>("pen");
  const [label, setLabel] = useState("");
  const [strokes, setStrokes] = useState<readonly FrameMark[]>([]);
  const tools = [
    { id: "pen", label: gt`Pen` },
    { id: "arrow", label: gt`Arrow` },
    { id: "text", label: gt`Text` },
  ] as const;
  const size = Math.max(frame.width, frame.height);
  const [saving, setSaving] = useState(false);
  const svg = useRef<Svg>(null);
  const scale = area ? Math.min(area.width / frame.width, area.height / frame.height) : 0;
  const display = { width: frame.width * scale, height: frame.height * scale };
  const point = (x: number, y: number) => ({
    x: Math.max(0, Math.min(frame.width, x / scale)),
    y: Math.max(0, Math.min(frame.height, y / scale)),
  });
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => !saving && (tool !== "text" || !!label.trim()),
    onMoveShouldSetPanResponder: () => false,
    onPanResponderGrant: ({ nativeEvent: { locationX, locationY } }) => {
      const at = point(locationX, locationY);
      setStrokes((current) => {
        const id = (current.at(-1)?.id ?? 0) + 1;
        const mark: FrameMark =
          tool === "text"
            ? { tool, id, text: label.trim(), at }
            : tool === "arrow"
              ? { tool, id, start: at, end: at }
              : { tool, id, d: `M${at.x} ${at.y} l0.01 0` };
        return [...current, mark];
      });
    },
    onPanResponderMove: ({ nativeEvent: { locationX, locationY } }) => {
      const at = point(locationX, locationY);
      setStrokes((current) => {
        const last = current.at(-1);
        return last ? [...current.slice(0, -1), extendMark(last, at)] : current;
      });
    },
    onPanResponderRelease: () => {
      if (tool === "text") {
        Keyboard.dismiss();
        setLabel("");
      }
    },
    onPanResponderTerminate: () => setStrokes((current) => current.slice(0, -1)),
  });
  const save = () => {
    if (saving || !svg.current || scale === 0) return;
    setSaving(true);
    svg.current.toDataURL(
      (base64: string | undefined) => {
        void (async () => {
          if (!base64) throw new Error(gt`Could not save the drawing.`);
          await props.onDone(await writeDrawnFrame(frame.name, base64));
        })()
          .catch((error: unknown) => {
            Dialog.alert(
              gt`Could not capture this frame`,
              errorDisplayMessage(error, m) ?? gt`Try again.`,
            );
          })
          .finally(() => setSaving(false));
      },
      { width: Math.round(display.width), height: Math.round(display.height) },
    );
  };
  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={saving ? undefined : props.onCancel}
    >
      <KeyboardAvoidingView behavior="padding" className="flex-1 bg-black">
        <View
          className="flex-1 bg-black"
          style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
        >
          <View className="h-12 flex-row items-center justify-between px-2">
            <Pressable
              accessibilityRole="button"
              disabled={saving}
              onPress={props.onCancel}
              className="min-h-11 justify-center px-3"
            >
              <AppText className="text-base text-white">{gt`Cancel`}</AppText>
            </Pressable>
            <View className="flex-row items-center">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Undo`}
                disabled={saving || strokes.length === 0}
                onPress={() => setStrokes((current) => current.slice(0, -1))}
                className="size-11 items-center justify-center"
              >
                <SymbolView
                  name="arrow.uturn.backward"
                  size={18}
                  tintColor={strokes.length === 0 ? "#ffffff66" : "#ffffff"}
                  type="monochrome"
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saving || (tool === "text" && !!label.trim())}
                style={{ opacity: tool === "text" && label.trim() ? 0.45 : 1 }}
                onPress={save}
                className="min-h-11 justify-center px-3"
              >
                {saving ? (
                  <AppActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <AppText className="font-t3-medium text-base text-white">{gt`Quote frame`}</AppText>
                )}
              </Pressable>
            </View>
          </View>
          <View
            className="flex-1 items-center justify-center"
            onLayout={(event) => {
              const { width, height } = event.nativeEvent.layout;
              setArea({ width, height });
            }}
          >
            {scale > 0 ? (
              <View style={display} {...responder.panHandlers}>
                <Svg
                  pointerEvents="none"
                  ref={svg}
                  width={display.width}
                  height={display.height}
                  viewBox={`0 0 ${frame.width} ${frame.height}`}
                >
                  <SvgImage href={{ uri: frame.uri }} width={frame.width} height={frame.height} />
                  {strokes.map((mark) => {
                    if (mark.tool === "text") {
                      const fontSize = Math.min(
                        size / 21,
                        frame.width / (Array.from(mark.text).length + 1),
                        frame.height / 3,
                      );
                      const half = ((Array.from(mark.text).length + 0.5) * fontSize) / 2;
                      const x = Math.min(frame.width - half, Math.max(half, mark.at.x));
                      const y = Math.min(
                        frame.height - fontSize * 0.3,
                        Math.max(fontSize, mark.at.y),
                      );
                      return (
                        <SvgText
                          key={mark.id}
                          x={x}
                          y={y}
                          fontSize={fontSize}
                          textAnchor="middle"
                          fontWeight="bold"
                          stroke="black"
                          strokeWidth={fontSize / 28}
                          fill="white"
                        >
                          {mark.text}
                        </SvgText>
                      );
                    }
                    return (
                      <Path
                        key={mark.id}
                        d={
                          mark.tool === "arrow"
                            ? arrowPath(mark.start, mark.end, size / 22)
                            : mark.d
                        }
                        stroke={PEN_COLOR}
                        strokeWidth={Math.max(frame.width, frame.height) / 200}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    );
                  })}
                </Svg>
              </View>
            ) : null}
          </View>
          <View className="flex-row justify-center gap-3 py-2">
            {tools.map((option) => (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityState={{ selected: option.id === tool }}
                disabled={saving}
                className={
                  option.id === tool
                    ? "min-h-11 justify-center rounded-full bg-white px-4"
                    : "min-h-11 justify-center rounded-full bg-white/15 px-4"
                }
                onPress={() => setTool(option.id)}
              >
                <AppText className={option.id === tool ? "text-black" : "text-white"}>
                  {option.label}
                </AppText>
              </Pressable>
            ))}
          </View>
          {tool === "text" ? (
            <TextInput
              autoFocus
              editable={!saving}
              value={label}
              onChangeText={setLabel}
              maxLength={60}
              returnKeyType="done"
              accessibilityLabel={gt`Annotation text`}
              placeholder={gt`Type a label, then tap the frame`}
              className="mx-4 mb-2 min-h-11 rounded-xl px-4 text-base"
            />
          ) : null}
          <AppText className="pb-3 text-center text-xs text-white/60">
            {tool === "text"
              ? gt`Tap or drag to place the text.`
              : tool === "arrow"
                ? gt`Drag toward the point you want to mark.`
                : gt`Draw with your finger to mark what to change.`}
          </AppText>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
