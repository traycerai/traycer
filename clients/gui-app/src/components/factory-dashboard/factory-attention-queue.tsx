import { useId, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  WORK_ITEM_ATTENTION_REASONS,
  type FactoryWorkLabel,
  type HostWorkItemsAttentionResponse,
  type WorkItemAttentionReason,
} from "@traycer/protocol/host/factory-dashboard";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  WorkItemHistory,
  WorkItemTitle,
} from "@/components/factory-dashboard/factory-work-item-history";
import { WorkProducerName } from "@/components/factory-dashboard/factory-work-producer";
import { WorkRefLink } from "@/components/factory-dashboard/factory-work-ref-link";
import { useWorkItemsAttentionQueries } from "@/hooks/factory-dashboard/use-work-items-attention-queries";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  attentionCount,
  attentionCountLabel,
  attentionReasonBadge,
  attentionScopeNote,
  attentionShownLabel,
  attentionWaitingLabel,
  mergeAttentionPages,
  staleAfterDays,
  type AttentionCounts,
  type AttentionRow,
} from "@/lib/factory-dashboard/factory-work-attention";
import { workItemSubtitle } from "@/lib/factory-dashboard/factory-work-items";

interface AttentionQueueProps {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly labelFilter: readonly FactoryWorkLabel[];
  /** The host reads item history: rows open into it. */
  readonly readSupported: boolean;
}

/**
 * What needs the task's owners, ahead of every figure: open defects, reports
 * nobody has confirmed or dismissed, and drafts or revisions gone quiet. It
 * covers every open item whatever the period, narrowed only by work labels,
 * and says so. Counts are exact; the list opens a page at a time and says
 * how much of it is shown, and each row opens into the item's history.
 */
const FIRST_PAGE: readonly (string | null)[] = [null];

export function FactoryAttentionQueue(props: AttentionQueueProps): ReactNode {
  const headingId = useId();
  const [reason, setReason] = useState<WorkItemAttentionReason | null>(null);
  // The counts ignore `reasons`, so they come from the unnarrowed first page:
  // the default list's own request, and still there while a narrowed list
  // loads, so a pressed count keeps its place and focus.
  const summary = useWorkItemsAttentionQueries({
    client: props.client,
    epicId: props.epicId,
    labels: props.labelFilter,
    reason: null,
    cursors: FIRST_PAGE,
    enabled: props.open,
  }).at(0)?.data;
  // Another task or filter starts the list again from its first page.
  const scopeKey = JSON.stringify([props.epicId, reason, props.labelFilter]);
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-card/40 p-3"
      data-testid="factory-attention"
    >
      <AttentionHeader
        headingId={headingId}
        summary={summary}
        labelFilter={props.labelFilter}
        reason={reason}
        onReasonChange={setReason}
      />
      <AttentionPages key={scopeKey} {...props} reason={reason} />
    </section>
  );
}

type AttentionPage = HostQueryResult<HostWorkItemsAttentionResponse>;

function AttentionPages(
  props: AttentionQueueProps & {
    readonly reason: WorkItemAttentionReason | null;
  },
): ReactNode {
  const [cursors, setCursors] =
    useState<readonly (string | null)[]>(FIRST_PAGE);
  const pages = useWorkItemsAttentionQueries({
    client: props.client,
    epicId: props.epicId,
    labels: props.labelFilter,
    reason: props.reason,
    cursors,
    enabled: props.open,
  });
  const showMore = (cursor: string): void => setCursors([...cursors, cursor]);
  return <AttentionState {...props} pages={pages} onShowMore={showMore} />;
}

function AttentionHeader(props: {
  readonly headingId: string;
  readonly summary: HostWorkItemsAttentionResponse | undefined;
  readonly labelFilter: readonly FactoryWorkLabel[];
  readonly reason: WorkItemAttentionReason | null;
  readonly onReasonChange: (reason: WorkItemAttentionReason | null) => void;
}): ReactNode {
  const first = props.summary;
  return (
    <>
      <h3
        id={props.headingId}
        className="text-ui-sm font-medium text-foreground"
      >
        Needs attention
      </h3>
      <p
        className="text-ui-xs text-muted-foreground/80"
        data-testid="factory-attention-scope"
      >
        {attentionScopeNote(props.labelFilter)}
      </p>
      {first === undefined || first.counts.total === 0 ? null : (
        <AttentionReasonFilter
          counts={first.counts}
          staleDays={staleAfterDays(first.staleAfterMs)}
          reason={props.reason}
          onReasonChange={props.onReasonChange}
        />
      )}
    </>
  );
}

/**
 * The exact count behind each reason, each one a switch that narrows the
 * list to it. An item with two reasons is in both counts.
 */
function AttentionReasonFilter(props: {
  readonly counts: AttentionCounts;
  readonly staleDays: number;
  readonly reason: WorkItemAttentionReason | null;
  readonly onReasonChange: (reason: WorkItemAttentionReason | null) => void;
}): ReactNode {
  return (
    <div
      role="group"
      aria-label="Show only"
      className="flex flex-wrap gap-1.5"
      data-testid="factory-attention-counts"
    >
      {WORK_ITEM_ATTENTION_REASONS.map((reason) => {
        const count = attentionCount(props.counts, reason);
        const pressed = props.reason === reason;
        return (
          <Button
            key={reason}
            type="button"
            variant="outline"
            size="pill"
            aria-pressed={pressed}
            disabled={count === 0 && !pressed}
            data-testid={`factory-attention-count-${reason}`}
            onClick={() => props.onReasonChange(pressed ? null : reason)}
          >
            {attentionCountLabel(reason, count, props.staleDays)}
          </Button>
        );
      })}
    </div>
  );
}

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

function pageFailed(page: AttentionPage | undefined): boolean {
  return page !== undefined && page.error !== null;
}

/**
 * What the queue can show: a failure, a wait, nothing, or its rows. A list
 * already on screen stays there when a later refresh fails.
 */
function AttentionState(
  props: AttentionQueueProps & {
    readonly pages: readonly AttentionPage[];
    readonly reason: WorkItemAttentionReason | null;
    readonly onShowMore: (cursor: string) => void;
  },
): ReactNode {
  const { pages } = props;
  const firstPage = pages.at(0);
  const firstData = firstPage?.data;
  const retry = (): void => {
    for (const page of pages) void page.refetch();
  };
  if (firstData === undefined) {
    if (pageFailed(firstPage)) return <AttentionError onRetry={retry} />;
    return <Skeleton className="h-16 w-full" />;
  }
  const total =
    props.reason === null
      ? firstData.counts.total
      : attentionCount(firstData.counts, props.reason);
  if (total === 0) {
    return <p className={MUTED_TEXT}>Nothing needs attention.</p>;
  }
  const rows = mergeAttentionPages(pages.map((page) => page.data));
  return (
    <>
      <AttentionList
        {...props}
        rows={rows}
        staleDays={staleAfterDays(firstData.staleAfterMs)}
      />
      <AttentionFooter
        lastPage={pages.at(-1)}
        shown={rows.length}
        total={total}
        onShowMore={props.onShowMore}
        onRetry={retry}
      />
    </>
  );
}

function AttentionError(props: { readonly onRetry: () => void }): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui-sm">
      <p className="text-destructive">Couldn't load what needs attention.</p>
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        Retry
      </Button>
    </div>
  );
}

function AttentionList(
  props: AttentionQueueProps & {
    readonly rows: readonly AttentionRow[];
    readonly reason: WorkItemAttentionReason | null;
    readonly staleDays: number;
  },
): ReactNode {
  return (
    <ul className="flex flex-col" data-testid="factory-attention-list">
      {props.rows.map((row) => (
        <AttentionItem
          key={row.item.itemId}
          row={row}
          epicId={props.epicId}
          client={props.client}
          readSupported={props.readSupported}
          reason={props.reason}
          staleDays={props.staleDays}
        />
      ))}
    </ul>
  );
}

function AttentionItem(props: {
  readonly row: AttentionRow;
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly readSupported: boolean;
  readonly reason: WorkItemAttentionReason | null;
  readonly staleDays: number;
}): ReactNode {
  const { row } = props;
  const regionId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <li
      className="flex min-w-0 flex-col gap-1 border-t border-border/60 py-1.5 first:border-t-0"
      data-testid="factory-attention-row"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm">
        <WorkItemTitle
          item={row.item}
          canExpand={props.readSupported}
          expanded={expanded}
          onExpandedChange={setExpanded}
          controlsId={regionId}
        />
        {row.reasons.map((reason) => {
          const badge = attentionReasonBadge(reason, props.staleDays);
          return (
            <Badge key={reason} variant={badge.variant}>
              {badge.label}
            </Badge>
          );
        })}
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-ui-xs text-muted-foreground">
        <span>{workItemSubtitle(row.item)}</span>
        <span>
          <WorkProducerName
            client={props.client}
            epicId={props.epicId}
            item={row.item}
          />
        </span>
        <span>{attentionWaitingLabel(row, props.reason)}</span>
        {row.item.result === null ? null : (
          <WorkRefLink workRef={row.item.result} className={undefined} />
        )}
      </div>
      {expanded ? (
        <WorkItemHistory
          client={props.client}
          epicId={props.epicId}
          itemId={row.item.itemId}
          regionId={regionId}
          title={row.item.title}
        />
      ) : null}
    </li>
  );
}

/**
 * How much of the queue is on screen, and the next page while there is one:
 * a first page never passes for the whole queue.
 */
function AttentionFooter(props: {
  readonly lastPage: AttentionPage | undefined;
  readonly shown: number;
  readonly total: number;
  readonly onShowMore: (cursor: string) => void;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
      <span data-testid="factory-attention-shown">
        {attentionShownLabel(props.shown, props.total)}
      </span>
      <NextPage
        lastPage={props.lastPage}
        onShowMore={props.onShowMore}
        onRetry={props.onRetry}
      />
    </div>
  );
}

/** The newest page's state: still loading, failed, or offering the next. */
function NextPage(props: {
  readonly lastPage: AttentionPage | undefined;
  readonly onShowMore: (cursor: string) => void;
  readonly onRetry: () => void;
}): ReactNode {
  const { lastPage } = props;
  if (lastPage === undefined) return null;
  if (lastPage.data === undefined && lastPage.error !== null) {
    return (
      <>
        <span className="text-destructive">Couldn't load more.</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={props.onRetry}
        >
          Retry
        </Button>
      </>
    );
  }
  if (lastPage.data === undefined) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="factory-attention-loading-more"
        variant={undefined}
      />
    );
  }
  const { nextCursor } = lastPage.data;
  if (nextCursor === null) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-testid="factory-attention-more"
      onClick={() => props.onShowMore(nextCursor)}
    >
      Show more
    </Button>
  );
}
