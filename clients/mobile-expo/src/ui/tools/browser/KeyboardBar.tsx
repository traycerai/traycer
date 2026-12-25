import { StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useAppearance } from "../../appearance";
import { IconButton } from "../../parts";

export const KEYBOARD_BAR_HEIGHT = 44;

/** Over the keyboard while the person types into a web page. */
export function KeyboardBar({
  bottom,
  onPaste,
  onHide,
}: {
  bottom: number;
  /** Null while nothing on the page takes text. */
  onPaste: (() => void) | null;
  onHide: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Animated.View
      entering={FadeIn.duration(120)}
      style={[
        styles.bar,
        {
          bottom,
          backgroundColor: colors.background,
          borderColor: colors.border,
        },
      ]}
    >
      {onPaste !== null && (
        <IconButton
          symbol="doc.on.clipboard"
          label="Paste"
          size={18}
          onPress={onPaste}
        />
      )}
      <View style={styles.space} />
      <IconButton
        symbol="keyboard.chevron.compact.down"
        label="Hide keyboard"
        onPress={onHide}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    height: KEYBOARD_BAR_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  space: { flex: 1 },
});
