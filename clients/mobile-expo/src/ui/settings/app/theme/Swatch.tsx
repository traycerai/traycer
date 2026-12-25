import { View } from "react-native";
import type { ThemePreset } from "@/lib/theme-presets";
import type { ThemeColors, ThemeToken } from "@/lib/themes/theme-definition";
import { useAppearance } from "../../../appearance";
import { themeColor, type Appearance } from "./palette";

const tokens: readonly ThemeToken[] = ["background", "foreground", "primary"];

/** A theme in three dots: its background, its text and its accent. */
export function Swatch({
  base,
  appearance,
  custom,
}: {
  base: ThemePreset;
  appearance: Appearance;
  custom: ThemeColors | undefined;
}) {
  const { colors } = useAppearance();
  return (
    <View accessible={false} style={{ flexDirection: "row" }}>
      {tokens.map((token, index) => (
        <View
          key={token}
          style={{
            width: 20,
            height: 20,
            marginLeft: index === 0 ? 0 : -7,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor:
              themeColor(base, appearance, custom, token) ?? colors.fill,
          }}
        />
      ))}
    </View>
  );
}
