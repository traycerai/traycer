import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View, type LayoutRectangle } from "react-native";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Pattern,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import type { StartPageWallpaper } from "@/stores/settings/settings-store";
import { useAppearance } from "../../appearance";
import { useScreenActive } from "../../shell/stack";
import { useDots, type Surface } from "./dither";

/**
 * An image under the person's wallpaper effect, filling its parent. `page` is
 * the start page, where the image settles into the page color; `preview` is a
 * tile in Settings, which shows the effect alone.
 */
export function WallpaperPicture({
  wallpaper,
  uri,
  surface,
}: {
  wallpaper: StartPageWallpaper | null;
  uri: string;
  surface: Surface;
}) {
  const [size, setSize] = useState<LayoutRectangle | null>(null);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}
      style={StyleSheet.absoluteFill}
    >
      {wallpaper?.style === "dither" ? (
        <Dots wallpaper={wallpaper} uri={uri} size={size} surface={surface} />
      ) : (
        <Photo
          uri={uri}
          opacity={photoOpacity(wallpaper, surface)}
          faded={wallpaper?.style === "grain"}
        />
      )}
      {wallpaper?.style === "grain" && (
        <Grain intensity={wallpaper.intensity} />
      )}
      {wallpaper !== null && surface === "page" && (
        <Settle strength={0.2 + wallpaper.intensity * 0.45} />
      )}
    </View>
  );
}

function photoOpacity(
  wallpaper: StartPageWallpaper | null,
  surface: Surface,
): number {
  if (surface === "preview") return 1;
  return wallpaper?.style === "grain" ? 0.9 - wallpaper.intensity * 0.4 : 0.85;
}

function Photo({
  uri,
  opacity,
  faded,
}: {
  uri: string;
  opacity: number;
  /** Takes a fifth of the color out. */
  faded: boolean;
}) {
  return (
    <View style={[StyleSheet.absoluteFill, { opacity, isolation: "isolate" }]}>
      <Image
        source={{ uri }}
        contentFit="cover"
        recyclingKey={uri}
        style={StyleSheet.absoluteFill}
      />
      {faded && <View style={[StyleSheet.absoluteFill, styles.gray]} />}
    </View>
  );
}

const styles = StyleSheet.create({
  gray: {
    backgroundColor: "#808080",
    mixBlendMode: "saturation",
    opacity: 0.2,
  },
});

function Dots({
  wallpaper,
  uri,
  size,
  surface,
}: {
  wallpaper: StartPageWallpaper;
  uri: string;
  size: LayoutRectangle | null;
  surface: Surface;
}) {
  // The start page stays mounted under Settings, where its look is changed.
  const active = useScreenActive();
  const dots = useDots(
    uri,
    wallpaper.intensity,
    wallpaper.tintWithAccent,
    size,
    surface,
    active,
  );
  if (dots.kind === "drawing") return null;
  return dots.kind === "failed" ? (
    <Photo uri={uri} opacity={1} faded={false} />
  ) : (
    <Image
      source={{ uri: dots.uri }}
      contentFit="fill"
      style={StyleSheet.absoluteFill}
    />
  );
}

function Grain({ intensity }: { intensity: number }) {
  const { colors } = useAppearance();
  return (
    <Svg
      width="100%"
      height="100%"
      style={[StyleSheet.absoluteFill, { opacity: 0.15 + intensity * 0.5 }]}
    >
      <Defs>
        <Pattern id="grain" width={4} height={4} patternUnits="userSpaceOnUse">
          <Circle cx={2} cy={2} r={0.7} fill={colors.text} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#grain)" />
    </Svg>
  );
}

/**
 * Clears a soft area behind the composer and fades the foot of the image into
 * the page. The clearing is black or white, never the theme's own color, so a
 * picture looks the same on every theme.
 */
function Settle({ strength }: { strength: number }) {
  const { colors, dark } = useAppearance();
  const veil = dark ? "#000000" : "#ffffff";
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
      <Defs>
        <RadialGradient id="veil" cx="50%" cy="56%" rx="70.7%" ry="79.2%">
          <Stop offset="0" stopColor={veil} stopOpacity={strength} />
          <Stop offset="0.35" stopColor={veil} stopOpacity={strength * 0.6} />
          <Stop offset="0.65" stopColor={veil} stopOpacity={strength * 0.2} />
          <Stop offset="0.88" stopColor={veil} stopOpacity={0} />
        </RadialGradient>
        <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0.4" stopColor={colors.background} stopOpacity={0} />
          <Stop offset="0.92" stopColor={colors.background} stopOpacity={1} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#veil)" />
      <Rect width="100%" height="100%" fill="url(#fade)" />
    </Svg>
  );
}
