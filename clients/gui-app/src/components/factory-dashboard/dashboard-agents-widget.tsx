import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Bot, ChevronRight } from "lucide-react";
import type { FactoryAgentsWidgetColumn } from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { DashboardAgentName } from "@/components/factory-dashboard/dashboard-agent-name";
import { DashboardAgentCost } from "@/components/factory-dashboard/dashboard-agent-cost";
import { useOpenDashboardChat } from "@/components/factory-dashboard/use-open-dashboard-chat";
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
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { DashboardListLoading } from "@/components/factory-dashboard/dashboard-list-loading";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import {
  useAgentStatuses,
  type AgentStatus,
} from "@/hooks/factory-dashboard/use-agent-statuses";
import { useDashboardUsageQuery } from "@/hooks/factory-dashboard/use-dashboard-usage-query";
import { useThreadBotNames } from "@/hooks/factory-dashboard/use-thread-bot-names";
import {
  useAgentsFollowFigures,
  useWorkAgentsQuery,
} from "@/hooks/factory-dashboard/use-work-agents-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  agentCell,
  agentColumnLabel,
  agentCountsLine,
  agentListFromUsage,
  agentUsageUnread,
  workingTime,
  sortAgentRows,
  USAGE_AGENT_COLUMNS,
  type AgentCell,
  type AgentFigures,
  type AgentList,
  type AgentRow,
} from "@/lib/factory-dashboard/dashboard-agents";
import {
  barLabel,
  chartDays,
  type ChartDays,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { usageWindowDays } from "@/lib/factory-dashboard/dashboard-usage";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { cn } from "@/lib/utils";

interface AgentsRead {
  readonly list: AgentList | null;
  readonly days: readonly string[];
  readonly columns: readonly FactoryAgentsWidgetColumn[];
  readonly failed: boolean;
  readonly retry: () => void;
}

/**
 * The agents with their figures. A computer without `host.work.agents` still
 * says what each one used, so the list draws that much.
 */
function useAgentsRead(
  columns: readonly FactoryAgentsWidgetColumn[],
): AgentsRead {
  const scope = useDashboardTabScope();
  const { client, epicId, hostId, labelFilter, open, range } = scope;
  const supported = useHostSupportsMethod(hostId, "host.work.agents");
  const agents = useWorkAgentsQuery({
    client,
    epicId,
    range,
    enabled: open && supported,
  });
  useAgentsFollowFigures({
    epicId,
    // A label filter hides the table.
    enabled: open && supported && labelFilter.length === 0,
    reread: () => void agents.refetch({ cancelRefetch: false }),
  });
  const usage = useDashboardUsageQuery(scope, {
    withPrior: false,
    enabled: !supported,
  });
  const query = supported ? agents : usage;
  const list = useMemo((): AgentList | null => {
    if (supported) return agents.data ?? null;
    return usage.data === undefined ? null : agentListFromUsage(usage.data);
  }, [supported, agents.data, usage.data]);
  const window = supported ? agents.data?.window : usage.data?.summary.window;
  return {
    list,
    days: window === undefined ? [] : usageWindowDays(window),
    columns: supported ? columns : USAGE_AGENT_COLUMNS,
    failed: query.error !== null,
    retry: () => retryDashboardRead(hostId, query.refetch),
  };
}

/** The task's bots and threads, each with what its workers did counted in. */
export function DashboardAgentsWidget(props: {
  readonly widget: DashboardWidgetOf<"agents">;
}): ReactNode {
  const { widget } = props;
  const { epicId, labelFilter } = useDashboardTabScope();
  const { list, days, columns, failed, retry } = useAgentsRead(
    widget.query.columns,
  );
  const [expanded, setExpanded] = useState(false);
  const agentIds = useMemo(
    () => (list?.rows ?? []).map((row) => row.agentId),
    [list],
  );
  const statuses = useAgentStatuses(epicId, agentIds);
  const rows = useMemo(
    () =>
      sortAgentRows(
        list?.rows ?? [],
        widget.query.sortBy,
        new Set(
          [...statuses].flatMap(([agentId, status]) =>
            status.needsYou === null ? [] : [agentId],
          ),
        ),
      ),
    [list, statuses, widget.query.sortBy],
  );
  const shown = expanded ? rows : rows.slice(0, widget.query.limit);
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      frame="list"
      controls={
        rows.length > widget.query.limit ? (
          <Button
            type="button"
            variant="underlined"
            size="inline-xs"
            data-testid="dashboard-agents-more"
            data-usage-export-exclude=""
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : `Show all ${formatCount(rows.length)}`}
          </Button>
        ) : null
      }
      notes={[]}
    >
      <AgentsState
        filtered={labelFilter.length > 0}
        failed={failed}
        onRetry={retry}
        list={list}
        shown={shown}
        columns={columns}
        days={days}
        statuses={statuses}
      />
    </FactoryWidgetCard>
  );
}

const MINUTE_MS = 60_000;
const MUTED_TEXT = "text-ui-sm text-muted-foreground";
const NO_AGENTS: readonly AgentRow[] = [];

function AgentsState(props: {
  readonly filtered: boolean;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly list: AgentList | null;
  readonly shown: readonly AgentRow[];
  readonly columns: readonly FactoryAgentsWidgetColumn[];
  readonly days: readonly string[];
  readonly statuses: ReadonlyMap<string, AgentStatus>;
}): ReactNode {
  const { list, shown, columns, days } = props;
  const { weekly } = useDashboardTabScope().range;
  const botNames = useThreadBotNames(list?.rows ?? NO_AGENTS);
  if (props.filtered)
    return <p className={MUTED_TEXT}>Not available by label</p>;
  if (list === null) {
    return props.failed ? (
      <FactoryWidgetFailed height={LIST_HEIGHT} onRetry={props.onRetry} />
    ) : (
      <DashboardListLoading lines="one" />
    );
  }
  if (shown.length === 0) {
    return <p className={MUTED_TEXT}>No agents worked in this period.</p>;
  }
  const dayBars = buildDayBars(list.rows, chartDays(days, weekly));
  return (
    <table className={LIST_TABLE} data-testid="dashboard-agents">
      <thead className={LIST_HEAD}>
        <tr>
          <th scope="col" className={LIST_HEAD_CELL}>
            Agent
          </th>
          {columns.map((column) => (
            <th
              key={column}
              scope="col"
              className={cn(LIST_HEAD_CELL, "text-right")}
            >
              {agentColumnLabel(column, weekly)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {columns.includes("delivered") && list.rows.length > 1 ? (
          <AgentFiguresRow
            testId="dashboard-agents-total"
            name="All agents"
            agent={null}
            figures={list.totals}
            columns={columns}
            dayBars={null}
            strong
          />
        ) : null}
        {shown.map((row) => (
          <AgentFiguresRow
            key={row.agentId}
            testId={`dashboard-agent-row-${row.agentId}`}
            name={
              <AgentIdentity
                row={row}
                botName={botNames.get(row.agentId) ?? null}
                status={props.statuses.get(row.agentId) ?? null}
                showsCost={columns.includes("cost")}
              />
            }
            agent={row}
            figures={row}
            columns={columns}
            dayBars={dayBars}
            strong={false}
          />
        ))}
      </tbody>
    </table>
  );
}

function AgentFiguresRow(props: {
  readonly testId: string;
  readonly name: ReactNode;
  /** Whose figures they are; `null` for all of them together. */
  readonly agent: AgentRow | null;
  readonly figures: AgentFigures;
  readonly columns: readonly FactoryAgentsWidgetColumn[];
  readonly dayBars: DayBars | null;
  readonly strong: boolean;
}): ReactNode {
  const { figures, columns, strong } = props;
  return (
    <tr
      className={cn(LIST_ROW, strong && "font-semibold")}
      data-testid={props.testId}
    >
      <th scope="row" className={cn(LIST_CELL, !strong && "font-normal")}>
        <span className="flex min-w-0 gap-2">
          {props.agent === null ? null : <AgentMark agent={props.agent} />}
          <span className="flex min-w-0 flex-col gap-0.5">
            {props.name}
            <span
              className={cn(
                "text-ui-xs text-muted-foreground",
                LIST_ONLY_NARROW,
              )}
            >
              {agentCountsLine(figures, columns)}
            </span>
          </span>
        </span>
      </th>
      {columns.map((column) => (
        <td
          key={column}
          className={cn(
            LIST_CELL,
            LIST_ONLY_WIDE,
            "text-right whitespace-nowrap tabular-nums",
          )}
        >
          <AgentFigure
            agent={props.agent}
            figures={figures}
            column={column}
            dayBars={props.dayBars}
          />
        </td>
      ))}
      <td
        className={cn(
          LIST_CELL,
          LIST_ONLY_NARROW,
          "text-right whitespace-nowrap tabular-nums",
        )}
      >
        <NarrowFigures
          agent={props.agent}
          figures={figures}
          columns={columns}
        />
      </td>
    </tr>
  );
}

function AgentFigure(props: {
  readonly agent: AgentRow | null;
  readonly figures: AgentFigures;
  readonly column: FactoryAgentsWidgetColumn;
  readonly dayBars: DayBars | null;
}): ReactNode {
  const { figures, column, dayBars } = props;
  if (column === "costByDay") {
    return dayBars === null ? null : (
      <CostByDay costs={dayCosts(figures, dayBars.days)} dayBars={dayBars} />
    );
  }
  const cell = agentCell(figures, column);
  return column === "cost" ? (
    <CostFigure agent={props.agent} cell={cell} />
  ) : (
    <FigureText cell={cell} />
  );
}

function FigureText(props: { readonly cell: AgentCell }): ReactNode {
  const { quiet, spoken, text } = props.cell;
  return (
    <span className={cn(quiet && "text-muted-foreground")}>
      <span aria-hidden={spoken !== null}>{text}</span>
      {spoken === null ? null : <span className="sr-only">{spoken}</span>}
    </span>
  );
}

/** An agent's cost opens the usage behind it, where the viewer may read it. */
function CostFigure(props: {
  readonly agent: AgentRow | null;
  readonly cell: AgentCell;
}): ReactNode {
  const { agent } = props;
  const cost = <FigureText cell={props.cell} />;
  return agent === null || agentUsageUnread(agent) ? (
    cost
  ) : (
    <OwnUsage agent={agent} cost={cost} />
  );
}

function OwnUsage(props: {
  readonly agent: AgentRow;
  /** `null` where the row shows no cost to press. */
  readonly cost: ReactNode;
}): ReactNode {
  const { agent, cost } = props;
  return (
    <DashboardAgentCost
      agentId={agent.agentId}
      fallback={agentFallbackName(agent)}
      workerCount={agent.workerCount}
      cost={cost}
    />
  );
}

/** What an agent is called while no name of it may be read. */
function agentFallbackName(agent: AgentRow): string {
  return agent.kind === "thread" ? "Thread" : "Agent";
}

/** Cost, and what each delivery cost, where the columns do not fit. */
function NarrowFigures(props: {
  readonly agent: AgentRow | null;
  readonly figures: AgentFigures;
  readonly columns: readonly FactoryAgentsWidgetColumn[];
}): ReactNode {
  const { figures, columns } = props;
  const each = columns.includes("costPerDelivery")
    ? agentCell(figures, "costPerDelivery")
    : null;
  return (
    <span className="flex flex-col gap-0.5">
      {columns.includes("cost") ? (
        <CostFigure agent={props.agent} cell={agentCell(figures, "cost")} />
      ) : null}
      {each === null ? null : (
        <span className="text-ui-xs text-muted-foreground">
          <FigureText cell={each} />
          {each.quiet ? null : " each"}
        </span>
      )}
    </span>
  );
}

/** The small bars' days, and the cost a full-height one stands for. */
interface DayBars {
  readonly days: ChartDays;
  readonly peakUsd: number;
}

function dayCosts(
  figures: AgentFigures,
  days: ChartDays,
): ReadonlyMap<string, number> {
  const costs = new Map<string, number>();
  for (const { day, costUsd } of figures.costByDay ?? []) {
    const bar = days.keyOf.get(day);
    if (bar !== undefined) costs.set(bar, (costs.get(bar) ?? 0) + costUsd);
  }
  return costs;
}

/** One scale for every row, so a tall bar costs more than a short one. */
function buildDayBars(rows: readonly AgentRow[], days: ChartDays): DayBars {
  return {
    days,
    peakUsd: Math.max(
      0,
      ...rows.flatMap((row) => [...dayCosts(row, days).values()]),
    ),
  };
}

function CostByDay(props: {
  readonly costs: ReadonlyMap<string, number>;
  readonly dayBars: DayBars;
}): ReactNode {
  const { costs } = props;
  const { days, peakUsd } = props.dayBars;
  const { weekly } = useDashboardTabScope().range;
  const most = [...costs].sort((a, b) => b[1] - a[1]).at(0);
  if (most === undefined || most[1] === 0) return null;
  return (
    <span
      role="img"
      aria-label={`${barLabel(most[0], weekly)} cost the most, ${formatUsd(most[1])}*`}
      className={cn(
        "ml-auto flex h-6 w-24 items-end justify-end",
        days.keys.length > 14 ? "gap-px" : "gap-0.5",
      )}
    >
      {days.keys.map((day) => (
        <span
          key={day}
          className="h-(--bar) max-w-2.5 flex-1 rounded-t-xs bg-muted-foreground"
          style={
            {
              "--bar": `${String(((costs.get(day) ?? 0) / peakUsd) * 100)}%`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}

/**
 * The mark an agent wears in the task's other lists. A bot whose chat the task
 * does not hold gets no mascot: its look is unknown, and the one its id gives
 * could be a different figure from its own.
 */
function AgentMark(props: { readonly agent: AgentRow }): ReactNode {
  const { epicId } = useDashboardTabScope();
  const { agentId, kind } = props.agent;
  return (
    <span className="flex h-lh shrink-0 items-center">
      <OpenTaskChatMark
        epicId={epicId}
        chat={{ chatId: agentId, ownerUserId: null, hostId: null }}
        className="size-4"
        fallback={
          kind === "thread" ? (
            <ThreadMark className="size-4" />
          ) : (
            <Bot className="size-4 text-muted-foreground" aria-hidden />
          )
        }
      />
    </span>
  );
}

/** An agent's name with what it is doing now, and the workers counted in it. */
function AgentIdentity(props: {
  readonly row: AgentRow;
  /** The bot a thread is of, where the list spans more than one. */
  readonly botName: string | null;
  readonly status: AgentStatus | null;
  readonly showsCost: boolean;
}): ReactNode {
  const { row } = props;
  const namesUsage = !props.showsCost && !agentUsageUnread(row);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex max-w-full min-w-0 items-baseline gap-1">
          {props.botName === null ? null : (
            <span className="flex min-w-0 gap-1 text-muted-foreground">
              <span className="truncate">{props.botName}</span> <span>›</span>
            </span>
          )}
          <DashboardAgentName
            agentId={row.agentId}
            fallback={agentFallbackName(row)}
            size="inline"
          />
        </span>
        <AgentStatusMark chatId={row.agentId} status={props.status} />
      </span>
      {row.workerCount === 0 && !namesUsage ? null : (
        <span className="flex flex-wrap items-baseline gap-x-2 text-ui-xs text-muted-foreground">
          {row.workerCount === 0 ? null : (
            <span>
              includes {formatCount(row.workerCount)}{" "}
              {row.workerCount === 1 ? "worker" : "workers"}
            </span>
          )}
          {namesUsage ? <OwnUsage agent={row} cost={null} /> : null}
        </span>
      )}
    </span>
  );
}

/** Live, so it is left out of a copied image, which is not. */
function AgentStatusMark(props: {
  readonly chatId: string;
  readonly status: AgentStatus | null;
}): ReactNode {
  const openChat = useOpenDashboardChat();
  const { status } = props;
  const { epicId } = useDashboardTabScope();
  const move = useChatRowMove(epicId, props.chatId);
  if (move) return <WorkingMark since={null} label={move.activity.word} />;
  if (status === null) return null;
  const { needsYou } = status;
  if (needsYou !== null) {
    return (
      <Button
        type="button"
        variant="warning"
        size="pill"
        className="-my-0.5"
        data-testid="dashboard-needs-you"
        data-usage-export-exclude=""
        onClick={() => openChat(needsYou.chatId)}
      >
        Needs you
        <span className="sr-only">: {needsYou.ask}</span>
        <ChevronRight data-icon="inline-end" aria-hidden />
      </Button>
    );
  }
  return status.working ? (
    <WorkingMark since={status.workingSince} label="Working" />
  ) : null;
}

function WorkingMark(props: {
  readonly label: string;
  readonly since: number | null;
}): ReactNode {
  const { since } = props;
  const nowMs = useNowMs(MINUTE_MS, since !== null);
  const time = since === null ? null : workingTime(nowMs - since);
  return (
    <span
      className="flex items-center gap-1.5 text-ui-xs text-muted-foreground"
      data-usage-export-exclude=""
    >
      <span aria-hidden className="size-1.5 rounded-full bg-foreground" />
      {time === null ? props.label : `${props.label} ${time}`}
    </span>
  );
}
