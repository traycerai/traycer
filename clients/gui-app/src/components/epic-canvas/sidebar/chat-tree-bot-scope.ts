import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type { AgentActivityTier } from "@/lib/epic-selectors";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type { TreeSlice } from "@/stores/epics/open-epic/types";

/** One choice of the Workers tree's bot picker: a bot, or every bot (`key` null). */
export interface ChatTreeBotOption {
  readonly key: string | null;
  readonly label: string;
  /** The workers the choice holds. */
  readonly count: number;
}

const ALL_BOTS_LABEL = "All bots";

/**
 * Whether "Working" keeps a chat: it runs a turn or background work, or it
 * waits on the person (an approval, a question or a fork), from the two
 * sources the row's status icon reads.
 */
export function chatIsWorking(
  indicator: Pick<
    NotificationIndicatorState,
    "pendingApproval" | "pendingInterview" | "pendingFork"
  >,
  tier: AgentActivityTier | undefined,
): boolean {
  return (
    tier !== undefined ||
    indicator.pendingApproval ||
    indicator.pendingInterview ||
    indicator.pendingFork
  );
}

/** Every chat under `rootId` in the tree, at any depth. Cycle-guarded. */
function descendantChatIds(tree: TreeSlice, rootId: string): readonly string[] {
  const found: string[] = [];
  const seen = new Set<string>([rootId]);
  const stack = Object.hasOwn(tree.childrenByParent, rootId)
    ? [...tree.childrenByParent[rootId]]
    : [];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    if (!Object.hasOwn(tree.nodeById, id)) continue;
    if (tree.nodeById[id].type !== "chat") continue;
    found.push(id);
    if (Object.hasOwn(tree.childrenByParent, id)) {
      stack.push(...tree.childrenByParent[id]);
    }
  }
  return found;
}

/**
 * The picker's choices: "All bots" first, then each of `botIds` with the
 * workers under it that the tree does not hide. A thread under a bot is not a
 * worker; the workers under it are.
 */
export function chatTreeBotOptions(input: {
  readonly tree: TreeSlice;
  readonly botIds: readonly string[];
  readonly kindOf: (chatId: string) => ChatTitleKind;
  readonly hiddenIds: ReadonlySet<string>;
  readonly labelOf: (title: string) => string;
}): ReadonlyArray<ChatTreeBotOption> {
  const bots = input.botIds.flatMap((botId) => {
    if (!Object.hasOwn(input.tree.nodeById, botId)) return [];
    const count = descendantChatIds(input.tree, botId).filter(
      (id) => !input.hiddenIds.has(id) && input.kindOf(id) !== "thread",
    ).length;
    const label = input.labelOf(input.tree.nodeById[botId].title);
    return [{ key: botId, label, count }];
  });
  return [
    {
      key: null,
      label: ALL_BOTS_LABEL,
      count: bots.reduce((total, bot) => total + bot.count, 0),
    },
    ...bots,
  ];
}

/**
 * The bot `chatId` belongs to: the chat itself when it is one of `botIds`,
 * else the bot it hangs under, through any threads and workers. `null` for a
 * chat under no bot, or one the tree does not hold.
 */
export function botOfChat(
  tree: TreeSlice,
  botIds: ReadonlySet<string>,
  chatId: string | null,
): string | null {
  const seen = new Set<string>();
  let id = chatId;
  while (id !== null && !seen.has(id)) {
    if (botIds.has(id)) return id;
    seen.add(id);
    id = Object.hasOwn(tree.nodeById, id) ? tree.nodeById[id].parentId : null;
  }
  return null;
}
