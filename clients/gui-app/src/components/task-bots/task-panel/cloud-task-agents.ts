import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { TeammateTaskBot } from "./teammate-task-chats";

/** An agent only the cloud lists for this task, as the Agents tab shows it. */
export interface CloudAgentRow {
  readonly key: string;
  readonly chat: CloudChatSummaryV13;
  /** How deep it sits under its bot, as a local agent's depth. */
  readonly depth: number;
  /** A teammate's: marked as theirs, as the Bots tab marks a teammate's bot. */
  readonly theirs: boolean;
}

/** Where the cloud-listed agents go in the Agents tab. */
export interface CloudTaskAgents {
  /** Under a bot of the task's own rows, by that bot's chat id. */
  readonly byLocalBot: ReadonlyMap<string, ReadonlyArray<CloudAgentRow>>;
  /** Under a teammate's listed bot, by that bot's `key`. */
  readonly byTeammateBot: ReadonlyMap<string, ReadonlyArray<CloudAgentRow>>;
  /** Under no listed bot. */
  readonly others: ReadonlyArray<CloudAgentRow>;
}

/**
 * The agents among the cloud rows the task's own rows do not hold (the
 * command palette's cloud-only chats), placed under the bot each works for.
 *
 * An agent is a row that states the kind `agent` and is not archived. A
 * teammate's follows the Bots tab's rule for a teammate's bot: a team
 * computer's chats (`env_` owners) stay out. Each is placed by its parent
 * chain, read under its own owner: up through cloud rows to the first row
 * that is not an agent; the bot of a local chat (`localBotOf`) for one of
 * the person's own, a listed teammate's bot for a teammate's; else among the
 * others.
 */
export function cloudTaskAgents(input: {
  readonly cloudRows: ReadonlyArray<CloudChatSummaryV13>;
  /** The bot a local chat of the task belongs to: a bot itself, its threads and agents. */
  readonly localBotOf: ReadonlyMap<string, string>;
  readonly teammateBots: ReadonlyArray<TeammateTaskBot>;
}): CloudTaskAgents {
  const byKey = new Map(
    input.cloudRows.map((chat) => [cloudChatRowKey(chat.identity), chat]),
  );
  const teammateBotKeys = new Set(input.teammateBots.map((bot) => bot.key));
  const byLocalBot = new Map<string, CloudAgentRow[]>();
  const byTeammateBot = new Map<string, CloudAgentRow[]>();
  const others: CloudAgentRow[] = [];
  const rows = input.cloudRows
    .filter(
      (chat) =>
        chat.chatKind === "agent" &&
        !chat.isArchived &&
        !chat.identity.ownerUserId.startsWith("env_"),
    )
    .sort((left, right) => left.createdAt - right.createdAt);
  for (const chat of rows) {
    const key = cloudChatRowKey(chat.identity);
    const theirs = !chat.isOwnedByViewer;
    const keyOf = (chatId: string): string =>
      cloudChatRowKey({
        taskId: chat.identity.taskId,
        ownerUserId: chat.identity.ownerUserId,
        chatId,
      });
    const { depth, parentId } = workedFor(chat, key, byKey, keyOf);
    const entry: CloudAgentRow = { key, chat, depth, theirs };
    const localBot =
      !theirs && parentId !== null ? input.localBotOf.get(parentId) : undefined;
    const teammateBot =
      theirs && parentId !== null && teammateBotKeys.has(keyOf(parentId))
        ? keyOf(parentId)
        : undefined;
    if (localBot !== undefined) {
      push(byLocalBot, localBot, entry);
    } else if (teammateBot !== undefined) {
      push(byTeammateBot, teammateBot, entry);
    } else {
      others.push({ ...entry, depth: 0 });
    }
  }
  return { byLocalBot, byTeammateBot, others };
}

/**
 * The chat an agent works for, read under its own owner: up through that
 * owner's agents to the first row that is not one, and from a thread to its
 * bot; with how many agents it went through.
 */
function workedFor(
  chat: CloudChatSummaryV13,
  key: string,
  byKey: ReadonlyMap<string, CloudChatSummaryV13>,
  keyOf: (chatId: string) => string,
): { readonly depth: number; readonly parentId: string | null } {
  let depth = 0;
  let parentId = chat.parentChatId;
  const seen = new Set<string>([key]);
  while (parentId !== null) {
    const parentKey = keyOf(parentId);
    const row = byKey.get(parentKey);
    if (row === undefined || row.chatKind !== "agent") break;
    if (seen.has(parentKey)) break;
    seen.add(parentKey);
    depth += 1;
    parentId = row.parentChatId;
  }
  const above = parentId === null ? undefined : byKey.get(keyOf(parentId));
  if (above?.chatKind === "thread" && above.threadOf !== undefined) {
    return { depth, parentId: above.threadOf };
  }
  return { depth, parentId };
}

function push(
  map: Map<string, CloudAgentRow[]>,
  key: string,
  row: CloudAgentRow,
): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [row]);
  else list.push(row);
}
