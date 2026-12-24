import { useMemo, useState, type ReactNode } from "react";
import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryItemsWidgetColumn,
  type FactoryWorkItemState,
  type HostWorkItemsListResponseV20,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardListLoading } from "@/components/factory-dashboard/dashboard-list-loading";
import {
  useDashboardTabScope,
  type DashboardWorkRequest,
} from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  FactoryStatBody,
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import {
  WorkItemRow,
  WorkItemsTable,
} from "@/components/factory-dashboard/factory-work-item-row";
import {
  useWorkItemsCounted,
  useWorkItemsListQuery,
} from "@/hooks/factory-dashboard/use-work-items-list-query";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  factoryWidgetTitle,
  mergeWorkLabels,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  formatCount,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import {
  NONE_EXPANDED,
  withExpanded,
  workStateCount,
} from "@/lib/factory-dashboard/factory-work-items";

type ItemsWidget = DashboardWidgetOf<"items">;
type ItemsQuery = SingleHostQueryResult<HostWorkItemsListResponseV20>;

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

/** The task's work items: how many there are, or the newest of them. */
export function FactoryItemsWidget(props: {
  readonly widget: ItemsWidget;
}): ReactNode {
  const { widget } = props;
  const { client, epicId, hostId, open, range, labelFilter } =
    useDashboardTabScope();
  const { query: config } = widget;
  const [limit, setLimit] = useState(config.limit);
  const labels = useMemo(
    () => mergeWorkLabels(config.labels, labelFilter),
    [config.labels, labelFilter],
  );
  const tooManyLabels =
    labels !== null && labels.length > FACTORY_WORK_LABEL_FILTER_MAX;
  const supported = useHostSupportsMethod(hostId, "host.work.items.list");
  const query = useWorkItemsListQuery({
    client,
    hostId,
    epicId,
    windowDays: range.windowDays,
    basis: config.sortBy,
    // A stat reads the counts, which hold every state, so stats and the list
    // they open share one answer.
    state: widget.visualization === "stat" ? null : config.state,
    kinds: config.kinds,
    labels,
    limit,
    enabled: open && supported && !tooManyLabels,
  });
  const note = useItemsNote(widget, supported, tooManyLabels);
  const data = query.data;
  const table = widget.visualization === "table";
  const nothingYet =
    data?.items.length === 0 && range.coversTask && labels === null;
  if (nothingYet && table) return null;
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      frame={table ? "list" : "card"}
      controls={
        table ? (
          <ItemsControls
            widget={widget}
            data={data}
            onRaiseLimit={
              limit < FACTORY_ITEMS_WIDGET_LIMIT_MAX
                ? () => setLimit(FACTORY_ITEMS_WIDGET_LIMIT_MAX)
                : null
            }
          />
        ) : null
      }
      notes={[]}
    >
      {note === null ? (
        <ItemsState
          widget={widget}
          query={query}
          onRetry={() => retryDashboardRead(hostId, query.refetch)}
        />
      ) : (
        <p className={MUTED_TEXT}>{note}</p>
      )}
    </FactoryWidgetCard>
  );
}

/** What the list of all work must be opened on to hold a widget's items. */
function workRequestOf(widget: ItemsWidget): DashboardWorkRequest {
  const { sortBy, state, kinds, labels } = widget.query;
  return { basis: sortBy, state, kinds, labels };
}

/** The ways on from a list that shows the newest few. */
function ItemsControls(props: {
  readonly widget: ItemsWidget;
  readonly data: HostWorkItemsListResponseV20 | undefined;
  /** Shows more in place, where there is no Work tab to open. */
  readonly onRaiseLimit: (() => void) | null;
}): ReactNode {
  const { widget, data } = props;
  const { onFilterByLabel, openWorkRequest, tabId } = useDashboardTabScope();
  const total = workStateCount(data?.counts ?? null, widget.query.state);
  const showAll =
    openWorkRequest === null
      ? props.onRaiseLimit
      : () => openWorkRequest(workRequestOf(widget));
  return (
    <span
      className="flex shrink-0 items-center gap-2 pt-1"
      data-usage-export-exclude=""
    >
      {tabId === "work" ? (
        <span className="hidden @min-[36rem]:flex">
          <Button
            type="button"
            variant="underlined"
            size="inline-xs"
            data-testid="factory-recent-work-filter"
            onClick={onFilterByLabel}
          >
            Filter by label
          </Button>
        </span>
      ) : null}
      {typeof data?.nextCursor === "string" && showAll !== null ? (
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          data-testid="factory-recent-work-more"
          onClick={showAll}
        >
          {total === null ? "Show all" : `Show all ${formatCount(total)}`}
        </Button>
      ) : null}
    </span>
  );
}

/** Why the widget cannot answer here at all; `null` when it can. */
function useItemsNote(
  widget: ItemsWidget,
  supported: boolean,
  tooManyLabels: boolean,
): string | null {
  const { hostId } = useDashboardTabScope();
  const counted = useWorkItemsCounted(hostId);
  const needsCounts =
    widget.visualization === "stat" || widget.query.state !== null;
  if (!supported || (needsCounts && !counted)) return "Not available here yet.";
  if (tooManyLabels) {
    return "Too many label filters for this widget. Remove one to see it.";
  }
  return null;
}

/** Defects count whenever they were found; the other states are the period's. */
function itemsStatDetails(
  data: HostWorkItemsListResponseV20,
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

function ItemsState(props: {
  readonly widget: ItemsWidget;
  readonly query: ItemsQuery;
  readonly onRetry: () => void;
}): ReactNode {
  const { widget, query } = props;
  const { data } = query;
  const stat = widget.visualization === "stat";
  if (query.error !== null) {
    return <FactoryWidgetFailed onRetry={props.onRetry} />;
  }
  if (data === undefined) {
    return stat ? (
      <Skeleton className="h-13 w-full" />
    ) : (
      <DashboardListLoading rows={3} />
    );
  }
  if (stat) return <ItemsStat widget={widget} data={data} />;
  if (data.items.length === 0) {
    return <p className={MUTED_TEXT}>No work in this period.</p>;
  }
  return <RecentWork columns={widget.query.columns} items={data.items} />;
}

/** How many, opening the list of them. */
function ItemsStat(props: {
  readonly widget: ItemsWidget;
  readonly data: HostWorkItemsListResponseV20;
}): ReactNode {
  const { widget, data } = props;
  const { labelFilter, openWorkRequest } = useDashboardTabScope();
  const { state } = widget.query;
  const count = workStateCount(data.counts, state);
  const value = count === null ? NO_FIGURE : formatCount(count);
  return (
    <FactoryStatBody
      value={
        count === null || count === 0 || openWorkRequest === null ? (
          value
        ) : (
          <Button
            type="button"
            variant="underlined"
            size="inline-figure"
            aria-label={`${factoryWidgetTitle(widget, "all")}: ${value}`}
            data-testid="factory-stat-open"
            onClick={() => openWorkRequest(workRequestOf(widget))}
          >
            {value}
          </Button>
        )
      }
      details={itemsStatDetails(data, state, labelFilter.length)}
    />
  );
}

function RecentWork(props: {
  readonly columns: readonly FactoryItemsWidgetColumn[];
  readonly items: readonly WorkItemSummary[];
}): ReactNode {
  const { columns, items } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(NONE_EXPANDED);
  return (
    <WorkItemsTable
      columns={columns}
      testId="factory-recent-work-table"
      ref={undefined}
    >
      {items.map((item) => (
        <WorkItemRow
          key={item.itemId}
          columns={columns}
          item={item}
          expanded={expanded.has(item.itemId)}
          onExpandedChange={(open) =>
            setExpanded((current) => withExpanded(current, item.itemId, open))
          }
          placed={null}
        />
      ))}
    </WorkItemsTable>
  );
}
