import type { ReactNode } from "react";
import type {
  HostWorkItemsReadResponseV11,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DashboardAgentLabel,
  TaskAgentName,
} from "@/components/factory-dashboard/dashboard-agent-name";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { WorkItemActions } from "@/components/factory-dashboard/factory-work-item-actions";
import { useAgentStatuses } from "@/hooks/factory-dashboard/use-agent-statuses";
import { useWorkItemReadQuery } from "@/hooks/factory-dashboard/use-work-item-read-query";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import {
  historyShownNote,
  workItemNow,
  workItemTimeline,
  type TimelineActor,
  type TimelineStep,
} from "@/lib/factory-dashboard/factory-work-history";
import { producerFallback } from "@/lib/factory-dashboard/factory-work-items";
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
      variant="underlined"
      size="inline"
      className="max-w-full justify-start text-left wrap-anywhere whitespace-normal"
      aria-expanded={props.expanded}
      aria-controls={props.controlsId}
      data-testid="factory-work-item-toggle"
      onClick={() => props.onExpandedChange(!props.expanded)}
    >
      {props.item.title}
    </Button>
  );
}

/** What happened to one item and where it stands, read when opened. */
export function WorkItemHistory(props: {
  readonly itemId: string;
  readonly regionId: string;
  readonly title: string;
}): ReactNode {
  return (
    <div
      id={props.regionId}
      role="region"
      aria-label={`History of ${props.title}`}
      className="flex min-w-0 flex-1 flex-col gap-4 pt-2 pb-3"
      data-testid="factory-work-item-history"
    >
      <WorkItemHistoryState itemId={props.itemId} />
    </div>
  );
}

function WorkItemHistoryState(props: { readonly itemId: string }): ReactNode {
  const { client, epicId, hostId } = useDashboardTabScope();
  const query = useWorkItemReadQuery({
    client,
    epicId,
    itemId: props.itemId,
    enabled: true,
  });
  if (query.error !== null) {
    return (
      <div className="flex flex-wrap items-center gap-2" role="alert">
        <p className="text-ui-sm">This item's history did not load.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => retryDashboardRead(hostId, query.refetch)}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (query.data === undefined) return <Skeleton className="h-24 w-full" />;
  return <WorkItemHistoryBody data={query.data} />;
}

function WorkItemHistoryBody(props: {
  readonly data: HostWorkItemsReadResponseV11;
}): ReactNode {
  const { data } = props;
  const { item, history, historyTotal } = data;
  const note = historyShownNote(history.length, historyTotal);
  const now = workItemNow(item);
  return (
    <>
      {item.purpose === null ? null : (
        <p className="text-ui-sm wrap-anywhere text-muted-foreground">
          {item.purpose}
        </p>
      )}
      <div className="flex min-w-0 flex-col gap-2">
        {note === null ? null : (
          <p className="text-ui-xs text-muted-foreground">{note}</p>
        )}
        <ol aria-label="History, oldest first" className="flex flex-col">
          {workItemTimeline(data).map((step) => (
            <HistoryStep key={step.key} step={step} />
          ))}
          {now === null ? null : <NowStep item={item} now={now} />}
        </ol>
      </div>
      <WorkItemActions data={data} />
    </>
  );
}

/** A time, a dot on the line down the history, and what happened. */
function TimelineRow(props: {
  readonly time: ReactNode;
  readonly dot: "change" | "defect" | "now";
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { dot } = props;
  return (
    <li
      className="group/step grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-3 text-ui-sm @min-[36rem]:grid-cols-[7rem_0.5rem_minmax(0,1fr)]"
      data-testid={props.testId}
    >
      <span className="col-start-2 row-start-1 pt-px text-ui-xs whitespace-nowrap text-muted-foreground @min-[36rem]:col-start-1">
        {props.time}
      </span>
      <span
        aria-hidden
        className="col-start-1 row-span-2 row-start-1 flex flex-col items-center gap-1 pt-1.5 @min-[36rem]:col-start-2 @min-[36rem]:row-span-1"
      >
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            dot === "change" && "bg-muted-foreground",
            dot === "defect" && "bg-warning-foreground",
            dot === "now" && "border-2 border-muted-foreground",
          )}
        />
        <span className="w-px flex-1 bg-border group-last/step:hidden" />
      </span>
      <div className="col-start-2 row-start-2 flex min-w-0 flex-col gap-2 pb-3.5 group-last/step:pb-0 @min-[36rem]:col-start-3 @min-[36rem]:row-start-1">
        {props.children}
      </div>
    </li>
  );
}

function HistoryStep(props: { readonly step: TimelineStep }): ReactNode {
  const { step } = props;
  return (
    <TimelineRow
      dot={step.defect ? "defect" : "change"}
      testId="factory-work-item-step"
      time={<time dateTime={new Date(step.at).toISOString()}>{step.when}</time>}
    >
      <p className={cn("wrap-anywhere", step.defect && "font-medium")}>
        {step.lead}
        {step.actor === null ? null : (
          <>
            {" by "}
            <StepActor actor={step.actor} />
          </>
        )}
        {step.tail}
      </p>
      {step.reason === null ? null : (
        <p
          className="rounded-md bg-foreground/8 px-3 py-2.5 wrap-anywhere whitespace-pre-wrap"
          data-testid="factory-work-item-reason"
        >
          {step.reason}
        </p>
      )}
    </TimelineRow>
  );
}

function StepActor(props: { readonly actor: TimelineActor }): ReactNode {
  const { epicId, agentId, fallback } = props.actor;
  if (epicId === null || agentId === null) return fallback;
  return (
    <TaskAgentName
      epicId={epicId}
      agentId={agentId}
      fallback={fallback}
      size="inline"
    />
  );
}

/** Where the item stands, and whether its agent is at work on it. */
function NowStep(props: {
  readonly item: WorkItemSummary;
  readonly now: string;
}): ReactNode {
  const { item, now } = props;
  const { epicId, agentId } = item.producer;
  const taskId = useDashboardTabScope().epicId;
  return (
    <TimelineRow dot="now" testId="factory-work-item-now" time="Now">
      <p>
        {now}
        {agentId === null ? null : (
          <AgentAtWork
            epicId={epicId}
            agentId={agentId}
            fallback={producerFallback(item, taskId)}
            onIt={item.status === "revising"}
          />
        )}
      </p>
    </TimelineRow>
  );
}

/**
 * Said only of an agent at work: one that is not seen working may be on a
 * computer this app cannot reach.
 */
function AgentAtWork(props: {
  readonly epicId: string;
  readonly agentId: string;
  readonly fallback: string;
  readonly onIt: boolean;
}): ReactNode {
  const { epicId, agentId } = props;
  const statuses = useAgentStatuses(epicId, [agentId]);
  if (statuses.get(agentId)?.working !== true) return null;
  return (
    <span data-testid="factory-work-item-at-work">
      {" "}
      <DashboardAgentLabel
        epicId={epicId}
        agentId={agentId}
        fallback={props.fallback}
      />
      {props.onIt ? " is working on it." : " is working."}
    </span>
  );
}
