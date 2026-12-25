import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  StyleSheet,
  useWindowDimensions,
  View,
  type ImageSourcePropType,
} from "react-native";
import Svg, {
  Defs,
  Image,
  LinearGradient as Fade,
  Mask,
  Path,
  Rect,
  Stop,
} from "react-native-svg";

const photo: ImageSourcePropType = require("../../../../gui-app/src/assets/brand/gradient-bg.jpg");
export const ground = "#09090b";

// Geometry and stops from the GUI's cinematic-backdrop. The two photo layers
// stay anchored to the top of their respective crops, including in landscape.
export const PhotoBloom = memo(function PhotoBloom() {
  const { width, height } = useWindowDimensions();
  const bloomHeight = height * 0.74;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width={width} height={height}>
        <Defs>
          <Fade id="bloom" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0" stopColor="white" stopOpacity={0} />
            <Stop offset=".22" stopColor="white" stopOpacity={0.4} />
            <Stop offset=".42" stopColor="white" />
            <Stop offset="1" stopColor="white" />
          </Fade>
          <Mask
            id="rising"
            x={0}
            y={0}
            width={width}
            height={height}
            maskUnits="userSpaceOnUse"
          >
            <Rect
              x={0}
              y={height - bloomHeight}
              width={width}
              height={bloomHeight}
              fill="url(#bloom)"
            />
          </Mask>
        </Defs>
        <Image
          href={photo}
          width={width}
          height={height}
          preserveAspectRatio="xMidYMin slice"
          opacity={0.16}
        />
        <Image
          href={photo}
          x={width * (0.5 - 1.38 * 0.41)}
          y={height - bloomHeight}
          width={width * 1.38}
          height={bloomHeight * 1.45}
          preserveAspectRatio="xMidYMin slice"
          mask="url(#rising)"
          opacity={0.68}
        />
      </Svg>
      <LinearGradient
        style={StyleSheet.absoluteFill}
        colors={[
          "rgba(0,0,0,.8)",
          "rgba(0,0,0,.86)",
          "rgba(0,0,0,.66)",
          "rgba(0,0,0,.18)",
          "rgba(0,0,0,.38)",
        ]}
        locations={[0, 0.36, 0.55, 0.82, 1]}
      />
    </View>
  );
});

// Traycer's four paths and auth-arrival.css stagger, in the mark's viewBox.
const pieces = [
  {
    d: "m42.181 178.442 2.409 2.427.233.24c7.46 7.952 7.39 20.732-.233 28.564-7.623 7.832-20.062 7.904-27.802.24l-.233-.24-2.409-2.45-6.523-6.727c-7.693-7.904-7.693-20.853 0-28.804 7.692-7.904 20.342-7.904 28.035 0l6.523 6.75Z",
    x: -27,
    y: 27,
    delay: 180,
  },
  {
    d: "M174.384 67.021l2.338-2.379 27.1-27.843c7.693-7.928 7.693-20.877 0-28.804-7.74-7.928-20.343-7.928-28.035 0l-29.415 30.221-14.029 14.39c-7.693 7.928-7.693 20.877 0 28.805l14.029 14.39 2.502 2.546 27.1 27.844c7.692 7.928 20.295 7.928 28.035 0 7.693-7.904 7.693-20.877 0-28.78l-27.1-27.844-2.525-2.546Z",
    x: 25,
    y: -39,
    delay: 90,
  },
  {
    d: "M8.744 8.187v-.024c7.694-7.928 20.32-7.928 28.036 0l166.855 171.456c7.716 7.904 7.716 20.877 0 28.781a19.496 19.496 0 0 1-28.035 0L8.745 36.943c-7.693-7.904-7.693-20.852 0-28.756Z",
    x: -37,
    y: -38,
    delay: 0,
  },
  {
    d: "M8.511 90.252c7.693-7.904 20.296-7.904 28.035 0l18.986 19.531 68.206 70.077c7.716 7.903 7.716 20.876 0 28.804a19.537 19.537 0 0 1-28.035 0l-27.077-27.843-60.115-61.765c-7.716-7.904-7.716-20.9 0-28.804Z",
    x: -38,
    y: 39,
    delay: 270,
  },
];

export function BrandMark({ size }: { size: number }) {
  return (
    <View style={styles.shadow}>
      <Svg width={size} height={(size * 218) / 211} viewBox="0 0 211 218">
        {pieces.map((piece) => (
          <Path key={piece.delay} d={piece.d} fill="#fff" fillRule="evenodd" />
        ))}
      </Svg>
    </View>
  );
}

const easing = Easing.bezier(0.22, 1, 0.36, 1);
/** Until the last piece has landed. */
const ARRIVAL_MS = 2000;

/** The four pieces fly in and settle. Mount it only when motion is welcome. */
export function ArrivingMark({ size }: { size: number }) {
  const [arrivals] = useState(() => pieces.map(() => new Animated.Value(0)));
  const [settle] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.parallel([
      Animated.timing(settle, {
        toValue: 1,
        duration: ARRIVAL_MS,
        easing,
        useNativeDriver: true,
      }),
      ...arrivals.map((value, i) =>
        Animated.timing(value, {
          toValue: 1,
          delay: pieces[i].delay,
          duration: 1730,
          easing,
          useNativeDriver: true,
        }),
      ),
    ]);
    animation.start();
    return () => animation.stop();
  }, [arrivals, settle]);
  return (
    <Animated.View
      style={{
        width: size,
        height: (size * 218) / 211,
        transform: [
          {
            scale: settle.interpolate({
              inputRange: [0, 1],
              outputRange: [1.04, 1],
            }),
          },
        ],
      }}
    >
      {pieces.map(({ x, y, delay, d }, i) => {
        const progress = arrivals[i];
        const translate = (delta: number) =>
          progress.interpolate({
            inputRange: [0, 1],
            outputRange: [(delta * size) / 211, 0],
          });
        return (
          <Animated.View
            key={delay}
            style={[
              StyleSheet.absoluteFill,
              {
                opacity: progress,
                transform: [
                  { translateX: translate(x) },
                  { translateY: translate(y) },
                ],
              },
            ]}
          >
            <Svg width="100%" height="100%" viewBox="0 0 211 218">
              <Path d={d} fill="#fff" fillRule="evenodd" />
            </Svg>
          </Animated.View>
        );
      })}
    </Animated.View>
  );
}

/** `null` until the system has said whether motion is reduced. */
export function useReducedMotion(): boolean | null {
  const [reduced, setReduced] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const settle = (value: boolean) => {
      if (live) setReduced(value);
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(settle, () =>
      settle(true),
    );
    return () => {
      live = false;
    };
  }, []);
  return reduced;
}

/**
 * Covers the welcome screen while the mark arrives, then fades out. The mark
 * lands on the page's own, so the fade never shows two.
 */
export function BrandSplash({
  size,
  top,
  onDone,
}: {
  size: number;
  /** Where the page's mark is, or `null` until it is laid out. */
  top: number | null;
  onDone: () => void;
}) {
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reduced === null) return;
    if (reduced) {
      onDone();
      return;
    }
    const fade = Animated.timing(opacity, {
      toValue: 0,
      delay: ARRIVAL_MS,
      duration: 240,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    fade.start(({ finished }) => {
      if (finished) onDone();
    });
    return () => fade.stop();
  }, [reduced, opacity, onDone]);
  return (
    <Animated.View
      accessible
      accessibilityLabel="Loading sign-in"
      style={[StyleSheet.absoluteFill, styles.splash, { opacity }]}
    >
      {reduced === false && top !== null && (
        <View style={{ marginTop: top }}>
          <ArrivingMark size={size} />
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  splash: {
    backgroundColor: ground,
    alignItems: "center",
  },
  shadow: {
    shadowOffset: { width: 0, height: 24 },
    shadowColor: "#000",
    shadowOpacity: 0.42,
    shadowRadius: 40,
  },
});
