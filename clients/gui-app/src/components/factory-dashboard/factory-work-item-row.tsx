import { useId, type ReactNode, type Ref } from "react";
import { ChevronRight } from "lucide-react";
import type {
  FactoryItemsWidgetColumn,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  DashboardAgentLabel,
  TaskAgentName,
} from "@/components/factory-dashboard/dashboard-agent-name";
import {
  LIST_CELL,
  LIST_HEAD,
  LIST_HEAD_CELL,
  LIST_ONLY_NARROW,
  LIST_ONLY_WIDE,
  LIST_TABLE,
} from "@/components/factory-dashboard/dashboard-list";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  WorkItemHistory,
  WorkItemTitle,
} from "@/components/factory-dashboard/factory-work-item-history";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  workLabelDisplay,
  workLabelKey,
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

const COLUMN_LABELS: Readonly<Record<FactoryItemsWidgetColumn, string>> = {
  agent: "Agent",
  revisions: "Revisions",
  openDefects: "Open defects",
  delivered: "Delivered",
};

const COLUMN_WIDTHS: Readonly<Record<FactoryItemsWidgetColumn, string>> = {
  agent: "w-1/5",
  revisions: "w-20",
  openDefects: "w-28",
  delivered: "w-20",
};

/**
 * A list of work items, each a {@link WorkItemRow}. Its columns hold still
 * whatever a row shows, and it narrows by its own width: an agent may give it
 * half a tab.
 */
export function WorkItemsTable(props: {
  readonly columns: readonly FactoryItemsWidgetColumn[];
  readonly testId: string;
  readonly ref: Ref<HTMLTableElement> | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const { ref, columns, testId, children } = props;
  return (
    <div className="@container">
      <table
        ref={ref}
        className={cn(
          LIST_TABLE,
          "block @min-[36rem]:table @min-[36rem]:table-fixed",
        )}
        data-testid={testId}
      >
        <colgroup className="hidden @min-[36rem]:table-column-group">
          <col />
          {columns.map((column) => (
            <col key={column} className={COLUMN_WIDTHS[column]} />
          ))}
        </colgroup>
        <thead className={LIST_HEAD}>
          <tr>
            <th scope="col" className={LIST_HEAD_CELL}>
              Work item
            </th>
            {columns.map((column) => (
              <th
                key={column}
                scope="col"
                className={cn(
                  LIST_HEAD_CELL,
                  column !== "agent" && "text-right",
                )}
              >
                {COLUMN_LABELS[column]}
              </th>
            ))}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}

/**
 * One work item with, when opened, its history: a table body of its own, so a
 * long list can measure and place the two together.
 */
export function WorkItemRow(props: {
  readonly columns: readonly FactoryItemsWidgetColumn[];
  readonly item: WorkItemSummary;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  /** Its place in a list that draws only what is on screen. */
  readonly placed: {
    readonly index: number;
    readonly ref: Ref<HTMLTableSectionElement>;
  } | null;
  /** Whether focus is inside the row; `null` where nobody asks. */
  readonly onFocusChange: ((within: boolean) => void) | null;
}): ReactNode {
  const { columns, item, expanded, onExpandedChange, placed, onFocusChange } =
    props;
  const { hostId } = useDashboardTabScope();
  const readable = useHostSupportsMethod(hostId, "host.work.items.read");
  const regionId = useId();
  const openHistory = readable ? () => onExpandedChange(true) : null;
  return (
    <tbody
      ref={placed?.ref}
      data-index={placed?.index}
      onFocus={onFocusChange === null ? undefined : () => onFocusChange(true)}
      onBlur={
        onFocusChange === null
          ? undefined
          : (event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                onFocusChange(false);
            }
      }
      className="block border-b border-border last:border-b-0 @min-[36rem]:table-row-group"
    >
      <tr
        className="flex items-center @min-[36rem]:table-row"
        data-testid="factory-recent-work-row"
      >
        <th scope="row" className={cn(LIST_CELL, "min-w-0 flex-1 font-normal")}>
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <WorkItemTitle
              item={item}
              canExpand={readable}
              expanded={expanded}
              onExpandedChange={onExpandedChange}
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
            {columns.includes("openDefects") ? (
              <Defects item={item} narrow onOpen={openHistory} />
            ) : null}
            {columns.includes("delivered") ? (
              <DeliveredDay item={item} />
            ) : null}
          </span>
        </td>
      </tr>
      {expanded ? (
        <tr className="flex @min-[36rem]:table-row">
          <td
            colSpan={columns.length + 1}
            className="flex min-w-0 flex-1 @min-[36rem]:table-cell"
          >
            <WorkItemHistory
              itemId={item.itemId}
              regionId={regionId}
              title={item.title}
            />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

/** Never wider than its cell, which lays out its lines by their own width. */
const CAPTION = "min-w-0 max-w-full text-ui-xs text-muted-foreground";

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
        <span
          key={workLabelKey(label)}
          className="flex min-w-0 items-baseline gap-x-1"
        >
          <span aria-hidden>·</span>
          {onAddLabel === null ? (
            <span className="truncate">{workLabelDisplay(label)}</span>
          ) : (
            <TooltipWrapper
              label={`Filter by ${workLabelDisplay(label)}`}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <Button
                type="button"
                variant="name-link"
                size="inline-xs"
                className="min-w-0 shrink"
                data-testid="factory-work-item-label"
                // The title is right above, inside a finger's usual area.
                data-own-hit-area=""
                onClick={() => onAddLabel(label)}
              >
                <span className="truncate">{workLabelDisplay(label)}</span>
              </Button>
            </TooltipWrapper>
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * `Pull request by Canvas comments, 3 revisions`, where columns do not fit. The
 * agent is words alone: on a phone a link's touch area would cover the title.
 */
function NarrowItemCaption(props: {
  readonly item: WorkItemSummary;
  readonly columns: readonly FactoryItemsWidgetColumn[];
}): ReactNode {
  const { item, columns } = props;
  const { epicId } = useDashboardTabScope();
  const { producer, iterationCount: revisions } = item;
  const kindOfAgent = producerFallback(item, epicId);
  return (
    <span className={cn(CAPTION, LIST_ONLY_NARROW)}>
      {workItemSubtitle(item)}
      {columns.includes("agent") ? (
        <>
          {" by "}
          {producer.agentId === null ? (
            kindOfAgent
          ) : (
            <DashboardAgentLabel
              epicId={producer.epicId}
              agentId={producer.agentId}
              fallback={kindOfAgent}
            />
          )}
        </>
      ) : null}
      {columns.includes("revisions") && revisions > 0
        ? `, ${formatCount(revisions)} ${revisions === 1 ? "revision" : "revisions"}`
        : null}
    </span>
  );
}

function ItemAgent(props: { readonly item: WorkItemSummary }): ReactNode {
  const { item } = props;
  const { epicId } = useDashboardTabScope();
  const { agentId, epicId: producerEpicId } = item.producer;
  const fallback = producerFallback(item, epicId);
  if (agentId === null) return fallback;
  return (
    <TaskAgentName
      epicId={producerEpicId}
      agentId={agentId}
      fallback={fallback}
      size="inline"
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
      return <ItemAgent item={item} />;
    case "revisions":
      return <Count value={item.iterationCount} />;
    case "openDefects":
      return (
        <Defects item={item} narrow={false} onOpen={props.onOpenDefects} />
      );
    case "delivered":
      return <DeliveredDay item={item} />;
    default: {
      const _exhaustive: never = column;
      return _exhaustive;
    }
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

/**
 * What is open on the item, as the way to its reports; with nothing open, what
 * was fixed. A narrow list has no column to say what the count is of.
 */
function Defects(props: {
  readonly item: WorkItemSummary;
  readonly narrow: boolean;
  readonly onOpen: (() => void) | null;
}): ReactNode {
  const { narrow, onOpen } = props;
  const { confirmedOpen, resolved } = props.item.reports;
  if (confirmedOpen === 0) {
    if (narrow) return null;
    if (resolved === 0) return <Count value={0} />;
    return (
      <span className="text-muted-foreground">
        {formatCount(resolved)} fixed
      </span>
    );
  }
  const noun = confirmedOpen === 1 ? " defect" : " defects";
  const label = `${formatCount(confirmedOpen)} open${narrow ? noun : ""}`;
  if (onOpen === null) return label;
  return (
    <Button
      type="button"
      variant="warning"
      size="pill"
      data-testid="factory-open-defects"
      onClick={onOpen}
    >
      {label}
      <ChevronRight
        data-icon="inline-end"
        aria-hidden
        data-usage-export-exclude=""
      />
    </Button>
  );
}
