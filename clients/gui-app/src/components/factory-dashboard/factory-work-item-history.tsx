import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostWorkItemsReadResponse,
  WorkItemHistoryEntry,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkRefLink } from "@/components/factory-dashboard/factory-work-ref-link";
import { useWorkItemReadQuery } from "@/hooks/factory-dashboard/use-work-item-read-query";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  formatChangeTime,
  historyActorLabel,
  historyShownNote,
  historyTransitionLabel,
} from "@/lib/factory-dashboard/factory-work-attention";
import { cn } from "@/lib/utils";

/**
 * A work item's title. Where the host can read item history it is the
 * disclosure that opens it in `controlsId`; elsewhere it is plain text.
 */
export function WorkItemTitle(props: {
  readonly item: WorkItemSummary;
  readonly canExpand: boolean;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly controlsId: string;
}): ReactNode {
  if (!props.canExpand) {
    return <span className="text-foreground">{props.item.title}</span>;
  }
  return (
    <Button
      type="button"
      variant="plain-link"
      size="inline"
      className="max-w-full justify-start text-left whitespace-normal"
      aria-expanded={props.expanded}
      aria-controls={props.controlsId}
      data-testid="factory-work-item-toggle"
      onClick={() => props.onExpandedChange(!props.expanded)}
    >
      <ChevronRight
        data-icon="inline-start"
        aria-hidden
        className={cn("transition-transform", props.expanded && "rotate-90")}
      />
      {props.item.title}
    </Button>
  );
}

/**
 * One item's result and history, read when opened. The newest change leads;
 * a history longer than the host keeps says how much is shown.
 */
export function WorkItemHistory(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly itemId: string;
  readonly regionId: string;
  readonly title: string;
}): ReactNode {
  const query = useWorkItemReadQuery({
    client: props.client,
    epicId: props.epicId,
    itemId: props.itemId,
    enabled: true,
  });
  return (
    <div
      id={props.regionId}
      role="region"
      aria-label={`History of ${props.title}`}
      className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/40 p-2"
      data-testid="factory-work-item-history"
    >
      <WorkItemHistoryState epicId={props.epicId} query={query} />
    </div>
  );
}

function WorkItemHistoryState(props: {
  readonly epicId: string;
  readonly query: SingleHostQueryResult<HostWorkItemsReadResponse>;
}): ReactNode {
  const { query } = props;
  if (query.error !== null) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-ui-sm">
        <p className="text-destructive">Couldn't load this item.</p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void query.refetch()}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (query.data === undefined) return <Skeleton className="h-16 w-full" />;
  return <WorkItemHistoryBody epicId={props.epicId} data={query.data} />;
}

function WorkItemHistoryBody(props: {
  readonly epicId: string;
  readonly data: HostWorkItemsReadResponse;
}): ReactNode {
  const { item, history, historyTotal } = props.data;
  const newestFirst = [...history].reverse();
  const note = historyShownNote(history.length, historyTotal);
  return (
    <>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-ui-sm">
        <span className="text-muted-foreground">Result</span>
        {item.result === null ? (
          <span className="text-muted-foreground">None recorded</span>
        ) : (
          <WorkRefLink workRef={item.result} className={undefined} />
        )}
      </p>
      {item.purpose === null ? null : (
        <p className="text-ui-sm text-foreground">{item.purpose}</p>
      )}
      <ol aria-label="Changes, newest first" className="flex flex-col gap-1">
        {newestFirst.map((entry) => (
          <HistoryEntry
            key={entry.version}
            entry={entry}
            epicId={props.epicId}
          />
        ))}
      </ol>
      {note === null ? null : (
        <p className="text-ui-xs text-muted-foreground">{note}</p>
      )}
    </>
  );
}

function HistoryEntry(props: {
  readonly entry: WorkItemHistoryEntry;
  readonly epicId: string;
}): ReactNode {
  const { entry } = props;
  return (
    <li
      className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-ui-xs"
      data-testid="factory-work-item-history-entry"
    >
      <time
        dateTime={new Date(entry.occurredAt).toISOString()}
        className="tabular-nums text-muted-foreground"
      >
        {formatChangeTime(entry.occurredAt)}
      </time>
      <span className="text-foreground">{historyTransitionLabel(entry)}</span>
      <span className="text-muted-foreground">
        by {historyActorLabel(entry, props.epicId)}
      </span>
      {entry.ref === null ? null : (
        <WorkRefLink workRef={entry.ref} className={undefined} />
      )}
    </li>
  );
}
