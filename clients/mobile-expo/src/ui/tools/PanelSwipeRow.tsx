import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useAppearance } from "../appearance";
import { SwipeRow, type SwipeAction } from "../parts";

/**
 * A swipe row for lists drawn straight on a sheet or a screen. The actions
 * always sit under the row, so it takes the colour of what it is on.
 */
export function PanelSwipeRow({
  trailing,
  children,
}: {
  trailing: readonly SwipeAction[];
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const inSheet = useNavigation().getParent() !== undefined;
  return (
    <SwipeRow trailing={trailing}>
      <View
        style={{ backgroundColor: inSheet ? colors.sheet : colors.background }}
      >
        {children}
      </View>
    </SwipeRow>
  );
}
