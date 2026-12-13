import { use, type ReactNode } from "react";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { sumTokenTotals } from "@/lib/usage-analytics/usage-chart-data";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { useMaybeEpicTreeNodeTitle } from "@/lib/epic-selectors";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

type UsageChatBucket = UsageSummaryResponse["summary"]["chatBuckets"][number];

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
 * Each row whose task is open in this window wears its chat mark beside its
 * name (a bot's mascot in its saved look, a thread's mark or a worker's
 * mark). A row for a closed task or one the task holds no record for leaves
 * that slot empty so all titles start on one line.
 */
export function UsageChatBreakdown(props: UsageChatBreakdownProps): ReactNode {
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
  return (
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
        {sorted.map((row) => (
          <UsageChatBreakdownRow
            key={row.chatId}
            row={row}
            epicId={props.epicId ?? null}
            fallbackTitle={props.chatTitles?.get(row.chatId) ?? null}
          />
        ))}
      </tbody>
    </table>
  );
}

function UsageChatBreakdownRow(props: {
  readonly row: UsageChatBucket;
  readonly epicId: string | null;
  readonly fallbackTitle: string | null;
}): ReactNode {
  const { row } = props;
  const ambientEpicId = use(EpicSessionContext)?.epicId ?? null;
  const effectiveEpicId = props.epicId ?? ambientEpicId;
  const treeTitle = useMaybeEpicTreeNodeTitle(row.chatId);
  const title =
    (treeTitle ?? props.fallbackTitle ?? "").trim() || "Untitled agent";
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
              fallback={null}
            />
          </span>
          <span className="min-w-0">{title}</span>
        </span>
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
