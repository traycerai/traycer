import { selectionAsync } from "expo-haptics";
import { useRef, type ReactNode } from "react";
import { View, type GestureResponderEvent } from "react-native";
import { useElementState, usePalette } from "../context";
import { dimmed } from "../elements";

const THUMB = 28;

/** A slider with stops, which a drag or a tap moves between. */
export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onValueChange,
  disabled,
  "aria-label": label,
  "aria-valuetext": words,
}: {
  readonly value?: readonly number[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly onValueChange?: (value: number[]) => void;
  readonly disabled?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-valuetext"?: string;
  readonly children?: ReactNode;
}) {
  const { colors } = usePalette();
  const state = useElementState(disabled === true);
  const width = useRef(0);
  const at = value?.[0] ?? min;
  const share = max > min ? (at - min) / (max - min) : 0;
  const move = (next: number) => {
    const held = Math.min(max, Math.max(min, next));
    if (held === at) return;
    void selectionAsync();
    onValueChange?.([held]);
  };
  const follow = ({ nativeEvent }: GestureResponderEvent) => {
    const room = width.current - THUMB;
    if (room <= 0) return;
    const part = (nativeEvent.locationX - THUMB / 2) / room;
    move(min + Math.round((part * (max - min)) / step) * step);
  };
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityState={{ disabled: state.disabled }}
      accessibilityValue={
        words === undefined ? { min, max, now: at } : { text: words }
      }
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) =>
        move(nativeEvent.actionName === "increment" ? at + step : at - step)
      }
      onLayout={({ nativeEvent }) => {
        width.current = nativeEvent.layout.width;
      }}
      onStartShouldSetResponder={() => !state.disabled}
      onMoveShouldSetResponder={() => !state.disabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={follow}
      onResponderMove={follow}
      style={[
        { height: 44, justifyContent: "center", alignSelf: "stretch" },
        state.disabled && dimmed,
      ]}
    >
      <View
        style={{
          height: 4,
          borderRadius: 2,
          backgroundColor: colors.fill,
          pointerEvents: "none",
        }}
      >
        <View
          style={{
            width: `${share * 100}%`,
            height: 4,
            borderRadius: 2,
            backgroundColor: colors.accent,
          }}
        />
      </View>
      <View
        style={{
          position: "absolute",
          left: 0,
          right: THUMB,
          height: THUMB,
          pointerEvents: "none",
        }}
      >
        <View
          style={{
            position: "absolute",
            left: `${share * 100}%`,
            width: THUMB,
            height: THUMB,
            borderRadius: THUMB / 2,
            backgroundColor: "#ffffff",
            shadowColor: "#000000",
            shadowOpacity: 0.2,
            shadowRadius: 4,
            shadowOffset: { width: 0, height: 1 },
          }}
        />
      </View>
    </View>
  );
}

const drawn = () => null;
export { drawn as SliderTrack, drawn as SliderRange, drawn as SliderThumb };
