import { botsForPane, classifiableChat } from "@/lib/bots-in-tasks";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type { TaskChatCensus } from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** Why a task's last bot is neither archived nor deleted. */
export const LAST_BOT_REASON = "A task needs at least one bot.";

/** Why a bot with another bot below it is not deleted. */
export const NESTED_BOT_REASON = "Another bot is under this one.";

/** A bot a delete would take that the task cannot lose, and why. */
export interface BotDeleteBlock {
  readonly botId: string;
  readonly reason: "last" | "nested-bot";
}

/**
 * The one rule every delete of a task's chats keeps for its bots, whichever
 * surface sends it: no bot is deleted while another bot sits anywhere under
 * it, and none when no other bot of the task would be left. A survivor is
 * active and settled, not a provisional stand-in, not among `ids` and not
 * being deleted or archived elsewhere (`leavingBotIds`).
 */
export function botDeleteBlock(
  state: OpenEpicState,
  ids: readonly string[],
  leavingBotIds: ReadonlySet<string>,
): BotDeleteBlock | null {
  const doomedBots = botIdsAmong(state, ids);
  if (doomedBots.length === 0) return null;
  for (const botId of doomedBots) {
    if (botHasBotBelow(state, botId)) {
      return { botId, reason: "nested-bot" };
    }
  }
  return keepsBot(state, ids, leavingBotIds)
    ? null
    : { botId: doomedBots[0], reason: "last" };
}

/**
 * Whether the task keeps a bot when `goneIds` go: another bot that is
 * active and settled, not a stand-in for a record still to come (provisional,
 * or a creation not landed yet), not among `goneIds` and not leaving
 * by a delete or an archive (`leavingBotIds`). Archive and every delete ask
 * this one question.
 */
export function keepsBot(
  state: OpenEpicState,
  goneIds: readonly string[],
  leavingBotIds: ReadonlySet<string>,
): boolean {
  const census = taskChatCensus(state);
  const gone = new Set(goneIds);
  const pending = new Set(state.recordStandIns.pendingChatIds);
  const records = state.chats.allIds
    .filter((id) => Object.hasOwn(state.chats.byId, id))
    .map((id) => classifiableChat(state.chats.byId[id]));
  return botsForPane(records, census).some(
    (bot) =>
      !gone.has(bot.id) &&
      !leavingBotIds.has(bot.id) &&
      !pending.has(bot.id) &&
      !isProvisionalRecordRow(state, bot.id),
  );
}

/** {@link botDeleteBlock}'s reason, for a surface that shows the one bot. */
export function botDeleteBlockReason(block: BotDeleteBlock): string {
  return block.reason === "last" ? LAST_BOT_REASON : NESTED_BOT_REASON;
}

/** {@link botDeleteBlock} as a sentence naming the bot, for a delete of several rows. */
export function describeBotDeleteBlock(
  state: OpenEpicState,
  block: BotDeleteBlock,
): string {
  const name = chatName(state, block.botId);
  return block.reason === "last"
    ? `“${name}” is the task's last bot. ${LAST_BOT_REASON}`
    : `“${name}” has another bot under it.`;
}

/** What deleting a bot takes, as its settings' Delete bot sends it. */
export interface BotDeletePlan {
  /** The bot's own chats, each under it before it, the bot last. */
  readonly ids: readonly string[];
  readonly threads: number;
  readonly workers: number;
  /** Why the tree under the bot cannot be deleted as its own; `null` when it can. */
  readonly blocked: string | null;
}

/**
 * The chats that are the bot's own: a chat belongs to its nearest bot above
 * it, as the Workers panel draws it. A tree that is not plainly the bot's own
 * is refused rather than guessed at: another bot under it, a thread of
 * another bot under it, or a thread of this bot filed elsewhere.
 */
export function botDeletePlan(
  state: OpenEpicState,
  botId: string,
): BotDeletePlan {
  const { tree } = state;
  if (
    !Object.hasOwn(tree.nodeById, botId) ||
    tree.nodeById[botId].type !== "chat"
  ) {
    return { ids: [], threads: 0, workers: 0, blocked: "It is still loading." };
  }
  const census = taskChatCensus(state);
  const pending = new Set(state.recordStandIns.pendingChatIds);
  const ids: string[] = [];
  let threads = 0;
  // Each chat under `id`, its own chats first; the first refusal met, if any.
  const visit = (id: string): string | null => {
    for (const childId of chatChildren(state, id)) {
      // Its kind is not known until its record lands: it may be a bot.
      if (pending.has(childId)) {
        return `“${chatName(state, childId)}” is still being created.`;
      }
      const kind = Object.hasOwn(state.chats.byId, childId)
        ? chatTitleKind(state.chats.byId[childId], census)
        : "chat";
      if (kind === "bot") return NESTED_BOT_REASON;
      if (kind === "thread") {
        if (state.chats.byId[childId].threadOf !== botId) {
          return "A thread under it belongs to another bot.";
        }
        threads += 1;
      }
      const below = visit(childId);
      if (below !== null) return below;
      ids.push(childId);
    }
    return null;
  };
  const refused = visit(botId);
  ids.push(botId);
  const planned = new Set(ids);
  const strayThread = state.chats.allIds.some(
    (id) =>
      !planned.has(id) &&
      Object.hasOwn(state.chats.byId, id) &&
      state.chats.byId[id].threadOf === botId,
  );
  return {
    ids,
    threads,
    workers: ids.length - 1 - threads,
    blocked:
      refused ??
      (strayThread ? "One of its threads is under another chat." : null),
  };
}

function chatName(state: OpenEpicState, id: string): string {
  const title = Object.hasOwn(state.chats.byId, id)
    ? state.chats.byId[id].title
    : "";
  return displayTitle(title, "chat");
}

/** The bots among `ids`. */
export function botIdsAmong(
  state: OpenEpicState,
  ids: readonly string[],
): readonly string[] {
  const census = taskChatCensus(state);
  return ids.filter((id) => isBotIn(state, census, id));
}

/** Whether another bot sits anywhere under `botId` in the task's tree. */
export function botHasBotBelow(state: OpenEpicState, botId: string): boolean {
  const census = taskChatCensus(state);
  return hasBotBelow(state, botId, (id) => isBotIn(state, census, id));
}

function isBotIn(
  state: OpenEpicState,
  census: TaskChatCensus,
  id: string,
): boolean {
  return (
    Object.hasOwn(state.chats.byId, id) &&
    chatTitleKind(state.chats.byId[id], census) === "bot"
  );
}

function hasBotBelow(
  state: OpenEpicState,
  botId: string,
  isBot: (id: string) => boolean,
): boolean {
  const pending = [...chatChildren(state, botId)];
  const seen = new Set<string>([botId]);
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    if (isBot(id)) return true;
    pending.push(...chatChildren(state, id));
  }
  return false;
}

/** The chat nodes directly under `id` in the task's tree. */
function chatChildren(state: OpenEpicState, id: string): readonly string[] {
  const { tree } = state;
  if (!Object.hasOwn(tree.childrenByParent, id)) return [];
  return tree.childrenByParent[id].filter(
    (childId) =>
      Object.hasOwn(tree.nodeById, childId) &&
      tree.nodeById[childId].type === "chat",
  );
}
