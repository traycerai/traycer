import { useRef, type ReactNode } from "react";
import {
  Animated,
  Pressable,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
} from "react-native";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { useRegionShown } from "@/lib/layout-overrides";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { toggleTime, useTimeShown } from "../shown-time";

export type Side = "sent" | "received";

export function useBubbleColor(side: Side): string {
  const { dark } = useAppearance();
  if (side === "sent") return dark ? "#57575b" : "#3d3d42";
  return dark ? "#212123" : "#efeff1";
}

/**
 * One bubble. A tap shows its time under it, a long press opens its actions.
 * `under` hangs below the bubble: reactions, next steps, a delivery word.
 */
export function Bubble({
  id,
  side,
  at,
  joinTop,
  joinBottom,
  faded,
  label,
  onHold,
  above,
  children,
  under,
  bare,
}: {
  id: string;
  side: Side;
  at: number;
  joinTop: boolean;
  joinBottom: boolean;
  faded: boolean;
  /** What VoiceOver reads for the bubble; `null` lets it read the parts. */
  label: string | null;
  onHold: (pageY: number) => void;
  above: ReactNode;
  children: ReactNode;
  under: ReactNode;
  /** Nothing to put in the bubble: what is `above` it is the message. */
  bare: boolean;
}) {
  const backgroundColor = useBubbleColor(side);
  const shown = useTimeShown(id);
  const scale = useRef(new Animated.Value(1)).current;
  const press = (toValue: number) =>
    Animated.spring(scale, {
      toValue,
      useNativeDriver: true,
      speed: 40,
      bounciness: 0,
    }).start();
  const sent = side === "sent";
  const timed = useRegionShown("timestamps");
  const clock = timed && Number.isFinite(at) ? courierClockLabel(at) : null;
  const act = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "longpress") onHold(0);
    else if (event.nativeEvent.actionName === "activate" && clock !== null)
      toggleTime(id);
  };
  return (
    <View
      style={[
        styles.row,
        { marginTop: joinTop ? 3 : 10 },
        sent ? styles.right : styles.left,
      ]}
    >
      {above}
      {!bare && (
        <Animated.View
          style={[
            styles.width,
            sent ? styles.right : styles.left,
            { transform: [{ scale }], opacity: faded ? 0.6 : 1 },
          ]}
        >
          <Pressable
            accessible={label !== null}
            accessibilityLabel={
              label === null ? undefined : clock ? `${label}, ${clock}` : label
            }
            accessibilityHint="Hold for message actions"
            accessibilityActions={ACTIONS}
            onAccessibilityAction={act}
            delayLongPress={280}
            unstable_pressDelay={90}
            onPressIn={() => press(0.975)}
            onPressOut={() => press(1)}
            onPress={clock === null ? undefined : () => toggleTime(id)}
            onLongPress={(event) => onHold(event.nativeEvent.pageY)}
            style={[
              styles.bubble,
              { backgroundColor },
              sent
                ? {
                    borderTopRightRadius: joinTop ? 6 : 21,
                    borderBottomRightRadius: joinBottom ? 6 : 14,
                  }
                : {
                    borderTopLeftRadius: joinTop ? 6 : 21,
                    borderBottomLeftRadius: joinBottom ? 6 : 14,
                  },
            ]}
          >
            {children}
          </Pressable>
        </Animated.View>
      )}
      {under}
      {shown && clock !== null && (
        <AppText kind="caption" tone="muted" style={styles.clock}>
          {clock}
        </AppText>
      )}
    </View>
  );
}

const ACTIONS = [
  { name: "activate" },
  { name: "longpress", label: "Message actions" },
];

const styles = StyleSheet.create({
  row: { gap: 4 },
  right: { alignItems: "flex-end" },
  left: { alignItems: "flex-start" },
  width: { width: "100%" },
  bubble: {
    maxWidth: "86%",
    minHeight: 41,
    borderRadius: 21,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 8.5,
    justifyContent: "center",
  },
  clock: { marginHorizontal: 6 },
});
