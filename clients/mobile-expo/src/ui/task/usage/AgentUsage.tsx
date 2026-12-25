import { useMemo, useState } from "react";
import { displayTitle } from "@/lib/display-title";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { sumTokenTotals } from "@/lib/usage-analytics/usage-chart-data";
import type { ComputerClient } from "../../../client";
import type { UsageSummary } from "../../settings/account/usage";
import { useNavigator } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";
import { Face } from "../Face";
import { useTaskLive, type TaskLive } from "../live";

type Bucket = UsageSummary["summary"]["chatBuckets"][number];
type Chat = TaskLive["rows"][number];

/** Rows shown before "Show more". */
const FIRST = 10;

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** What each bot, thread and worker of the task used, dearest first. */
export function AgentUsage({
  computer,
  taskId,
  rows,
}: {
  computer: ComputerClient;
  taskId: string;
  rows: readonly Bucket[];
}) {
  const go = useNavigator();
  const { live } = useTaskLive(computer, taskId);
  const [all, setAll] = useState(false);
  const chats = useMemo(
    () => new Map(live.rows.map((chat) => [chat.id, chat])),
    [live.rows],
  );
  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.knownCostUsd - a.knownCostUsd),
    [rows],
  );
  return (
    <Group title="By agent">
      {sorted.length === 0 && <Row title="No agents with usage" tone="muted" />}
      {(all ? sorted : sorted.slice(0, FIRST)).map((row) => {
        const chat = chats.get(row.chatId);
        return (
          <Row
            key={row.chatId}
            title={nameOf(row, chats)}
            subtitle={detailOf(row)}
            value={formatUsd(row.knownCostUsd)}
            leading={
              row.lineage?.kind === "bot" ? (
                <Face
                  chatId={row.chatId}
                  appearance={chat?.appearance ?? null}
                  size={24}
                />
              ) : undefined
            }
            symbol={
              row.lineage?.kind === "thread" || chat?.threadOf
                ? "bubble.left"
                : "cpu"
            }
            onPress={
              chat === undefined
                ? undefined
                : () => go.openChatId({ id: taskId, title: "" }, chat.id, null)
            }
          />
        );
      })}
      {!all && sorted.length > FIRST && (
        <Row title="Show more" tone="accent" onPress={() => setAll(true)} />
      )}
    </Group>
  );
}

function nameOf(row: Bucket, chats: ReadonlyMap<string, Chat>): string {
  const title = displayTitle(chats.get(row.chatId)?.title ?? "", "agent");
  const bot =
    row.lineage?.kind === "thread" && row.lineage.botChatId !== null
      ? chats.get(row.lineage.botChatId)?.title.trim()
      : undefined;
  return bot ? `${bot} › ${title}` : title;
}

function detailOf({ lineage, tokens }: Bucket): string {
  const used = `${compact.format(sumTokenTotals(tokens))} tokens`;
  const workers =
    lineage === undefined || lineage.kind === "unknown"
      ? 0
      : lineage.workerCount;
  return workers === 0
    ? used
    : `${used} · includes ${workers} ${workers === 1 ? "worker" : "workers"}`;
}
