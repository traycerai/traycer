import { memo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { chatNoun } from "@/lib/display-title";
import {
  describeCostHeadline,
  formatUsd,
  servedByScopeNote,
  usageCostTooltip,
} from "@/lib/usage-analytics/cost-format";
import { sumTokenTotals } from "@/lib/usage-analytics/usage-chart-data";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, EmptyState, SkeletonRows } from "../../parts";
import { useBar } from "../../shell/bar";
import type { TaskRef } from "../../shell/navigator";
import { Failed, Link, StatBody } from "./Card";
import { useChatUsage, type Answer } from "./reads";
import { TaskScopeProvider, useScopeRows } from "./scope";

type Usage = Answer<"host.usage.summary">;
type Turn = NonNullable<Usage["summary"]["turnRows"]>[number];

interface ChatUsageProps {
  readonly chatId: string;
  readonly name: string;
  /** Workers counted in the figure that opened this, which it leaves out. */
  readonly workersLeftOut: number;
}

/** What one chat used over its whole life, and in each turn. */
export function ChatUsageScreen({
  computer,
  task,
  ...chat
}: ChatUsageProps & {
  computer: ComputerClient;
  task: TaskRef;
}) {
  return (
    <TaskScopeProvider computer={computer} task={task}>
      <ChatUsage {...chat} />
    </TaskScopeProvider>
  );
}

const NO_TURNS: readonly Turn[] = [];

function ChatUsage({ chatId, name, workersLeftOut }: ChatUsageProps) {
  useBar({ title: `Usage — ${name}` });
  const rows = useScopeRows();
  const kind = rows.find((row) => row.id === chatId)?.chatKind ?? "chat";
  const noun = chatNoun(kind);
  const { data, error, loading, refresh } = useChatUsage(chatId);
  const [open, setOpen] = useState(false);
  const turns = data?.summary.turnRows ?? NO_TURNS;
  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
      data={open ? turns : NO_TURNS}
      keyExtractor={(turn) => turn.factId}
      renderItem={({ item }) => <TurnRow turn={item} />}
      ListHeaderComponent={
        <View style={styles.head}>
          <AppText kind="subhead" tone="muted">
            {describe(noun, workersLeftOut)}
          </AppText>
          {data !== null ? (
            <Figures data={data} noun={noun} />
          ) : error !== null && !loading ? (
            <Failed onRetry={() => void refresh()} />
          ) : (
            <SkeletonRows count={2} />
          )}
          {turns.length > 0 && (
            <Link
              label={`${open ? "Hide" : "Show"} ${String(turns.length)} ${turns.length === 1 ? "turn" : "turns"}`}
              onPress={() => setOpen(!open)}
            />
          )}
        </View>
      }
      ListFooterComponent={
        open && data?.summary.turnRowsTruncated === true ? (
          <AppText kind="caption" tone="muted" style={styles.foot}>
            Showing the newest {turns.length} turns — older turns are not shown.
          </AppText>
        ) : undefined
      }
    />
  );
}

function describe(noun: string, workersLeftOut: number): string {
  const own = `Cost and token usage for this ${noun}'s full history.`;
  if (workersLeftOut === 0) return own;
  const workers = workersLeftOut === 1 ? "worker's" : "workers'";
  return `${own} Its ${workers} usage is not included.`;
}

function Figures({ data, noun }: { data: Usage; noun: string }) {
  const { summary, coverage, servedBy } = data;
  const { totals } = summary;
  const scope = servedByScopeNote(servedBy, null);
  if (totals.factCount === 0)
    return (
      <EmptyState
        symbol="chart.bar"
        title="No usage recorded"
        detail={[
          `Turns in this ${noun} haven't reported any usage yet.`,
          ...(scope === null ? [] : [scope]),
        ].join("\n")}
      />
    );
  const { amount, footnote } = describeCostHeadline(totals, coverage);
  return (
    <StatBody
      value={amount}
      more={usageCostTooltip(totals, coverage)}
      details={[footnote, scope].filter((line) => line !== null)}
      onOpen={null}
    />
  );
}

const TURN_TIME = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const OUTCOMES: Readonly<Record<Turn["outcome"], string>> = {
  completed: "Completed",
  stopped: "Stopped",
  interrupted: "Interrupted",
  abnormal_exit: "Abnormal exit",
};

const TurnRow = memo(function TurnRow({ turn }: { turn: Turn }) {
  const { colors } = useAppearance();
  return (
    <View
      accessible
      style={[
        styles.turn,
        { backgroundColor: colors.row, borderColor: colors.border },
      ]}
    >
      <View style={styles.line}>
        <AppText kind="subhead" numberOfLines={1} style={styles.grow}>
          {turn.model}
        </AppText>
        <AppText kind="subhead" weight="600" style={styles.number}>
          {turn.costUsd === null ? "—" : formatUsd(turn.costUsd)}
        </AppText>
      </View>
      <View style={styles.line}>
        <AppText kind="caption" tone="muted" style={styles.grow}>
          {TURN_TIME.format(new Date(turn.occurredAt))}
        </AppText>
        <AppText kind="caption" tone="muted" style={styles.number}>
          {sumTokenTotals(turn.tokens).toLocaleString("en-US")} tokens
        </AppText>
        <AppText
          kind="caption"
          tone={turn.outcome === "abnormal_exit" ? "error" : "muted"}
        >
          {OUTCOMES[turn.outcome]}
        </AppText>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 40 },
  head: { gap: 14, paddingBottom: 14, alignItems: "stretch" },
  foot: { paddingTop: 12 },
  turn: {
    gap: 3,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  grow: { flex: 1 },
  number: { fontVariant: ["tabular-nums"] },
});
