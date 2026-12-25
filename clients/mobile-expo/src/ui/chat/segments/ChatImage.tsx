import { Image } from "expo-image";
import { memo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";
import { useChatPicture } from "../images";
import { usePictureSet } from "../pictures/set";
import { useTranscript } from "./context";

/** Width over height of pictures drawn before, so they return at their size. */
const shapes = new Map<string, number>();
const SHAPES = 400;

function keepShape(key: string, shape: number) {
  shapes.delete(key);
  shapes.set(key, shape);
  const oldest = shapes.keys().next().value;
  if (shapes.size > SHAPES && oldest !== undefined) shapes.delete(oldest);
}

/** No room for words under the symbol. */
function isSmall(style: StyleProp<ViewStyle>): boolean {
  const { height } = StyleSheet.flatten(style) ?? {};
  return typeof height === "number" && height < 72;
}

/**
 * A box of the picture's own shape that covers its frame. A picture is decoded
 * to fit inside its box, so one in the frame itself would be stretched.
 */
function covering(
  ratio: number,
): Pick<ViewStyle, "position" | "width" | "height" | "left" | "top"> {
  const width = Math.max(1, ratio) * 100;
  const height = Math.max(1, 1 / ratio) * 100;
  return {
    position: "absolute",
    width: `${width}%`,
    height: `${height}%`,
    left: `${(100 - width) / 2}%`,
    top: `${(100 - height) / 2}%`,
  };
}

/**
 * One picture of the open chat, decoded no larger than it is drawn. A tap
 * opens it full screen, with the others of its `PictureSet` beside it.
 */
export const ChatImage = memo(function ChatImage({
  hash,
  uri,
  name,
  fit,
  style,
}: {
  /** The stored picture; `null` for one only `uri` holds. */
  hash: string | null;
  uri: string | null;
  name: string;
  /** `natural` takes the picture's own shape at the width of its frame. */
  fit: "cover" | "contain" | "natural";
  style: StyleProp<ViewStyle>;
}) {
  const { colors } = useAppearance();
  const { openImage } = useTranscript();
  const set = usePictureSet();
  const picture = useChatPicture(hash, uri);
  // An address may hold the whole picture, too long to keep as a key.
  const key = hash ?? `${uri?.length}:${uri?.slice(-64)}`;
  const [shape, setShape] = useState(() => shapes.get(key) ?? null);
  const [measured, setMeasured] = useState<number | null>(null);
  // Very tall pictures show their middle. The full picture is a tap away.
  const natural = Math.max(0.6, shape ?? 4 / 3);
  const room = fit === "natural" ? natural : measured;
  const frame = [
    styles.frame,
    { backgroundColor: colors.fill },
    fit === "natural" && { aspectRatio: natural },
    style,
  ];
  if (picture.status === "loading")
    return (
      <View style={frame} accessible accessibilityLabel={`${name}, loading`}>
        <ActivityIndicator size="small" color={colors.muted} />
      </View>
    );
  if (picture.status === "failed")
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Couldn’t load ${name}. Try again`}
        onPress={picture.retry}
        style={frame}
      >
        <Symbol
          name="photo.badge.exclamationmark"
          size={20}
          color={colors.muted}
        />
        {!isSmall(style) && (
          <AppText kind="caption" tone="muted">
            Try again
          </AppText>
        )}
      </Pressable>
    );
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={name}
      onPress={() => {
        const place =
          set?.findIndex((entry) =>
            hash === null ? entry.uri === uri : entry.hash === hash,
          ) ?? -1;
        if (set !== null && place >= 0) openImage(set, place);
        else
          openImage(
            [
              {
                name,
                image: true,
                uri: picture.uri,
                ...(hash === null ? {} : { hash }),
              },
            ],
            0,
          );
      }}
      onLayout={
        fit === "cover"
          ? ({ nativeEvent: { layout } }) =>
              setMeasured(
                layout.height === 0 ? null : layout.width / layout.height,
              )
          : undefined
      }
      style={frame}
    >
      <Image
        source={{ uri: picture.uri }}
        contentFit={fit === "natural" ? "cover" : fit}
        onLoad={({ source }) => {
          if (fit === "contain" || source.height === 0) return;
          const next = source.width / source.height;
          keepShape(key, next);
          setShape(next);
        }}
        recyclingKey={hash ?? picture.uri}
        cachePolicy="memory"
        allowDownscaling
        enforceEarlyResizing
        transition={120}
        onError={picture.broken}
        style={
          fit !== "contain" && shape !== null && room !== null
            ? covering(shape / room)
            : StyleSheet.absoluteFill
        }
      />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  frame: {
    overflow: "hidden",
    borderRadius: 14,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
});
