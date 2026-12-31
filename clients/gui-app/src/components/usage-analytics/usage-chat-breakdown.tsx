import { use, useState, type ReactNode } from "react";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { sumTokenTotals } from "@/lib/usage-analytics/usage-chart-data";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { useMaybeEpicTreeNodeTitle } from "@/lib/epic-selectors";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { Button } from "@/components/ui/button";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

type UsageChatBucket = UsageSummaryResponse["summary"]["chatBuckets"][number];

/** Rows shown before "Show more". */
const INITIAL_ROWS = 10;

export interface UsageChatBreakdownProps {
  readonly rows: readonly UsageChatBucket[];
  /**
   * Titles for chats no open epic's tree holds, by chat id: a bot's trunk
   * and threads, whose tab has no epic session. `null` for none.
   */
  readonly chatTitles: ReadonlyMap<string, string> | null;
  /**
   * The task whose chats are listed, so rows still wear their marks when the
   * dialog opens from outside the task's own session (e.g. the side strip).
   */
  readonly epicId?: string | null;
}

/**
 * By-chat/agent breakdown for the epic-scoped panel, as a real table
 * (2026-08-11 feedback round) with the same column styling as
 * `UsageBreakdownTable`. Titles are joined CLIENT-SIDE from the open epic's
 * own tree projection - the summary only carries `chatId`, and the tree
 * already knows every node's title, chat or A2A child agent alike (an A2A
 * child agent is its own chat, so this list doubles as the by-agent view
 * with no separate wire shape) - else from `chatTitles`. The tree is read
 * tolerantly: a bot tab opens this panel with no epic session around it.
 *
 * A row with `lineage` is a bot or a thread with its workers' usage counted
 * in: a thread is led by its bot's name, and a second line says how many
 * workers the row includes. A row without one, or of `unknown` lineage, is
 * one chat's own usage.
 *
 * Each row whose task is open in this window wears its chat mark beside its
 * name (a bot's mascot in its saved look, a thread's mark or a worker's
 * mark). A thread keeps its mark in a closed task; any other row for a closed
 * task, or one the task holds no record for, leaves that slot empty so all
 * titles start on one line.
 */
export function UsageChatBreakdown(props: UsageChatBreakdownProps): ReactNode {
  const [expanded, setExpanded] = useState(false);
  if (props.rows.length === 0) {
    return (
      <p
        className="px-1 text-ui-sm text-muted-foreground"
        data-testid="usage-chat-breakdown-empty"
      >
        No agents with usage in this window.
      </p>
    );
  }
  const sorted = [...props.rows].sort(
    (a, b) => b.knownCostUsd - a.knownCostUsd,
  );
  const shown = expanded ? sorted : sorted.slice(0, INITIAL_ROWS);
  return (
    <>
      <table
        className="w-full border-collapse text-ui-sm"
        data-testid="usage-chat-breakdown"
      >
        <thead>
          <tr className="border-b border-border/60 text-left text-ui-xs text-muted-foreground">
            <th scope="col" className="py-1.5 pr-3 font-medium">
              Agent
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">
              Tokens
            </th>
            <th scope="col" className="py-1.5 text-right font-medium">
              Cost
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <UsageChatBreakdownRow
              key={row.chatId}
              row={row}
              epicId={props.epicId ?? null}
              chatTitles={props.chatTitles}
            />
          ))}
        </tbody>
      </table>
      {shown.length < sorted.length ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-1"
          data-testid="usage-chat-breakdown-more"
          onClick={() => {
            setExpanded(true);
          }}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}

/** A chat's name from the open task's tree, else from `chatTitles`; `null` when neither names it. */
function useUsageChatTitle(
  chatId: string,
  chatTitles: ReadonlyMap<string, string> | null,
): string | null {
  const treeTitle = useMaybeEpicTreeNodeTitle(chatId);
  const title = (treeTitle ?? chatTitles?.get(chatId) ?? "").trim();
  return title === "" ? null : title;
}

function UsageChatBreakdownRow(props: {
  readonly row: UsageChatBucket;
  readonly epicId: string | null;
  readonly chatTitles: ReadonlyMap<string, string> | null;
}): ReactNode {
  const { row } = props;
  const lineage = row.lineage ?? null;
  const botChatId = lineage?.kind === "thread" ? lineage.botChatId : null;
  const workerCount =
    lineage === null || lineage.kind === "unknown" ? 0 : lineage.workerCount;
  const ambientEpicId = use(EpicSessionContext)?.epicId ?? null;
  const effectiveEpicId = props.epicId ?? ambientEpicId;
  const title =
    useUsageChatTitle(row.chatId, props.chatTitles) ?? "Untitled agent";
  const tokens = sumTokenTotals(row.tokens);
  return (
    <tr
      className="border-b border-border/40 last:border-b-0"
      data-testid={`usage-chat-breakdown-row-${row.chatId}`}
    >
      <td className="py-1.5 pr-3 wrap-anywhere text-foreground">
        <span className="flex min-w-0 items-center gap-2">
          {/* Every row keeps the lead slot, so all titles start on one line. */}
          <span
            className="flex size-4 shrink-0 items-center justify-center"
            aria-hidden
            data-testid={`usage-chat-breakdown-lead-${row.chatId}`}
          >
            <OpenTaskChatMark
              epicId={effectiveEpicId}
              chat={{
                chatId: row.chatId,
                ownerUserId: null,
                hostId: null,
              }}
              className="size-3.5"
              fallback={
                lineage?.kind === "thread" ? (
                  <ThreadMark className="size-3.5" />
                ) : null
              }
            />
          </span>
          <span className="min-w-0">
            {botChatId === null ? null : (
              <ThreadBotName chatId={botChatId} chatTitles={props.chatTitles} />
            )}
            {title}
          </span>
        </span>
        {workerCount === 0 ? null : (
          // Starts under the title: past the lead slot and its gap.
          <span className="block pl-6 text-ui-xs text-muted-foreground">
            includes {workerCount.toLocaleString()}{" "}
            {workerCount === 1 ? "worker" : "workers"}
          </span>
        )}
      </td>
      <td className="py-1.5 pr-3 text-right tabular-nums text-muted-foreground">
        {tokens.toLocaleString()}
      </td>
      <td className="py-1.5 text-right tabular-nums font-medium text-foreground">
        {formatUsd(row.knownCostUsd)}
      </td>
    </tr>
  );
}

/** The bot a thread belongs to, ahead of the thread's own name; nothing when no title names the bot. */
function ThreadBotName(props: {
  readonly chatId: string;
  readonly chatTitles: ReadonlyMap<string, string> | null;
}): ReactNode {
  const name = useUsageChatTitle(props.chatId, props.chatTitles);
  return name === null ? null : (
    <span className="text-muted-foreground">{name} › </span>
  );
}
