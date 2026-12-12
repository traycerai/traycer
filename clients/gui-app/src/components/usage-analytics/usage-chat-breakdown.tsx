import type { ReactNode } from "react";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { sumTokenTotals } from "@/lib/usage-analytics/usage-chart-data";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { useMaybeEpicTreeNodeTitle } from "@/lib/epic-selectors";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";

type UsageChatBucket = UsageSummaryResponse["summary"]["chatBuckets"][number];

export interface UsageChatBreakdownProps {
  readonly rows: readonly UsageChatBucket[];
  /**
   * Titles for chats no open epic's tree holds, by chat id: a bot's trunk
   * and threads, whose tab has no epic session. `null` for none.
   */
  readonly chatTitles: ReadonlyMap<string, string> | null;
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
 * A bot's row wears its mascot beside its name, in its own look, as its row
 * in Bots does. A thread's or an agent's row leaves that slot empty, and so
 * does a row the open task holds no record for (one not loaded, or one this
 * viewer is not served): there is no look to draw it in.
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
            fallbackTitle={props.chatTitles?.get(row.chatId) ?? null}
          />
        ))}
      </tbody>
    </table>
  );
}

function UsageChatBreakdownRow(props: {
  readonly row: UsageChatBucket;
  readonly fallbackTitle: string | null;
}): ReactNode {
  const { row } = props;
  const treeTitle = useMaybeEpicTreeNodeTitle(row.chatId);
  const title =
    (treeTitle ?? props.fallbackTitle ?? "").trim() || "Untitled agent";
  const tokens = sumTokenTotals(row.tokens);
  const isBot = useChatTitleKind(row.chatId) === "bot";
  return (
    <tr
      className="border-b border-border/40 last:border-b-0"
      data-testid={`usage-chat-breakdown-row-${row.chatId}`}
    >
      <td className="py-1.5 pr-3 wrap-anywhere text-foreground">
        <span className="flex min-w-0 items-center gap-2">
          {/* Every row keeps the lead slot, so all titles start on one line. */}
          <span
            className="flex size-4 shrink-0"
            aria-hidden
            data-testid={`usage-chat-breakdown-lead-${row.chatId}`}
          >
            {isBot ? <UsageBotMascot chatId={row.chatId} /> : null}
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

/**
 * A bot's mascot in its saved look. Drawn only for a chat the open task holds
 * as a bot, so the task's store is there to read.
 */
function UsageBotMascot(props: { readonly chatId: string }): ReactNode {
  const appearance = useEpicStore(
    (state) => chatRow(state.chats.byId, props.chatId)?.appearance ?? null,
  );
  return <BotMascot chatId={props.chatId} appearance={appearance} />;
}
