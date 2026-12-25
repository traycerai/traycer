import type {
  FactoryBuiltInTabId,
  FactoryDashboardTab,
  FactoryWidgetV2,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import { visibleDashboardWidgets } from "@/lib/factory-dashboard/dashboard-tabs";
import { freshnessNote } from "@/lib/factory-dashboard/factory-dashboard-model";
import { AppText, EmptyState } from "../../parts";
import { LabelFilter } from "./LabelFilter";
import { useTabMetrics } from "./metrics";
import {
  PickProvider,
  TabScopeProvider,
  type TabScope,
  type WorkRequest,
} from "./scope";
import { AgentsWidget } from "./widgets/Agents";
import { CustomWidget } from "./widgets/Custom";
import { ItemsWidget } from "./widgets/Items";
import { SandboxesWidget } from "./widgets/Sandboxes";
import { SummaryWidget } from "./widgets/Summary";
import { UsageWidget } from "./widgets/Usage";
import { WorkWidget } from "./widgets/Work";

const NO_LABELS: readonly FactoryWorkLabel[] = [];

/**
 * Any tab, drawn from its widgets alone. Mount it under the tab's id: the
 * picked day, the lists opened and the switches turned are of one visit.
 */
export function TabBody({
  tab,
  range,
  labels,
  onLabelsChange,
  onAddLabel,
  openerFor,
  openWork,
  onAskForCharts,
  onAskAgent,
}: {
  tab: FactoryDashboardTab;
  range: DashboardPeriodRange;
  /** `null` while the tab is not filtered. */
  labels: readonly FactoryWorkLabel[] | null;
  onLabelsChange: (labels: readonly FactoryWorkLabel[]) => void;
  onAddLabel: () => void;
  openerFor: (tabId: FactoryBuiltInTabId) => (() => void) | null;
  openWork: ((request: WorkRequest) => void) | null;
  /** Asks an agent for charts; `null` for a viewer who may not. */
  onAskForCharts: (() => void) | null;
  /** The same, with the request already written. */
  onAskAgent: ((note: string) => void) | null;
}) {
  const widgets = useMemo(() => visibleDashboardWidgets(tab), [tab]);
  const labelFilter = labels ?? NO_LABELS;
  const metrics = useTabMetrics(range.windowDays, widgets, labelFilter);
  const scope = useMemo(
    (): TabScope => ({
      tabId: tab.tabId,
      range,
      labelFilter,
      metrics,
      openerFor,
      openWork,
      // Work is where the list itself is what a person came to narrow.
      onFilterByLabel:
        tab.tabId === "work" && labels === null ? onAddLabel : null,
      onAskAgent,
    }),
    [
      labelFilter,
      labels,
      metrics,
      onAddLabel,
      onAskAgent,
      openWork,
      openerFor,
      range,
      tab.tabId,
    ],
  );
  const note = freshnessNote(metrics.freshness);
  return (
    <TabScopeProvider value={scope}>
      <PickProvider>
        <View style={styles.tab}>
          {labels !== null && (
            <LabelFilter
              labels={labels}
              onChange={onLabelsChange}
              onAdd={onAddLabel}
            />
          )}
          {note !== null && (
            <AppText kind="caption" tone="muted">
              {note}
            </AppText>
          )}
          {widgets.length === 0 ? (
            <EmptyState
              symbol="chart.bar"
              title="No charts here yet."
              action={
                onAskForCharts === null
                  ? undefined
                  : {
                      label: "Ask an agent to add charts",
                      onPress: onAskForCharts,
                    }
              }
            />
          ) : (
            <View style={styles.grid}>
              {widgets.map((widget) => (
                // Keyed by the whole configuration, so an agent's change
                // resets the person's switches to what the agent chose.
                <View
                  key={JSON.stringify(widget)}
                  style={widget.layout.span === 1 ? styles.half : styles.whole}
                >
                  <Widget widget={widget} />
                </View>
              ))}
            </View>
          )}
        </View>
      </PickProvider>
    </TabScopeProvider>
  );
}

const Widget = memo(function Widget({ widget }: { widget: FactoryWidgetV2 }) {
  switch (widget.source) {
    case "work":
      return <WorkWidget widget={widget} />;
    case "usage":
      return <UsageWidget widget={widget} />;
    case "items":
      return <ItemsWidget widget={widget} />;
    case "custom":
      return <CustomWidget widget={widget} />;
    case "agents":
      return <AgentsWidget widget={widget} />;
    case "sandboxes":
      return <SandboxesWidget widget={widget} />;
    case "summary":
      return <SummaryWidget widget={widget} />;
  }
});

const styles = StyleSheet.create({
  tab: { gap: 12 },
  // The gaps are the cells' own, since a widget can draw nothing.
  grid: { flexDirection: "row", flexWrap: "wrap", margin: -5 },
  half: { flexBasis: "50%", flexGrow: 1, flexShrink: 1, padding: 5 },
  whole: { flexBasis: "100%", padding: 5 },
});
