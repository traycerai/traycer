import { StyleSheet, View } from "react-native";
import {
  PRESET_VALUES,
  type LayoutPresetId,
} from "@/lib/layout/layout-presets";
import { useAppearance } from "../../../appearance";

const dock = ["runningAgents", "changedFiles", "todo"] as const;

/** A chat in miniature, with as much showing as `preset` shows. */
export function PresetPicture({ preset }: { preset: LayoutPresetId }) {
  const { colors } = useAppearance();
  const values = PRESET_VALUES[preset];
  const line = (key: string, width: number) => (
    <View
      key={key}
      style={[styles.line, { width, backgroundColor: colors.border }]}
    />
  );
  const work = [
    ...(values.thinking.shown === "shown" ? [values.thinking.size] : []),
    values.toolActivity.size,
  ];
  const folded = dock.filter((region) => values[region].size === "chip");
  return (
    <View
      accessible={false}
      style={[
        styles.screen,
        { borderColor: colors.border, backgroundColor: colors.background },
      ]}
    >
      <View style={[styles.sent, { backgroundColor: colors.selected }]} />
      {work.map((size, index) =>
        size === "full" ? (
          <View key={index} style={styles.lines}>
            {line("first", 30)}
            {line("second", 24)}
          </View>
        ) : (
          line(String(index), 14)
        ),
      )}
      {line("answer", 40)}
      <View style={styles.foot}>
        {dock
          .filter((region) => !folded.includes(region))
          .map((region) => (
            <View
              key={region}
              style={[styles.row, { backgroundColor: colors.selected }]}
            />
          ))}
        {folded.length > 0 && (
          <View style={styles.chips}>
            {folded.map((region) => (
              <View
                key={region}
                style={[styles.chip, { backgroundColor: colors.selected }]}
              />
            ))}
          </View>
        )}
        <View style={[styles.composer, { borderColor: colors.border }]}>
          {values.contextUsage.style === "text" && line("usage", 12)}
          <View style={[styles.dot, { backgroundColor: colors.muted }]} />
          {values.mic.shown === "shown" && (
            <View style={[styles.dot, { backgroundColor: colors.muted }]} />
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    width: 56,
    height: 88,
    padding: 5,
    gap: 4,
    borderWidth: 1,
    borderRadius: 9,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  sent: { alignSelf: "flex-end", width: 24, height: 7, borderRadius: 3.5 },
  lines: { gap: 2 },
  line: { height: 2, borderRadius: 1 },
  foot: { marginTop: "auto", gap: 2 },
  row: { height: 4, borderRadius: 1.5 },
  chips: { flexDirection: "row", gap: 2 },
  chip: { width: 12, height: 4, borderRadius: 2 },
  composer: {
    height: 11,
    borderWidth: 1,
    borderRadius: 5.5,
    paddingHorizontal: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 2,
  },
  dot: { width: 4, height: 4, borderRadius: 2 },
});
