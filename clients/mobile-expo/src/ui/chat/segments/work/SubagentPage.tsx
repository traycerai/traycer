import { FlatList, StyleSheet, View } from "react-native";
import type { SubagentSegment } from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { useLiveSegment } from "../context";
import { Entry, SubagentAnswer, SubagentTask, useTimeline } from "./Subagent";

/** A helper's transcript as a screen of its own. It follows the helper. */
export function SubagentPage({ opened }: { opened: SubagentSegment }) {
  const live = useLiveSegment(opened.id);
  const segment = live?.kind === "subagent" ? live : opened;
  const { colors } = useAppearance();
  const timeline = useTimeline(segment.children, segment.isStreaming);
  return (
    <FlatList
      data={timeline}
      keyExtractor={(item) => item.id}
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.page}
      ListHeaderComponent={
        <View style={styles.part}>
          <SubagentTask segment={segment} />
        </View>
      }
      ListFooterComponent={
        <View style={styles.part}>
          <SubagentAnswer segment={segment} />
        </View>
      }
      renderItem={({ item }) => <Entry item={item} />}
    />
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingVertical: 12 },
  part: { gap: 12, paddingVertical: 6 },
});
