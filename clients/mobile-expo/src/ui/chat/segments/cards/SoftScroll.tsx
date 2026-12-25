import { LinearGradient } from "expo-linear-gradient";
import { type ReactNode, useCallback, useRef, useState } from "react";
import {
  ScrollView,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useAppearance } from "../../../appearance";

const EDGE = 28;

/** Cards that scroll in a limited height, and fade where more of them follow. */
export function SoftScroll({
  maxHeight,
  style,
  children,
}: {
  maxHeight: number;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { colors, dark } = useAppearance();
  const page = dark ? colors.background : colors.card;
  const clear = page + "00";
  const place = useRef({ offset: 0, shown: 0, whole: 0 });
  const [more, setMore] = useState({ above: false, below: false });
  const moved = useCallback((next: Partial<typeof place.current>) => {
    place.current = { ...place.current, ...next };
    const { offset, shown, whole } = place.current;
    const above = offset > 1;
    const below = whole - shown - offset > 1;
    setMore((last) =>
      last.above === above && last.below === below ? last : { above, below },
    );
  }, []);
  return (
    <View style={styles.box}>
      <ScrollView
        style={[styles.scroll, { maxHeight }]}
        contentContainerStyle={style}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
        scrollEventThrottle={32}
        onLayout={({ nativeEvent }) =>
          moved({ shown: nativeEvent.layout.height })
        }
        onContentSizeChange={(_width, whole) => moved({ whole })}
        onScroll={({ nativeEvent }) =>
          moved({ offset: nativeEvent.contentOffset.y })
        }
      >
        {children}
      </ScrollView>
      {more.above ? (
        <LinearGradient
          pointerEvents="none"
          colors={[page, clear]}
          style={[styles.edge, styles.top]}
        />
      ) : null}
      {more.below ? (
        <LinearGradient
          pointerEvents="none"
          colors={[clear, page]}
          style={[styles.edge, styles.bottom]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexShrink: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  edge: { position: "absolute", left: 0, right: 0, height: EDGE },
  top: { top: -1 },
  bottom: { bottom: -1 },
});
