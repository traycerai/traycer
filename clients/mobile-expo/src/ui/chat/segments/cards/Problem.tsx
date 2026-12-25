import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { AppText, Symbol } from "../../../parts";
import { useCardColors } from "./kit";

/** The frame of a turn that did not end as it should. */
export function Problem({
  interrupted,
  headline,
  aside,
  children,
}: {
  /** The provider stopped the turn; nothing is broken. */
  interrupted: boolean;
  headline: string;
  aside: ReactNode;
  children: ReactNode;
}) {
  const colors = useCardColors();
  const color = interrupted ? colors.notice : colors.danger;
  return (
    <View style={[styles.card, { backgroundColor: colors.fill }]}>
      <View style={styles.head}>
        <Symbol name="exclamationmark.triangle.fill" size={15} color={color} />
        <AppText kind="callout" weight="600" style={[styles.title, { color }]}>
          {headline}
        </AppText>
        {aside}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    borderRadius: 21,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1 },
});
