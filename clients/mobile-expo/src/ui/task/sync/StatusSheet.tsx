import { StyleSheet, View } from "react-native";
import type { ComputerClient } from "../../../client";
import { AppText } from "../../shell/controls";
import { useTaskLive } from "../live";
import { useSyncStatus } from "./use-status";

/** The whole of what the menu's first line has room to begin. */
export function StatusSheet({
  computer,
  taskId,
}: {
  computer: ComputerClient;
  taskId: string;
}) {
  const { live } = useTaskLive(computer, taskId);
  const { text, details } = useSyncStatus(computer, taskId, live).words;
  return (
    <View accessibilityLiveRegion="polite" style={styles.page}>
      <AppText kind="body" weight="600">
        {text}
      </AppText>
      {details.map((sentence) => (
        <AppText key={sentence} kind="subhead" tone="muted">
          {sentence}
        </AppText>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 10, paddingHorizontal: 24, paddingTop: 12, paddingBottom: 28 },
});
