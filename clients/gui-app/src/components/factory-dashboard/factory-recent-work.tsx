import { useId, useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryWorkLabel,
  type HostWorkItemsListResponse,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { FactoryWidgetCard } from "@/components/factory-dashboard/factory-widget-card";
import {
  WorkItemHistory,
  WorkItemTitle,
} from "@/components/factory-dashboard/factory-work-item-history";
import { WorkProducerName } from "@/components/factory-dashboard/factory-work-producer";
import { WorkRefLink } from "@/components/factory-dashboard/factory-work-ref-link";
import { useWorkItemsListQuery } from "@/hooks/factory-dashboard/use-work-items-list-query";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  factoryWidgetTitle,
  formatCount,
  mergeWorkLabels,
  workLabelDisplay,
  workLabelTitle,
  type FactoryItemsWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  recentWorkCountLabel,
  workItemQualityBadge,
  workItemSubtitle,
} from "@/lib/factory-dashboard/factory-work-items";

/**
 * The task's recent work items, newest change first, with the label filter
 * applied. A label on a row adds itself to the filter. Its first page is the
 * widget's own size; "Show more" grows it to the host's page cap.
 */
export function FactoryRecentWork(props: {
  readonly widget: FactoryItemsWidget;
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly windowDays: number;
  readonly open: boolean;
  readonly supported: boolean;
  /** The host reads item history: rows open into it. */
  readonly readSupported: boolean;
  readonly labelFilter: readonly FactoryWorkLabel[];
  readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
}): ReactNode {
  const { widget } = props;
  const [limit, setLimit] = useState(widget.query.limit);
  const labels = useMemo(
    () => mergeWorkLabels(widget.query.labels, props.labelFilter),
    [widget.query.labels, props.labelFilter],
  );
  const tooManyLabels =
    labels !== null && labels.length > FACTORY_WORK_LABEL_FILTER_MAX;
  const query = useWorkItemsListQuery({
    client: props.client,
    epicId: props.epicId,
    windowDays: props.windowDays,
    kinds: widget.query.kinds,
    labels,
    limit,
    enabled: props.open && props.supported && !tooManyLabels,
  });
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      controls={<RecentWorkCount data={query.data} />}
      notes={[]}
    >
      <RecentWorkState
        epicId={props.epicId}
        client={props.client}
        supported={props.supported}
        readSupported={props.readSupported}
        tooManyLabels={tooManyLabels}
        windowDays={props.windowDays}
        filtered={labels !== null}
        query={query}
        canShowMore={limit < FACTORY_ITEMS_WIDGET_LIMIT_MAX}
        onShowMore={() => setLimit(FACTORY_ITEMS_WIDGET_LIMIT_MAX)}
        onAddLabel={props.onAddLabel}
      />
    </FactoryWidgetCard>
  );
}

function RecentWorkCount(props: {
  readonly data: HostWorkItemsListResponse | undefined;
}): ReactNode {
  if (props.data === undefined) return null;
  return (
    <span className="text-ui-xs text-muted-foreground">
      {recentWorkCountLabel(props.data)}
    </span>
  );
}

const MUTED_TEXT = "text-ui-sm text-muted-foreground";
const LONGEST_PERIOD_DAYS = 90;

function noWorkText(props: {
  readonly windowDays: number;
  readonly filtered: boolean;
}): string {
  const text = props.filtered
    ? `No work with these labels in the last ${props.windowDays} days.`
    : `No work recorded in the last ${props.windowDays} days.`;
  return props.windowDays < LONGEST_PERIOD_DAYS
    ? `${text} Try a longer period.`
    : text;
}

/** What the list can show right now: a refusal, a wait, or its rows. */
function RecentWorkState(props: {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly supported: boolean;
  readonly readSupported: boolean;
  readonly tooManyLabels: boolean;
  readonly windowDays: number;
  /** Labels narrow the list. */
  readonly filtered: boolean;
  readonly query: SingleHostQueryResult<HostWorkItemsListResponse>;
  readonly canShowMore: boolean;
  readonly onShowMore: () => void;
  readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
}): ReactNode {
  const { query } = props;
  if (!props.supported) {
    return <p className={MUTED_TEXT}>Update this host to see this.</p>;
  }
  if (props.tooManyLabels) {
    return (
      <p className={MUTED_TEXT}>
        Too many label filters for this widget. Remove one to see it.
      </p>
    );
  }
  if (query.error !== null) {
    return <RecentWorkError onRetry={() => void query.refetch()} />;
  }
  if (query.data === undefined) return <Skeleton className="h-24 w-full" />;
  if (query.data.items.length === 0) {
    return <p className={MUTED_TEXT}>{noWorkText(props)}</p>;
  }
  return (
    <>
      <RecentWorkTable
        epicId={props.epicId}
        client={props.client}
        readSupported={props.readSupported}
        items={query.data.items}
        onAddLabel={props.onAddLabel}
      />
      {query.data.nextCursor !== null && props.canShowMore ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          data-testid="factory-recent-work-more"
          onClick={props.onShowMore}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}

function RecentWorkError(props: { readonly onRetry: () => void }): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui-sm">
      <p className="text-destructive">Couldn't load recent work.</p>
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        Retry
      </Button>
    </div>
  );
}

function RecentWorkTable(props: {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly readSupported: boolean;
  readonly items: readonly WorkItemSummary[];
  readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
}): ReactNode {
  return (
    <div className="max-h-80 overflow-auto">
      <table
        className="w-full text-left text-ui-sm"
        data-testid="factory-recent-work-table"
      >
        <thead className="text-ui-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 pr-3 font-medium">
              Work item
            </th>
            <th scope="col" className="py-1 pr-3 font-medium">
              Producer
            </th>
            <th scope="col" className="py-1 pr-3 font-medium">
              Labels
            </th>
            <th scope="col" className="py-1 pr-3 text-right font-medium">
              Iterations
            </th>
            <th scope="col" className="py-1 font-medium">
              Defect reports
            </th>
          </tr>
        </thead>
        <tbody>
          {props.items.map((item) => (
            <RecentWorkRow
              key={item.itemId}
              epicId={props.epicId}
              client={props.client}
              readSupported={props.readSupported}
              item={item}
              onAddLabel={props.onAddLabel}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

const RECENT_WORK_COLUMNS = 5;

function RecentWorkRow(props: {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly readSupported: boolean;
  readonly item: WorkItemSummary;
  readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
}): ReactNode {
  const { item } = props;
  const regionId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <tr
        className="border-t border-border/60 align-top"
        data-testid="factory-recent-work-row"
      >
        <td className="py-1.5 pr-3">
          <RecentWorkItemCell
            item={item}
            readSupported={props.readSupported}
            expanded={expanded}
            onExpandedChange={setExpanded}
            regionId={regionId}
          />
        </td>
        <td className="py-1.5 pr-3 text-muted-foreground">
          <WorkProducerName
            client={props.client}
            epicId={props.epicId}
            item={item}
          />
        </td>
        <td className="py-1.5 pr-3">
          <RecentWorkLabels
            labels={item.labels}
            onAddLabel={props.onAddLabel}
          />
        </td>
        <td className="py-1.5 pr-3 text-right tabular-nums text-foreground">
          {formatCount(item.iterationCount)}
        </td>
        <td className="py-1.5">
          <RecentWorkQuality item={item} />
        </td>
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={RECENT_WORK_COLUMNS} className="pb-2">
            <WorkItemHistory
              client={props.client}
              epicId={props.epicId}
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

/** The item's title, opening its history, over its kind, state and result. */
function RecentWorkItemCell(props: {
  readonly item: WorkItemSummary;
  readonly readSupported: boolean;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly regionId: string;
}): ReactNode {
  const { item } = props;
  return (
    <div className="flex min-w-0 flex-col">
      <WorkItemTitle
        item={item}
        canExpand={props.readSupported}
        expanded={props.expanded}
        onExpandedChange={props.onExpandedChange}
        controlsId={props.regionId}
      />
      <span className="flex min-w-0 flex-wrap gap-x-2 text-ui-xs text-muted-foreground">
        <span>{workItemSubtitle(item)}</span>
        {item.result === null ? null : (
          <WorkRefLink workRef={item.result} className={undefined} />
        )}
      </span>
    </div>
  );
}

function RecentWorkLabels(props: {
  readonly labels: readonly FactoryWorkLabel[];
  readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
}): ReactNode {
  return (
    <div className="flex flex-wrap gap-1">
      {props.labels.map((label) => (
        <TooltipWrapper
          key={workLabelTitle(label)}
          label={`Filter by ${workLabelTitle(label)}`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="outline"
            size="pill"
            disabled={props.onAddLabel === null}
            onClick={() => props.onAddLabel?.(label)}
          >
            {workLabelDisplay(label)}
          </Button>
        </TooltipWrapper>
      ))}
    </div>
  );
}

/** The item's defect reports: their state, or that none were reported. */
function RecentWorkQuality(props: {
  readonly item: WorkItemSummary;
}): ReactNode {
  const quality = workItemQualityBadge(props.item.quality);
  if (quality === null) {
    return <span className="text-muted-foreground">None reported</span>;
  }
  return <Badge variant={quality.variant}>{quality.label}</Badge>;
}
