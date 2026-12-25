import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { formatRamSharePercent } from "@/lib/resources/format-resource-usage";
import {
  combineHeadlineResourceSummary,
  hostCpuCoresLabel,
  hostMemorySharePercent,
} from "@/lib/resources/headline-resource-summary";
import {
  formatMemoryBytesOrUnavailable,
  selectResourceMemoryMetric,
  UNAVAILABLE_DASH,
} from "@/lib/resources/memory-metric";
import type { GlobalResourceProjection } from "@/stores/resources/resources-registry";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../controls";
import { cpuText, memoryText } from "./model";

/** The computer's totals. A tap says what each of them counts. */
export function Summary({ reading }: { reading: GlobalResourceProjection }) {
  const { colors } = useAppearance();
  const [explained, explain] = useState(false);
  const { app, hostTree, owners } = reading;
  const metric = selectResourceMemoryMetric(reading, false);
  const summary = useMemo(
    () =>
      combineHeadlineResourceSummary({
        hostTree,
        app,
        owners,
        desktopApp: null,
        memoryMetric: metric,
      }),
    [hostTree, app, owners, metric],
  );
  if (!summary) return null;
  const share = hostMemorySharePercent(summary.memoryBytes, app);
  const filled = Math.min(100, Math.max(0, share ?? 0));
  const totals = [
    ["CPU", cpuText(summary.cpuSharePercent)],
    ["Memory", memoryText(summary.memoryBytes)],
    [
      "RAM share",
      share === null ? UNAVAILABLE_DASH : formatRamSharePercent(share),
    ],
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={totals.map((total) => total.join(" ")).join(", ")}
      accessibilityHint="Says what these count"
      accessibilityState={{ expanded: explained }}
      onPress={() => explain(!explained)}
      style={styles.box}
    >
      <View style={styles.totals}>
        {totals.map(([label, value]) => (
          <View key={label} style={styles.total}>
            <AppText kind="footnote" tone="muted" numberOfLines={1}>
              {label}
            </AppText>
            <AppText
              kind="title"
              weight="500"
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.number}
            >
              {value}
            </AppText>
          </View>
        ))}
        <Symbol
          name={explained ? "chevron.up" : "info.circle"}
          size={15}
          color={colors.muted}
        />
      </View>
      {share !== null && (
        <View style={[styles.track, { backgroundColor: colors.fill }]}>
          <View
            style={[
              styles.track,
              {
                width: `${filled}%`,
                backgroundColor:
                  filled >= 35
                    ? colors.danger
                    : filled >= 20
                      ? colors.notice
                      : colors.muted,
              },
            ]}
          />
        </View>
      )}
      {explained &&
        [
          hostCpuCoresLabel(summary.cpuPercent, app)?.replace(/^/, "CPU: ") ??
            "CPU: this host doesn’t report how many processors it has, so there is no total to take a share of.",
          `Memory here is ${metric.toUpperCase()}.`,
          `PSS: ${formatMemoryBytesOrUnavailable(summary.pssBytes)}. Memory that processes share is divided between them.`,
          `RSS: ${formatMemoryBytesOrUnavailable(summary.rssBytes)}. Memory that processes share is counted once for each.`,
          `Private: ${formatMemoryBytesOrUnavailable(summary.privateBytes)}. Memory only these processes use.`,
        ].map((line) => (
          <AppText key={line} kind="footnote" tone="muted">
            {line}
          </AppText>
        ))}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  totals: { flexDirection: "row", alignItems: "center", gap: 12 },
  total: { flex: 1, gap: 2 },
  number: { fontVariant: ["tabular-nums"] },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
});
