import type { FactoryAgentsWidgetColumn } from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  agentCell,
  agentCountsLine,
  agentListFromUsage,
  agentUsageUnread,
  sortAgentRows,
  USAGE_AGENT_COLUMNS,
  workingTime,
  type AgentCell,
  type AgentFigures,
  type AgentList,
  type AgentRow,
} from "@/lib/factory-dashboard/dashboard-agents";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";
import { useAppearance } from "../../../appearance";
import { AppText, SkeletonRows } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import {
  useAgentStatuses,
  useThreadBotNames,
  type AgentStatus,
} from "../agent-statuses";
import { Card, Failed, Link, Muted } from "../Card";
import { ChatUsageScreen } from "../ChatUsage";
import { useAgentFigures, useAgentName, useUsage } from "../reads";
import {
  supports,
  useHoldsChat,
  useMinute,
  useOpenChat,
  useTabScope,
  useTaskScope,
} from "../scope";

type Columns = readonly FactoryAgentsWidgetColumn[];
const NO_AGENTS: readonly AgentRow[] = [];

/**
 * The agents with their figures. A computer without `host.work.agents` still
 * says what each one used, so the list draws that much.
 */
function useAgentList(asked: Columns) {
  const { remote } = useTaskScope();
  const { range } = useTabScope();
  const supported = supports(remote, "host.work.agents");
  const agents = useAgentFigures(range, supported);
  const usage = useUsage(range, { withPrior: false, enabled: !supported });
  const read = supported ? agents : usage;
  const list = useMemo((): AgentList | null => {
    if (supported) return agents.data;
    return usage.data === null ? null : agentListFromUsage(usage.data);
  }, [supported, agents.data, usage.data]);
  return {
    list,
    columns: supported ? asked : USAGE_AGENT_COLUMNS,
    failed: read.error !== null && !read.loading,
    retry: () => void read.refresh(),
  };
}

/** The task's bots and threads, each with what its workers did counted in. */
export function AgentsWidget({
  widget,
}: {
  widget: DashboardWidgetOf<"agents">;
}) {
  const { labelFilter } = useTabScope();
  const { list, columns, failed, retry } = useAgentList(widget.query.columns);
  const [expanded, setExpanded] = useState(false);
  const agents = list?.rows ?? NO_AGENTS;
  const agentIds = useMemo(() => agents.map((row) => row.agentId), [agents]);
  const statuses = useAgentStatuses(agentIds);
  const botNames = useThreadBotNames(agents);
  const { sortBy, limit } = widget.query;
  const rows = useMemo(() => {
    const needing = [...statuses].flatMap(([agentId, status]) =>
      status.needsYou === null ? [] : [agentId],
    );
    return sortAgentRows(agents, sortBy, new Set(needing));
  }, [agents, sortBy, statuses]);
  const byLabel = labelFilter.length > 0;
  const shown = expanded ? rows : rows.slice(0, limit);
  return (
    <Card
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      heading={null}
      controls={
        !byLabel && shown.length < rows.length ? (
          <Link
            label={`Show all ${formatCount(rows.length)}`}
            onPress={() => setExpanded(true)}
          />
        ) : null
      }
      draws="other"
      notes={[]}
    >
      {byLabel ? (
        <Muted>Not available by label</Muted>
      ) : list === null ? (
        failed ? (
          <Failed onRetry={retry} />
        ) : (
          <SkeletonRows count={3} />
        )
      ) : shown.length === 0 ? (
        <Muted>No agents worked in this period.</Muted>
      ) : (
        <View>
          {columns.includes("delivered") && agents.length > 1 && (
            <Totals figures={list.totals} columns={columns} />
          )}
          {shown.map((row) => (
            <AgentLine
              key={row.agentId}
              row={row}
              columns={columns}
              botName={botNames.get(row.agentId) ?? null}
              status={statuses.get(row.agentId) ?? null}
            />
          ))}
        </View>
      )}
    </Card>
  );
}

function Totals({
  figures,
  columns,
}: {
  figures: AgentFigures;
  columns: Columns;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.row, { borderColor: colors.border }]}>
      <View style={styles.words}>
        <AppText kind="subhead" weight="600">
          All agents
        </AppText>
        <AppText kind="caption" tone="muted">
          {agentCountsLine(figures, columns)}
        </AppText>
      </View>
      <Cost figures={figures} columns={columns} strong />
    </View>
  );
}

function AgentLine({
  row,
  columns,
  botName,
  status,
}: {
  row: AgentRow;
  columns: Columns;
  /** The bot a thread is of, where the list spans more than one. */
  botName: string | null;
  status: AgentStatus | null;
}) {
  const { colors } = useAppearance();
  const { computer, task } = useTaskScope();
  const navigator = useNavigator();
  const openChat = useOpenChat();
  const held = useHoldsChat(row.agentId);
  // Without a name this person may read, the agent is a bot or thread by kind.
  const fallback = row.kind === "thread" ? "Thread" : "Agent";
  const name = useAgentName(task.id, row.agentId) ?? fallback;
  const counts = agentCountsLine(row, columns);
  const usage = agentUsageUnread(row)
    ? null
    : () =>
        navigator.push({
          title: "Usage",
          render: () => (
            <ChatUsageScreen
              computer={computer}
              task={task}
              chatId={row.agentId}
              name={name}
              workersLeftOut={row.workerCount}
            />
          ),
        });
  const showsCost = columns.includes("cost");
  return (
    <View style={[styles.row, { borderColor: colors.border }]}>
      <View style={styles.words}>
        <Pressable
          accessibilityRole={held ? "button" : "text"}
          accessibilityHint={held ? "Opens the chat" : undefined}
          disabled={!held}
          hitSlop={{ top: 8, bottom: 4 }}
          onPress={() => openChat(row.agentId, null)}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <AppText kind="subhead" numberOfLines={2}>
            {botName !== null && (
              <AppText kind="subhead" tone="muted">
                {botName} ›{" "}
              </AppText>
            )}
            {name}
          </AppText>
        </Pressable>
        {counts !== "" && (
          <AppText kind="caption" tone="muted">
            {counts}
          </AppText>
        )}
        {row.workerCount > 0 && (
          <AppText kind="caption" tone="muted">
            includes {formatCount(row.workerCount)}{" "}
            {row.workerCount === 1 ? "worker" : "workers"}
          </AppText>
        )}
        {status !== null && <Status status={status} />}
        {!showsCost && usage !== null && (
          <Link label="Usage per turn" onPress={usage} />
        )}
      </View>
      {usage === null || !showsCost ? (
        <Cost figures={row} columns={columns} strong={false} />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Opens usage per turn"
          hitSlop={8}
          onPress={usage}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <Cost figures={row} columns={columns} strong={false} />
        </Pressable>
      )}
    </View>
  );
}

/** Cost, and what each delivery cost under it. */
function Cost({
  figures,
  columns,
  strong,
}: {
  figures: AgentFigures;
  columns: Columns;
  strong: boolean;
}) {
  const cost = columns.includes("cost") ? agentCell(figures, "cost") : null;
  const each = columns.includes("costPerDelivery")
    ? agentCell(figures, "costPerDelivery")
    : null;
  const spoken = (cell: AgentCell) => cell.spoken ?? cell.text;
  return (
    <View style={styles.cost}>
      {cost !== null && (
        <AppText
          kind="subhead"
          weight={strong ? "600" : "400"}
          tone={cost.quiet ? "muted" : "text"}
          accessibilityLabel={spoken(cost)}
          style={styles.number}
        >
          {cost.text}
        </AppText>
      )}
      {each !== null && (
        <AppText
          kind="caption"
          tone="muted"
          accessibilityLabel={each.quiet ? spoken(each) : `${each.text} each`}
          style={styles.number}
        >
          {each.quiet ? each.text : `${each.text} each`}
        </AppText>
      )}
    </View>
  );
}

function Status({ status }: { status: AgentStatus }) {
  const { colors } = useAppearance();
  const openChat = useOpenChat();
  const { needsYou, working, workingSince } = status;
  if (needsYou !== null)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Needs you: ${needsYou.ask}`}
        hitSlop={8}
        onPress={() => openChat(needsYou.chatId, null)}
        style={[styles.pill, { backgroundColor: colors.fill }]}
      >
        <AppText kind="caption" tone="notice" weight="600">
          Needs you
        </AppText>
      </Pressable>
    );
  return working ? <Working since={workingSince} /> : null;
}

function Working({ since }: { since: number | null }) {
  const { colors } = useAppearance();
  const now = useMinute();
  const time = since === null ? null : workingTime(now - since);
  return (
    <View style={styles.working}>
      <View style={[styles.dot, { backgroundColor: colors.text }]} />
      <AppText kind="caption" tone="muted">
        {time === null ? "Working" : `Working ${time}`}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 12,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  words: { flex: 1, gap: 2, alignItems: "flex-start" },
  cost: { alignItems: "flex-end", gap: 2 },
  number: { fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.55 },
  pill: {
    marginTop: 4,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  working: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
