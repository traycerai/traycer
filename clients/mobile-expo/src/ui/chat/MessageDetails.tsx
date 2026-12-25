import { Pressable, StyleSheet, View } from "react-native";
import { courierLiftedSendCard } from "@/components/courier/courier-transcript-projection";
import {
  formatFullTimestamp,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "../appearance";
import { AppText } from "../parts";
import { useNavigator } from "../shell/navigator";
import { turnRows } from "./segments/work/Turn";
import type { HeldMessage } from "./segments/types";

/** When and by whom a message was sent, and the turn it came from. */
export function MessageDetails({
  held,
  onDetailed,
}: {
  held: HeldMessage;
  onDetailed: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const navigator = useNavigator();
  const { message, segment, at } = held;
  const rows: (readonly [string, string])[] = [["From", held.author]];
  if (at !== null && hasRenderableMessageTime(at))
    rows.push(["Sent", formatFullTimestamp(at)]);
  if (message.steerBadge?.status === "steered")
    rows.push(["Delivery", "Steered into the running turn"]);
  const lifted = segment !== null && courierLiftedSendCard(segment) !== null;
  return (
    <View style={[styles.sheet, { paddingBottom: bottom + 16 }]}>
      <Rows rows={rows} />
      {lifted && (
        <AppText kind="footnote" tone="muted" style={styles.note}>
          Sent by an agent this bot started
        </AppText>
      )}
      {message.role === "assistant" && (
        <>
          <AppText
            kind="footnote"
            tone="muted"
            weight="600"
            accessibilityRole="header"
            style={styles.note}
          >
            Turn
          </AppText>
          <Rows rows={turnRows(message)} />
        </>
      )}
      {onDetailed !== null && (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            navigator.back();
            onDetailed();
          }}
          style={({ pressed }) => [
            styles.group,
            styles.open,
            { backgroundColor: pressed ? colors.selected : colors.row },
          ]}
        >
          <AppText kind="body" tone="accent">
            Open in Detailed view
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

function Rows({ rows }: { rows: readonly (readonly [string, string])[] }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.group, { backgroundColor: colors.row }]}>
      {rows.map(([label, value], index) => (
        <View
          key={label}
          accessible
          style={[
            styles.row,
            index > 0 && {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.border,
            },
          ]}
        >
          <AppText kind="body">{label}</AppText>
          <AppText kind="body" tone="muted" selectable style={styles.value}>
            {value}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: 20, paddingTop: 12, gap: 8 },
  group: { borderRadius: 14, borderCurve: "continuous", overflow: "hidden" },
  note: { marginHorizontal: 16, marginTop: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  value: { flexShrink: 1, textAlign: "right" },
  open: {
    minHeight: 46,
    marginTop: 8,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
});
