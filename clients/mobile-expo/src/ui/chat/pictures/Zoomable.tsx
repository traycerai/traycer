import { useEffect, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

/** How far a picture is dragged before letting go closes it. */
const DISMISS = 110;
const THROWN = 900;
const FLICKED = 450;
const MOST = 6;
const DOUBLE = 2.5;
const SETTLE = { damping: 28, stiffness: 270, mass: 0.9 } as const;
const PAGE = { ...SETTLE, overshootClamping: true } as const;

/** Where the row of pictures stands, shared by every page of it. */
export interface Strip {
  readonly count: number;
  /** From one picture's left edge to the next one's. */
  readonly stride: number;
  readonly offset: SharedValue<number>;
  /** How far the picture is dragged off, up or down. */
  readonly pulled: SharedValue<number>;
}

/** A picture's shape, which decides how far it can be moved when enlarged. */
export interface Shape {
  readonly width: number;
  readonly height: number;
}

function clamp(value: number, most: number): number {
  "worklet";
  return Math.min(most, Math.max(-most, value));
}

/** Past the end a picture follows the finger less and less. */
function stretched(value: number, most: number): number {
  "worklet";
  const kept = clamp(value, most);
  return kept + (value - kept) / 3;
}

/**
 * One page of the viewer. Fingers are followed off the JS thread. While the
 * picture fits, a sideways drag turns the page and an up or down drag closes
 * the viewer. While it is enlarged the drag moves the picture, and a sideways
 * one that meets its edge turns the page.
 */
export function Zoomable({
  place,
  current,
  width,
  height,
  shape,
  strip,
  onShow,
  onTap,
  onZoom,
  onDismiss,
  children,
}: {
  place: number;
  current: boolean;
  width: number;
  height: number;
  shape: Shape | null;
  strip: Strip;
  onShow: (place: number) => void;
  onTap: () => void;
  onZoom: (enlarged: boolean) => void;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const { count, stride, offset, pulled } = strip;
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const pinched = useSharedValue({ scale: 1, x: 0, y: 0 });
  const dragged = useSharedValue({ scale: 1, x: 0, y: 0, offset: 0 });
  const landed = useSharedValue({ x: 0, y: 0 });
  const sideways = useSharedValue(false);

  const fit = shape
    ? Math.min(width / shape.width, height / shape.height)
    : null;
  const shownWidth = shape && fit !== null ? shape.width * fit : width;
  const shownHeight = shape && fit !== null ? shape.height * fit : height;
  // A long screenshot fits as a narrow strip, so it may grow until it is wide.
  const most = Math.max(MOST, (width / shownWidth) * 3);
  const twice = Math.max(DOUBLE, Math.min(width / shownWidth, most));

  useEffect(() => {
    if (current) return;
    scale.set(1);
    x.set(0);
    y.set(0);
    onZoom(false);
  }, [current, onZoom, scale, x, y]);

  function roomX(at: number): number {
    "worklet";
    return Math.max(0, (shownWidth * at - width) / 2);
  }
  function roomY(at: number): number {
    "worklet";
    return Math.max(0, (shownHeight * at - height) / 2);
  }
  function settleAt(next: number, toX: number, toY: number) {
    "worklet";
    scale.set(withSpring(next, SETTLE));
    x.set(withSpring(clamp(toX, roomX(next)), SETTLE));
    y.set(withSpring(clamp(toY, roomY(next)), SETTLE));
    scheduleOnRN(onZoom, next > 1.05);
  }

  const pinch = Gesture.Pinch()
    .onStart(() => {
      pinched.set({ scale: scale.get(), x: x.get(), y: y.get() });
    })
    .onUpdate((event) => {
      const from = pinched.get();
      const next = Math.min(
        most * 1.2,
        Math.max(0.75, from.scale * event.scale),
      );
      // The point between the fingers stays between them.
      const focusX = event.focalX - width / 2;
      const focusY = event.focalY - height / 2;
      const grown = next / from.scale;
      scale.set(next);
      x.set(focusX - (focusX - from.x) * grown);
      y.set(focusY - (focusY - from.y) * grown);
    })
    .onEnd(() => {
      settleAt(Math.min(most, Math.max(1, scale.get())), x.get(), y.get());
    });

  /** Turns to the page the drag ended nearest to, or was flicked towards. */
  function turn(velocity: number) {
    "worklet";
    const from = Math.round(-dragged.get().offset / stride);
    const travel = offset.get() + from * stride;
    const step =
      travel < -width * 0.4 || (travel < -8 && velocity < -FLICKED)
        ? 1
        : travel > width * 0.4 || (travel > 8 && velocity > FLICKED)
          ? -1
          : 0;
    const next = Math.min(count - 1, Math.max(0, from + step));
    offset.set(withSpring(-next * stride, { ...PAGE, velocity }));
    if (next !== place) scheduleOnRN(onShow, next);
  }

  const pan = Gesture.Pan()
    .maxPointers(1)
    .onBegin((event) => {
      landed.set({ x: event.absoluteX, y: event.absoluteY });
    })
    .onStart((event) => {
      cancelAnimation(offset);
      // A drag starts with no translation: only its distance from where the
      // finger landed tells its direction.
      const { x: fromX, y: fromY } = landed.get();
      sideways.set(
        Math.abs(event.absoluteX - fromX) > Math.abs(event.absoluteY - fromY),
      );
      dragged.set({
        scale: scale.get(),
        x: x.get(),
        y: y.get(),
        offset: offset.get(),
      });
    })
    .onUpdate((event) => {
      const from = dragged.get();
      const enlarged = from.scale > 1.01;
      if (!enlarged && !sideways.get()) {
        x.set(event.translationX * 0.5);
        y.set(event.translationY);
        pulled.set(event.translationY);
        return;
      }
      const wanted = from.x + event.translationX;
      const kept = clamp(wanted, roomX(from.scale));
      if (enlarged)
        y.set(stretched(from.y + event.translationY, roomY(from.scale)));
      if (!sideways.get()) {
        x.set(stretched(wanted, roomX(from.scale)));
        return;
      }
      x.set(kept);
      const last = (count - 1) * stride;
      // Centered, so that both ends of the row give the same way.
      offset.set(
        stretched(from.offset + wanted - kept + last / 2, last / 2) - last / 2,
      );
    })
    .onEnd((event) => {
      const from = dragged.get();
      if (sideways.get()) turn(event.velocityX);
      if (from.scale > 1.01) {
        const mostX = roomX(from.scale);
        const mostY = roomY(from.scale);
        const turned = sideways.get() && offset.get() !== from.offset;
        x.set(
          mostX === 0 || turned
            ? withSpring(clamp(x.get(), mostX), SETTLE)
            : withDecay({
                velocity: event.velocityX,
                clamp: [-mostX, mostX],
                rubberBandEffect: true,
              }),
        );
        y.set(
          mostY === 0
            ? withSpring(0, SETTLE)
            : withDecay({
                velocity: event.velocityY,
                clamp: [-mostY, mostY],
                rubberBandEffect: true,
              }),
        );
        return;
      }
      if (sideways.get()) return;
      const away = event.translationY;
      if (Math.abs(away) > DISMISS || Math.abs(event.velocityY) > THROWN) {
        const to = Math.sign(away || event.velocityY) * height;
        pulled.set(withTiming(to, { duration: 200 }));
        y.set(
          withTiming(to, { duration: 200 }, () => {
            scheduleOnRN(onDismiss);
          }),
        );
        return;
      }
      pulled.set(withSpring(0, SETTLE));
      x.set(withSpring(0, SETTLE));
      y.set(withSpring(0, SETTLE));
    })
    .onFinalize((_event, finished) => {
      // A second finger ends the drag without an end of its own.
      if (finished) return;
      const nearest = Math.round(-offset.get() / stride);
      offset.set(withSpring(-nearest * stride, PAGE));
      pulled.set(withSpring(0, SETTLE));
      if (scale.get() > 1.01) return;
      x.set(withSpring(0, SETTLE));
      y.set(withSpring(0, SETTLE));
    });

  const double = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((event) => {
      if (scale.get() > 1.05) settleAt(1, 0, 0);
      else
        settleAt(
          twice,
          (width / 2 - event.x) * (twice - 1),
          (height / 2 - event.y) * (twice - 1),
        );
    });
  const single = Gesture.Tap().onEnd(() => {
    scheduleOnRN(onTap);
  });

  const moved = useAnimatedStyle(() => {
    const leaving =
      scale.get() > 1.01 ? 0 : Math.min(1, Math.abs(pulled.get()) / height);
    return {
      transform: [
        { translateX: x.get() },
        { translateY: y.get() },
        { scale: scale.get() * (1 - leaving * 0.3) },
      ],
    };
  });
  return (
    <GestureDetector
      gesture={Gesture.Race(
        Gesture.Simultaneous(pinch, pan),
        Gesture.Exclusive(double, single),
      )}
    >
      <View style={[styles.page, { left: place * stride, width, height }]}>
        <Animated.View style={[styles.fill, moved]}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { position: "absolute", top: 0, overflow: "hidden" },
});
