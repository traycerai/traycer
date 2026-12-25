import { StyleSheet } from "react-native";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { AppText } from "../../../parts";

/** Says when a reply did not reach where the person wrote from. */
export function ReplyDelivery({ stamp }: { stamp: ExternalReplyStamp }) {
  if (stamp.status !== "refused") return null;
  return (
    <AppText kind="caption" tone="error" style={styles.word}>
      Not delivered
    </AppText>
  );
}

const styles = StyleSheet.create({ word: { marginHorizontal: 6 } });
