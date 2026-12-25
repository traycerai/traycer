import { memo } from "react";
import { StyleSheet, View } from "react-native";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { Mascot } from "../../../Mascot";
import { AppText } from "../../../parts";
import { useTranscript } from "../context";

/** What stands where the conversation begins. */
export const Introduction = memo(function Introduction({
  empty,
}: {
  empty: boolean;
}) {
  const { chat } = useTranscript();
  if (!empty)
    return chat.kind === "thread" && chat.createdAt !== undefined ? (
      <View style={styles.start}>
        <AppText kind="footnote" tone="muted">
          Thread started {courierDayLabel(chat.createdAt, Date.now())} at{" "}
          {courierClockLabel(chat.createdAt)}
        </AppText>
      </View>
    ) : null;
  return (
    <View style={styles.empty}>
      <View style={styles.face}>
        <Mascot chat={chat} />
      </View>
      <AppText kind="title" accessibilityRole="header" style={styles.centered}>
        {chat.title}
      </AppText>
      {chat.kind === "thread" && (
        <AppText kind="subhead" tone="muted" style={styles.centered}>
          The same bot, in a side conversation. It starts without the messages
          from your other threads.
        </AppText>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  start: { alignItems: "center", paddingTop: 16 },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 32,
    paddingVertical: 48,
  },
  face: { margin: 14, transform: [{ scale: 2.2 }] },
  centered: { textAlign: "center" },
});
