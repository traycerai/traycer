import { Image } from "expo-image";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StatusBar,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { SFSymbol } from "expo-symbols";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatAttachment } from "../../../client";
import { AppText, haptic, Symbol } from "../../parts";
import type { PictureState } from "../images";
import { openInBrowser } from "../markdown/host";
import { copyPicture, isRemote, sharePicture } from "./hand-over";
import { Zoomable, type Shape, type Strip } from "./Zoomable";

/** Black between two pictures while a page turns. */
const GAP = 24;

/** Finds a picture's file and draws `children` with what it has so far. */
export type PictureSource = ComponentType<{
  readonly picture: ChatAttachment;
  readonly children: (file: PictureState) => ReactNode;
}>;

/** Pictures that come with their own address, on the web or in the text. */
export function AddressedPicture({
  picture,
  children,
}: {
  picture: ChatAttachment;
  children: (file: PictureState) => ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  return children(
    failed || !picture.uri
      ? { status: "failed", retry: () => setFailed(false) }
      : {
          status: "ready",
          uri: picture.uri,
          broken: () => setFailed(true),
        },
  );
}

/**
 * Pictures of one message or document, full screen. A swipe goes to the next, two fingers
 * or a double tap enlarge, a tap hides the controls, and a drag up or down
 * closes it.
 */
export function Viewer({
  source,
  pictures,
  index: first,
  close,
}: {
  source: PictureSource;
  pictures: readonly ChatAttachment[];
  index: number;
  close: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const stride = width + GAP;
  const [index, setIndex] = useState(first);
  const [bare, setBare] = useState(false);
  const offset = useSharedValue(-first * stride);
  const pulled = useSharedValue(0);
  const at = useRef(first);
  const show = useCallback((next: number) => {
    at.current = next;
    setIndex(next);
  }, []);
  // Turning the phone changes how far apart the pictures stand.
  useLayoutEffect(() => {
    offset.set(-at.current * stride);
  }, [offset, stride]);
  const toggle = useCallback(() => setBare((value) => !value), []);

  const row = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.get() }],
  }));
  const shade = useAnimatedStyle(() => ({
    opacity: interpolate(
      Math.abs(pulled.get()),
      [0, height * 0.6],
      [1, 0],
      "clamp",
    ),
  }));
  const strip = { count: pictures.length, stride, offset, pulled };
  const picture = pictures[index];
  const last = pictures.length - 1;
  const turn = useCallback(
    (by: number) => {
      const next = Math.min(last, Math.max(0, at.current + by));
      offset.set(-next * stride);
      show(next);
    },
    [last, offset, show, stride],
  );
  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      animationType="fade"
      onRequestClose={close}
    >
      <StatusBar barStyle="light-content" />
      <GestureHandlerRootView style={styles.fill}>
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={close}
          style={styles.fill}
        >
          <Animated.View
            style={[StyleSheet.absoluteFill, styles.shade, shade]}
          />
          <Animated.View style={[styles.fill, row]}>
            {pictures.map((entry, place) =>
              Math.abs(place - index) > 1 ? null : (
                <Page
                  key={place}
                  source={source}
                  picture={entry}
                  place={place}
                  current={place === index}
                  onTurn={turn}
                  width={width}
                  height={height}
                  strip={strip}
                  onShow={show}
                  onTap={toggle}
                  onDismiss={close}
                />
              ),
            )}
          </Animated.View>
          {!bare && (
            <Animated.View
              pointerEvents="box-none"
              style={[StyleSheet.absoluteFill, shade]}
            >
              <Controls
                key={index}
                source={source}
                picture={picture}
                place={
                  pictures.length > 1
                    ? `${index + 1} of ${pictures.length}`
                    : null
                }
                close={close}
              />
            </Animated.View>
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const STEPS = [{ name: "increment" }, { name: "decrement" }];

const Page = memo(
  function Page({
    source: Source,
    picture,
    place,
    current,
    width,
    height,
    strip,
    onTurn,
    onShow,
    onTap,
    onDismiss,
  }: {
    source: PictureSource;
    picture: ChatAttachment;
    place: number;
    current: boolean;
    width: number;
    height: number;
    strip: Strip;
    onTurn: (by: number) => void;
    onShow: (place: number) => void;
    onTap: () => void;
    onDismiss: () => void;
  }) {
    const [shape, setShape] = useState<Shape | null>(null);
    const [enlarged, setEnlarged] = useState(false);
    return (
      <Zoomable
        place={place}
        current={current}
        width={width}
        height={height}
        shape={shape}
        strip={strip}
        onShow={onShow}
        onTap={onTap}
        onZoom={setEnlarged}
        onDismiss={onDismiss}
      >
        <Source picture={picture}>
          {(file) =>
            file.status === "ready" ? (
              <View
                accessible
                accessibilityElementsHidden={!current}
                accessibilityRole={strip.count > 1 ? "adjustable" : "image"}
                accessibilityLabel={picture.name}
                accessibilityValue={
                  strip.count > 1
                    ? { text: `${place + 1} of ${strip.count}` }
                    : undefined
                }
                accessibilityActions={strip.count > 1 ? STEPS : undefined}
                onAccessibilityAction={({ nativeEvent }) =>
                  onTurn(nativeEvent.actionName === "increment" ? 1 : -1)
                }
                style={styles.fill}
              >
                <Image
                  source={{ uri: file.uri }}
                  contentFit="contain"
                  cachePolicy="memory"
                  allowDownscaling
                  onLoad={({ source }) => {
                    if (source.width > 0 && source.height > 0)
                      setShape({ width: source.width, height: source.height });
                  }}
                  onError={file.broken}
                  style={StyleSheet.absoluteFill}
                />
                {/* Every pixel of a large photo takes a lot of memory, so it is
                read only for the one picture that is enlarged. */}
                {enlarged && (
                  <Image
                    source={{ uri: file.uri }}
                    contentFit="contain"
                    cachePolicy="none"
                    allowDownscaling={false}
                    style={StyleSheet.absoluteFill}
                  />
                )}
              </View>
            ) : (
              <View
                accessibilityElementsHidden={!current}
                style={styles.center}
              >
                {file.status === "loading" ? (
                  <ActivityIndicator
                    color="#ffffff"
                    accessibilityLabel="Loading picture"
                  />
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={file.retry}
                    style={styles.failed}
                  >
                    <AppText kind="body" style={styles.white}>
                      Couldn’t open this picture.
                    </AppText>
                    <AppText kind="body" weight="600" style={styles.white}>
                      Try again
                    </AppText>
                  </Pressable>
                )}
              </View>
            )
          }
        </Source>
      </Zoomable>
    );
  },
  (a, b) =>
    a.source === b.source &&
    a.picture === b.picture &&
    a.current === b.current &&
    a.width === b.width &&
    a.height === b.height &&
    a.strip.count === b.strip.count &&
    a.onTurn === b.onTurn &&
    a.onDismiss === b.onDismiss,
);

type Act = "share" | "copy";

function Controls({
  source: Source,
  picture,
  place,
  close,
}: {
  source: PictureSource;
  picture: ChatAttachment;
  /** "2 of 5", or `null` for a picture on its own. */
  place: string | null;
  close: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [doing, setDoing] = useState<Act | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  async function run(act: Act, from: string) {
    if (doing !== null) return;
    setDoing(act);
    setSaid(null);
    try {
      if (act === "share") await sharePicture(from);
      else {
        await copyPicture(from);
        haptic("success");
        setSaid("Copied");
      }
    } catch {
      haptic("error");
      setSaid(act === "copy" ? "Couldn’t copy" : "Couldn’t share");
    } finally {
      setDoing(null);
    }
  }
  return (
    <>
      <View
        pointerEvents="box-none"
        style={[styles.bar, { top: insets.top + 6 }]}
      >
        <Round symbol="xmark" label="Close" busy={false} onPress={close} />
        <View style={styles.title}>
          <AppText
            kind="subhead"
            weight="600"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={styles.white}
          >
            {picture.name}
          </AppText>
          {place !== null && (
            <AppText kind="caption" style={styles.place}>
              {place}
            </AppText>
          )}
        </View>
        <View style={styles.round} />
      </View>
      <Source picture={picture}>
        {(file) =>
          file.status === "ready" && (
            <View
              pointerEvents="box-none"
              style={[styles.bar, { bottom: insets.bottom + 10 }]}
            >
              <Round
                symbol="square.and.arrow.up"
                label="Save or share"
                busy={doing === "share"}
                onPress={() => void run("share", file.uri)}
              />
              <View style={styles.title}>
                {said !== null && (
                  <AppText
                    kind="subhead"
                    accessibilityLiveRegion="polite"
                    style={styles.white}
                  >
                    {said}
                  </AppText>
                )}
              </View>
              {isRemote(file.uri) && (
                <Round
                  symbol="safari"
                  label="Open in browser"
                  busy={false}
                  onPress={() => openInBrowser(file.uri)}
                />
              )}
              <Round
                symbol={said === "Copied" ? "checkmark" : "doc.on.doc"}
                label="Copy"
                busy={doing === "copy"}
                onPress={() => void run("copy", file.uri)}
              />
            </View>
          )
        }
      </Source>
    </>
  );
}

function Round({
  symbol,
  label,
  busy,
  onPress,
}: {
  symbol: SFSymbol;
  label: string;
  busy: boolean;
  onPress: () => void;
}): ReactNode {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy }}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [
        styles.round,
        styles.glass,
        pressed && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color="#ffffff" />
      ) : (
        <Symbol name={symbol} size={17} color="#ffffff" weight="semibold" />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shade: { backgroundColor: "#000000" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  failed: { alignItems: "center", gap: 10, padding: 24 },
  white: { color: "#ffffff" },
  place: { color: "#ffffffb8" },
  bar: {
    position: "absolute",
    left: 14,
    right: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  title: { flex: 1, alignItems: "center" },
  round: { width: 42, height: 42 },
  glass: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 21,
    // Dark, so that it shows on a white picture too.
    backgroundColor: "#3a3a3ce0",
  },
  pressed: { opacity: 0.6 },
});
