import { useId, useMemo, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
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
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { DashboardAgentName } from "@/components/factory-dashboard/dashboard-agent-name";
import {
  LIST_CELL,
  LIST_HEAD,
  LIST_HEAD_CELL,
  LIST_HEIGHT,
  LIST_ONLY_NARROW,
  LIST_ONLY_WIDE,
  LIST_ROW,
  LIST_TABLE,
} from "@/components/factory-dashboard/dashboard-list";
import { DashboardListLoading } from "@/components/factory-dashboard/dashboard-list-loading";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  FactoryStatBody,
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import {
  WorkItemHistory,
  WorkItemTitle,
} from "@/components/factory-dashboard/factory-work-item-history";
import {
  useWorkItemsCounted,
  useWorkItemsListQuery,
} from "@/hooks/factory-dashboard/use-work-items-list-query";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { STAT_HEIGHT } from "@/lib/factory-dashboard/dashboard-bar-chart";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  factoryWidgetTitle,
  mergeWorkLabels,
  workLabelDisplay,
  workLabelTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  formatCount,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import {
  formatDeliveredDay,
  producerFallback,
  workItemSubtitle,
} from "@/lib/factory-dashboard/factory-work-items";
import { cn } from "@/lib/utils";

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
            data={data}
            state={config.state}
            limit={limit}
            onShowAll={() => setLimit(FACTORY_ITEMS_WIDGET_LIMIT_MAX)}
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

function ItemsControls(props: {
  readonly data: HostWorkItemsListResponseV20 | undefined;
  readonly state: FactoryWorkItemState | null;
  readonly limit: number;
  readonly onShowAll: () => void;
}): ReactNode {
  const { data, limit, onShowAll } = props;
  const { onFilterByLabel } = useDashboardTabScope();
  const showsMore =
    limit < FACTORY_ITEMS_WIDGET_LIMIT_MAX &&
    typeof data?.nextCursor === "string";
  const total = itemsCount(data, props.state);
  return (
    <div
      className="flex shrink-0 items-center gap-2 pt-1"
      data-usage-export-exclude=""
    >
      {onFilterByLabel === null ? null : (
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          data-testid="factory-recent-work-filter"
          onClick={onFilterByLabel}
        >
          Filter by label
        </Button>
      )}
      {showsMore ? (
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          data-testid="factory-recent-work-more"
          onClick={onShowAll}
        >
          {total === null ? "Show all" : `Show all ${formatCount(total)}`}
        </Button>
      ) : null}
    </div>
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

/** How many items a state has; `null` where the computer did not count. */
function itemsCount(
  data: HostWorkItemsListResponseV20 | undefined,
  state: FactoryWorkItemState | null,
): number | null {
  const counts = data?.counts ?? null;
  if (counts === null) return null;
  switch (state) {
    case null:
      return counts.all;
    case "revised":
      return counts.revised;
    case "open_defect":
      return counts.openDefects;
    case "fixed_defect":
      return counts.fixedDefects;
  }
}

/** Defects count whenever they were found; the other states are the period's. */
function itemsStatDetail(
  data: HostWorkItemsListResponseV20,
  state: FactoryWorkItemState | null,
): string | null {
  if (state === null) return null;
  if (state === "open_defect") return "any date";
  const all = data.counts?.all ?? null;
  return all === null ? null : `of ${formatCount(all)} delivered`;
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
    return (
      <FactoryWidgetFailed
        height={stat ? STAT_HEIGHT : LIST_HEIGHT}
        onRetry={props.onRetry}
      />
    );
  }
  if (data === undefined) {
    return stat ? (
      <Skeleton className={STAT_HEIGHT} />
    ) : (
      <DashboardListLoading lines="two" />
    );
  }
  if (stat) {
    const count = itemsCount(data, widget.query.state);
    return (
      <FactoryStatBody
        value={count === null ? NO_FIGURE : formatCount(count)}
        details={[itemsStatDetail(data, widget.query.state)].filter(
          (detail) => detail !== null,
        )}
      />
    );
  }
  if (data.items.length === 0) {
    return <p className={MUTED_TEXT}>No work in this period.</p>;
  }
  return <ItemsTable columns={widget.query.columns} items={data.items} />;
}

const COLUMN_LABELS: Readonly<Record<FactoryItemsWidgetColumn, string>> = {
  agent: "Agent",
  revisions: "Revisions",
  openDefects: "Open defects",
  delivered: "Delivered",
};

function ItemsTable(props: {
  readonly columns: readonly FactoryItemsWidgetColumn[];
  readonly items: readonly WorkItemSummary[];
}): ReactNode {
  return (
    <table className={LIST_TABLE} data-testid="factory-recent-work-table">
      <thead className={LIST_HEAD}>
        <tr>
          <th scope="col" className={LIST_HEAD_CELL}>
            Work item
          </th>
          {props.columns.map((column) => (
            <th
              key={column}
              scope="col"
              className={cn(LIST_HEAD_CELL, column !== "agent" && "text-right")}
            >
              {COLUMN_LABELS[column]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.items.map((item) => (
          <ItemRow key={item.itemId} columns={props.columns} item={item} />
        ))}
      </tbody>
    </table>
  );
}

function ItemRow(props: {
  readonly columns: readonly FactoryItemsWidgetColumn[];
  readonly item: WorkItemSummary;
}): ReactNode {
  const { columns, item } = props;
  const { client, epicId, hostId } = useDashboardTabScope();
  const readable = useHostSupportsMethod(hostId, "host.work.items.read");
  const regionId = useId();
  const [expanded, setExpanded] = useState(false);
  const openDefects = columns.includes("openDefects")
    ? item.reports.confirmedOpen
    : 0;
  const openHistory = readable ? () => setExpanded(true) : null;
  return (
    <>
      <tr
        className={cn(LIST_ROW, expanded && "border-b-0")}
        data-testid="factory-recent-work-row"
      >
        <th scope="row" className={cn(LIST_CELL, "font-normal")}>
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <WorkItemTitle
              item={item}
              canExpand={readable}
              expanded={expanded}
              onExpandedChange={setExpanded}
              controlsId={regionId}
            />
            <ItemCaption item={item} />
            <NarrowItemCaption item={item} columns={columns} />
          </div>
        </th>
        {columns.map((column) => (
          <td
            key={column}
            className={cn(
              LIST_CELL,
              LIST_ONLY_WIDE,
              column !== "agent" && "text-right tabular-nums",
            )}
          >
            <ItemCell column={column} item={item} onOpenDefects={openHistory} />
          </td>
        ))}
        <td className={cn(LIST_CELL, LIST_ONLY_NARROW, "text-right")}>
          <span className="flex items-center justify-end gap-3">
            {openDefects === 0 ? null : (
              <OpenDefectsPill
                label={`${formatCount(openDefects)} open ${openDefects === 1 ? "defect" : "defects"}`}
                onOpen={openHistory}
              />
            )}
            {columns.includes("delivered") ? (
              <DeliveredDay item={item} />
            ) : null}
          </span>
        </td>
      </tr>
      {expanded ? (
        <tr className={LIST_ROW}>
          <td colSpan={columns.length + 2} className="pb-2.5">
            <WorkItemHistory
              client={client}
              epicId={epicId}
              itemId={item.itemId}
              regionId={regionId}
              title={item.title}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

const CAPTION = "min-w-0 text-ui-xs text-muted-foreground";

/** The item's kind and its labels, each of which filters the tab by itself. */
function ItemCaption(props: { readonly item: WorkItemSummary }): ReactNode {
  const { item } = props;
  const { onAddLabel } = useDashboardTabScope();
  return (
    <span
      className={cn(
        CAPTION,
        "hidden flex-wrap items-baseline gap-x-1 @min-[36rem]:flex",
      )}
    >
      <span>{workItemSubtitle(item)}</span>
      {item.labels.map((label) => (
        <span key={workLabelTitle(label)} className="flex gap-x-1">
          <span aria-hidden>·</span>
          {onAddLabel === null ? (
            workLabelDisplay(label)
          ) : (
            <TooltipWrapper
              label={`Filter by ${workLabelTitle(label)}`}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <Button
                type="button"
                variant="name-link"
                size="inline-xs"
                onClick={() => onAddLabel(label)}
              >
                {workLabelDisplay(label)}
              </Button>
            </TooltipWrapper>
          )}
        </span>
      ))}
    </span>
  );
}

/** `Pull request by Canvas comments, 3 revisions`, where columns do not fit. */
function NarrowItemCaption(props: {
  readonly item: WorkItemSummary;
  readonly columns: readonly FactoryItemsWidgetColumn[];
}): ReactNode {
  const { item, columns } = props;
  const revisions = item.iterationCount;
  return (
    <span className={cn(CAPTION, LIST_ONLY_NARROW)}>
      {workItemSubtitle(item)}
      {columns.includes("agent") ? (
        <>
          {" by "}
          <ItemAgent item={item} size="inline-xs" />
        </>
      ) : null}
      {columns.includes("revisions") && revisions > 0
        ? `, ${formatCount(revisions)} ${revisions === 1 ? "revision" : "revisions"}`
        : null}
    </span>
  );
}

function ItemAgent(props: {
  readonly item: WorkItemSummary;
  readonly size: "inline" | "inline-xs";
}): ReactNode {
  const { item } = props;
  const { epicId } = useDashboardTabScope();
  const { agentId, epicId: producerEpicId } = item.producer;
  const fallback = producerFallback(item, epicId);
  if (agentId === null || producerEpicId !== epicId) return fallback;
  return (
    <DashboardAgentName
      agentId={agentId}
      fallback={fallback}
      size={props.size}
    />
  );
}

function DeliveredDay(props: { readonly item: WorkItemSummary }): ReactNode {
  const { firstDeliveredAt } = props.item;
  return (
    <span className="text-ui-xs whitespace-nowrap text-muted-foreground">
      {firstDeliveredAt === null
        ? NO_FIGURE
        : formatDeliveredDay(firstDeliveredAt)}
    </span>
  );
}

function ItemCell(props: {
  readonly column: FactoryItemsWidgetColumn;
  readonly item: WorkItemSummary;
  readonly onOpenDefects: (() => void) | null;
}): ReactNode {
  const { column, item } = props;
  switch (column) {
    case "agent":
      return <ItemAgent item={item} size="inline" />;
    case "revisions":
      return <Count value={item.iterationCount} />;
    case "openDefects": {
      const open = item.reports.confirmedOpen;
      return open === 0 ? (
        <Count value={open} />
      ) : (
        <OpenDefectsPill
          label={`${formatCount(open)} open`}
          onOpen={props.onOpenDefects}
        />
      );
    }
    case "delivered":
      return <DeliveredDay item={item} />;
  }
}

/** A count that recedes at zero. */
function Count(props: { readonly value: number }): ReactNode {
  return (
    <span className={cn(props.value === 0 && "text-muted-foreground")}>
      {formatCount(props.value)}
    </span>
  );
}

function OpenDefectsPill(props: {
  readonly label: string;
  readonly onOpen: (() => void) | null;
}): ReactNode {
  const { onOpen } = props;
  if (onOpen === null) return props.label;
  return (
    <Button
      type="button"
      variant="warning"
      size="pill"
      data-testid="factory-open-defects"
      onClick={onOpen}
    >
      {props.label}
      <ChevronRight
        data-icon="inline-end"
        aria-hidden
        data-usage-export-exclude=""
      />
    </Button>
  );
}
