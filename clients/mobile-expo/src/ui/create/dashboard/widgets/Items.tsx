import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryWorkItemState,
} from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  factoryWidgetTitle,
  mergeWorkLabels,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  formatCount,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import { workStateCount } from "@/lib/factory-dashboard/factory-work-items";
import { SkeletonRows } from "../../../parts";
import { Card, Failed, Ghost, Link, Muted, StatBody } from "../Card";
import { countsWork, useWorkItems, type Answer } from "../reads";
import {
  supports,
  useTabScope,
  useTaskScope,
  type WorkRequest,
} from "../scope";
import { WorkItemRow } from "../WorkItemRow";

type Widget = DashboardWidgetOf<"items">;
type Work = Answer<"host.work.items.list">;

/** The task's work items: how many there are, or the newest of them. */
export function ItemsWidget({ widget }: { widget: Widget }) {
  const { remote } = useTaskScope();
  const { range, labelFilter, tabId } = useTabScope();
  const { query: config } = widget;
  const [limit, setLimit] = useState(config.limit);
  const labels = useMemo(
    () => mergeWorkLabels(config.labels, labelFilter),
    [config.labels, labelFilter],
  );
  const tooManyLabels =
    labels !== null && labels.length > FACTORY_WORK_LABEL_FILTER_MAX;
  const stat = widget.visualization === "stat";
  const answer = useWorkItems({
    windowDays: range.windowDays,
    basis: config.sortBy,
    // A stat reads the counts, which hold every state, so stats and the list
    // they open share one answer.
    state: stat ? null : config.state,
    kinds: config.kinds,
    labels,
    limit,
    enabled: !tooManyLabels,
  });
  const { data } = answer;
  const nothingYet =
    data?.items.length === 0 && range.coversTask && labels === null;
  // Overview's work card already says nothing was delivered yet.
  if (nothingYet && !stat && tabId === "overview") return null;
  const answers =
    supports(remote, "host.work.items.list") &&
    (countsWork(remote) || (!stat && config.state === null));
  return (
    <Card
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      heading={null}
      controls={null}
      draws="other"
      notes={[]}
    >
      {!answers ? (
        <Muted>Not available here yet.</Muted>
      ) : tooManyLabels ? (
        <Muted>
          Too many label filters for this widget. Remove one to see it.
        </Muted>
      ) : data === null ? (
        answer.error !== null && !answer.loading ? (
          <Failed onRetry={() => void answer.refresh()} />
        ) : stat ? (
          <Ghost height={48} />
        ) : (
          <SkeletonRows count={3} />
        )
      ) : stat ? (
        <ItemsStat widget={widget} data={data} />
      ) : (
        <>
          {data.items.length === 0 ? (
            <Muted>
              {nothingYet ? "No work yet." : "No work in this period."}
            </Muted>
          ) : (
            <View>
              {data.items.map((item) => (
                <WorkItemRow
                  key={item.itemId}
                  item={item}
                  columns={config.columns}
                />
              ))}
            </View>
          )}
          <Ways
            widget={widget}
            data={data}
            onRaiseLimit={
              limit < FACTORY_ITEMS_WIDGET_LIMIT_MAX
                ? () => setLimit(FACTORY_ITEMS_WIDGET_LIMIT_MAX)
                : null
            }
          />
        </>
      )}
    </Card>
  );
}

/**
 * What the list of all work must be opened on to hold a widget's items. It
 * goes by first delivery whatever the widget sorts by, as the tiles count.
 */
function workRequestOf(widget: Widget): WorkRequest {
  const { state, kinds, labels } = widget.query;
  return {
    title:
      kinds === null && labels === null
        ? null
        : factoryWidgetTitle(widget, "all"),
    state,
    kinds,
    labels,
  };
}

/**
 * The ways on from a list that shows the newest few. A widget that goes by
 * last change counts other items than the list it opens, so it says no number.
 */
function Ways({
  widget,
  data,
  onRaiseLimit,
}: {
  widget: Widget;
  data: Work;
  /** Shows more in place, where there is no Work tab to open. */
  onRaiseLimit: (() => void) | null;
}) {
  const { onFilterByLabel, openWork } = useTabScope();
  const total = workStateCount(data.counts ?? null, widget.query.state);
  const showAll =
    data.nextCursor === null
      ? null
      : openWork === null
        ? onRaiseLimit
        : () => openWork(workRequestOf(widget));
  if (showAll === null && onFilterByLabel === null) return null;
  return (
    <View style={styles.ways}>
      {showAll !== null && (
        <Link
          label={
            total === null || widget.query.sortBy === "updated"
              ? "Show all"
              : `Show all ${formatCount(total)}`
          }
          onPress={showAll}
        />
      )}
      {onFilterByLabel !== null && (
        <Link label="Filter by label" onPress={onFilterByLabel} />
      )}
    </View>
  );
}

/** Defects count whenever they were found; the other states are the period's. */
function statDetails(
  data: Work,
  state: FactoryWorkItemState | null,
  labels: number,
): readonly string[] {
  if (state === null) return [];
  if (state === "open_defect") {
    if (labels === 0) return ["any date"];
    return ["any date", labels === 1 ? "with this label" : "with these labels"];
  }
  const all = data.counts?.all ?? null;
  return all === null ? [] : [`of ${formatCount(all)} delivered`];
}

/** How many, opening the list of them. */
function ItemsStat({ widget, data }: { widget: Widget; data: Work }) {
  const { labelFilter, openWork } = useTabScope();
  const { state } = widget.query;
  const count = workStateCount(data.counts ?? null, state);
  return (
    <StatBody
      value={count === null ? NO_FIGURE : formatCount(count)}
      more={null}
      details={statDetails(data, state, labelFilter.length)}
      onOpen={
        count === null || count === 0 || openWork === null
          ? null
          : () => openWork(workRequestOf(widget))
      }
    />
  );
}

const styles = StyleSheet.create({
  ways: { flexDirection: "row", flexWrap: "wrap", columnGap: 18, rowGap: 8 },
});
