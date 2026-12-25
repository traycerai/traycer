import { useEffect, useRef } from "react";
import {
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from "react-native";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import { Chip, Segmented } from "../../parts";

/** As many as fit side by side with their names whole. */
const SEGMENTS_MAX = 4;

export function TabRow({
  row,
  openTabId,
  onOpen,
}: {
  row: readonly DashboardRowTab[];
  openTabId: string;
  onOpen: (tabId: string) => void;
}) {
  const scroller = useRef<ScrollViewInstance>(null);
  const places = useRef(new Map<string, number>());
  useEffect(() => {
    const x = places.current.get(openTabId);
    if (x !== undefined)
      scroller.current?.scrollTo({ x: Math.max(0, x - 40), animated: true });
  }, [openTabId]);
  if (row.length < 2) return null;
  const previewed = row.some((entry) => entry.preview !== null);
  if (row.length <= SEGMENTS_MAX && !previewed)
    return (
      <View style={styles.segments}>
        <Segmented
          label="Tabs"
          options={row.map(({ tab }) => ({
            value: tab.tabId,
            label: tab.title,
          }))}
          value={openTabId}
          onChange={onOpen}
        />
      </View>
    );
  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.strip}
      contentContainerStyle={styles.chips}
    >
      {row.map(({ tab, preview }) => (
        <View
          key={tab.tabId}
          onLayout={({ nativeEvent }) =>
            places.current.set(tab.tabId, nativeEvent.layout.x)
          }
        >
          <Chip
            label={tab.title}
            symbol={preview === null ? undefined : "eye"}
            selected={tab.tabId === openTabId}
            onPress={() => onOpen(tab.tabId)}
          />
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  segments: { paddingHorizontal: 16, paddingBottom: 10 },
  strip: { flexGrow: 0 },
  chips: { paddingHorizontal: 16, paddingBottom: 10, gap: 8 },
});
