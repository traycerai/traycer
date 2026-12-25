import { StyleSheet, Text, View } from "react-native";
import { Control } from "../../Chrome";
import { useCardControl } from "./clearance";
import { useCardColors } from "./kit";

export function Pager({
  page,
  count,
  turn,
}: {
  page: number;
  count: number;
  turn: (page: number) => void;
}) {
  const colors = useCardColors();
  const control = useCardControl();
  return (
    <View ref={control} style={styles.pager}>
      <Control
        label="Previous question"
        symbol="chevron.left"
        icon="chevron-left"
        disabled={page === 0}
        press={() => turn(page - 1)}
      />
      <Text style={[styles.count, { color: colors.muted }]}>
        {`${page + 1} of ${count}`}
      </Text>
      <Control
        label="Next question"
        symbol="chevron.right"
        icon="chevron-right"
        disabled={page === count - 1}
        press={() => turn(page + 1)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  pager: { flexDirection: "row", alignItems: "center", marginVertical: -12 },
  count: { fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] },
});
