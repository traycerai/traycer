import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { TaskChatRole } from "@/lib/bots-in-tasks";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import { cloudChatRoles } from "./cloud-chat-roles";
import type { TeammateTaskBot } from "./teammate-task-chats";

/** An agent only the cloud lists for this task, as the Agents tab shows it. */
export interface CloudAgentRow {
  readonly key: string;
  readonly chat: CloudChatSummaryV13;
  /** How deep it sits under its bot, as a local agent's depth. */
  readonly depth: number;
  /** A teammate's: marked as theirs, as the Bots tab marks a teammate's bot. */
  readonly theirs: boolean;
  /** Its own computer has not labelled it yet: an agent by its position. */
  readonly unlabelled: boolean;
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
 * An agent is a row whose role (`cloudChatRoles`) is `agent`, stated or, for
 * a row its own computer has not labelled yet, by its position, and that is
 * not archived. A teammate's follows the Bots tab's rule for a teammate's
 * bot: a team computer's chats (`env_` owners) stay out. Each is placed by
 * its parent chain, read under its own owner: up through cloud rows to the
 * first row that is not an agent; the bot of a local chat (`localBotOf`) for
 * one of the person's own, a listed teammate's bot for a teammate's; else
 * among the others.
 */
export function cloudTaskAgents(input: {
  readonly cloudRows: ReadonlyArray<CloudChatSummaryV13>;
  /** The bot a local chat of the task belongs to: a bot itself, its threads and agents. */
  readonly localBotOf: ReadonlyMap<string, string>;
  readonly teammateBots: ReadonlyArray<TeammateTaskBot>;
  /** Whether the list states kinds (`cloudChatRowsStateKinds`). */
  readonly statesKinds: boolean;
  /** The task's artifacts, deleted ones included; `null` until known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  /** The person's own chats of the task, archived ones included. */
  readonly ownChatIds: ReadonlyArray<string>;
}): CloudTaskAgents {
  const byKey = new Map(
    input.cloudRows.map((chat) => [cloudChatRowKey(chat.identity), chat]),
  );
  const roles = cloudChatRoles({
    rows: input.cloudRows,
    statesKinds: input.statesKinds,
    artifactIds: input.artifactIds,
    ownChatIds: input.ownChatIds,
  });
  const teammateBotKeys = new Set(input.teammateBots.map((bot) => bot.key));
  const byLocalBot = new Map<string, CloudAgentRow[]>();
  const byTeammateBot = new Map<string, CloudAgentRow[]>();
  const others: CloudAgentRow[] = [];
  const rows = input.cloudRows
    .filter(
      (chat) =>
        roles.get(cloudChatRowKey(chat.identity)) === "agent" &&
        !chat.isArchived &&
        !chat.identity.ownerUserId.startsWith("env_"),
    )
    .sort((left, right) => left.createdAt - right.createdAt);
  for (const chat of rows) {
    const key = cloudChatRowKey(chat.identity);
    const theirs = !chat.isOwnedByViewer;
    const keyOf = (chatId: string): string => ownersRowKey(chat, chatId);
    const { depth, parentId } = workedFor(chat, key, byKey, roles);
    const entry: CloudAgentRow = {
      key,
      chat,
      depth,
      theirs,
      unlabelled: isUnlabelledCloudChat(chat),
    };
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
  return {
    byLocalBot: depthFirstByGroup(byLocalBot),
    byTeammateBot: depthFirstByGroup(byTeammateBot),
    // Every row of the last group is drawn flat, so its order stays as it came.
    others,
  };
}

function depthFirstByGroup(
  groups: ReadonlyMap<string, ReadonlyArray<CloudAgentRow>>,
): ReadonlyMap<string, ReadonlyArray<CloudAgentRow>> {
  return new Map(
    [...groups].map(([key, rows]) => [key, depthFirst(rows)] as const),
  );
}

/**
 * A group's rows in the order the tab draws a tree in, as a bot's own agents
 * come: each agent, then its own agents under it, depth-first, siblings
 * oldest first. Rows come in oldest first, so a child would otherwise follow
 * a later sibling of its parent and be drawn under the wrong agent. Each
 * row's depth is read off this tree: a row whose parent the group does not
 * list (one under an archived agent) starts at 0, as the task's own agents
 * leave an archived agent's subtree out.
 */
function depthFirst(
  rows: ReadonlyArray<CloudAgentRow>,
): ReadonlyArray<CloudAgentRow> {
  const keys = new Set(rows.map((row) => row.key));
  const parentKeyOf = (row: CloudAgentRow): string | null =>
    row.chat.parentChatId === null
      ? null
      : cloudChatRowKey({
          taskId: row.chat.identity.taskId,
          ownerUserId: row.chat.identity.ownerUserId,
          chatId: row.chat.parentChatId,
        });
  const children = new Map<string, CloudAgentRow[]>();
  const roots: CloudAgentRow[] = [];
  for (const row of rows) {
    const parentKey = parentKeyOf(row);
    if (parentKey === null || parentKey === row.key || !keys.has(parentKey)) {
      roots.push(row);
    } else {
      push(children, parentKey, row);
    }
  }
  const ordered: CloudAgentRow[] = [];
  const seen = new Set<string>();
  const visit = (row: CloudAgentRow, depth: number): void => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    ordered.push({ ...row, depth });
    for (const child of children.get(row.key) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  // A cycle of parents leaves rows no root reaches: keep them, in order.
  for (const row of rows) visit(row, 0);
  return ordered;
}

/** The row key of `chatId` under the same task and owner as `chat`. */
function ownersRowKey(chat: CloudChatSummaryV13, chatId: string): string {
  return cloudChatRowKey({
    taskId: chat.identity.taskId,
    ownerUserId: chat.identity.ownerUserId,
    chatId,
  });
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
  roles: ReadonlyMap<string, TaskChatRole>,
): { readonly depth: number; readonly parentId: string | null } {
  const keyOf = (chatId: string): string => ownersRowKey(chat, chatId);
  let depth = 0;
  let parentId = chat.parentChatId;
  const seen = new Set<string>([key]);
  while (parentId !== null) {
    const parentKey = keyOf(parentId);
    const row = byKey.get(parentKey);
    if (row === undefined || roles.get(parentKey) !== "agent") break;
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
