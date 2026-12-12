import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { cloudChatRowKey, nestCloudChats } from "@/lib/chats/unified-chat-list";
import type { AgentActivityTier } from "@/lib/epic-selectors";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type { TreeSlice } from "@/stores/epics/open-epic/types";

/** One choice of the Workers tree's bot picker: a bot, or every bot (`key` null). */
export interface ChatTreeBotOption {
  readonly key: string | null;
  readonly label: string;
  /** The workers the choice holds. */
  readonly count: number;
  /** The bot's mascot; `null` for "All bots". */
  readonly mascot: ChatTreeBotMascot | null;
}

export interface ChatTreeBotMascot {
  readonly chatId: string;
  readonly appearance: ChatAppearance | null;
}

/**
 * Every bot the tree draws under "All bots", each with the rows under it, and
 * how many workers the tree draws in all. The picker and the scoped tree both
 * read this, so they cannot disagree.
 *
 * A bot is any chat the task names a bot, at any depth, local or listed only
 * by the cloud (another computer's, a teammate's). A chat belongs to its
 * NEAREST bot above it; a bot is never a worker of another bot, so a bot's
 * rows stop at the next bot down. A thread is not a worker; the workers under
 * it are.
 */
export interface ChatTreeBots {
  /** The picker's choices: "All bots" first, then each bot in tree order. */
  readonly options: ReadonlyArray<ChatTreeBotOption>;
  /** Each bot's key: a local bot's chat id, a cloud bot's row key. */
  readonly keys: ReadonlySet<string>;
  /** A local bot's rows: the local chats under it, down to the next bot. */
  readonly localRowsOf: (botKey: string) => ReadonlySet<string> | null;
  /** A cloud bot's rows: the cloud chats under it, down to the next bot. */
  readonly cloudRowsOf: (botKey: string) => ReadonlyArray<CloudChatSummary>;
  /** The bot a chat in front belongs to, by its chat id; `null` for none. */
  readonly botOfChat: (chatId: string | null) => string | null;
}

const ALL_BOTS_LABEL = "All bots";

interface BotGroup {
  readonly key: string;
  readonly label: string;
  readonly mascot: ChatTreeBotMascot;
  readonly local: Set<string>;
  readonly cloud: CloudChatSummary[];
}

export function chatTreeBots(input: {
  readonly tree: TreeSlice;
  /** The local roots the tree draws, in its order. */
  readonly rootIds: readonly string[];
  /** The cloud-only rows the tree draws. */
  readonly cloudChats: readonly CloudChatSummary[];
  readonly kindOf: (chatId: string) => ChatTitleKind;
  readonly appearanceOf: (chatId: string) => ChatAppearance | null;
  readonly hiddenIds: ReadonlySet<string>;
  readonly labelOf: (title: string) => string;
}): ChatTreeBots {
  const { tree } = input;
  const groups: BotGroup[] = [];
  const botOfLocal = new Map<string, string>();
  let total = 0;

  const visitLocal = (id: string, bot: BotGroup | null, seen: Set<string>) => {
    if (seen.has(id) || input.hiddenIds.has(id)) return;
    if (!Object.hasOwn(tree.nodeById, id)) return;
    const node = tree.nodeById[id];
    if (node.type !== "chat") return;
    seen.add(id);
    let owner = bot;
    const kind = input.kindOf(id);
    if (kind === "bot") {
      owner = {
        key: id,
        label: input.labelOf(node.title),
        mascot: { chatId: id, appearance: input.appearanceOf(id) },
        local: new Set(),
        cloud: [],
      };
      groups.push(owner);
    } else {
      owner?.local.add(id);
      if (kind !== "thread") total += 1;
    }
    if (owner !== null) botOfLocal.set(id, owner.key);
    if (!Object.hasOwn(tree.childrenByParent, id)) return;
    for (const childId of tree.childrenByParent[id]) {
      visitLocal(childId, owner, seen);
    }
  };
  const seenLocal = new Set<string>();
  for (const rootId of input.rootIds) visitLocal(rootId, null, seenLocal);

  const forest = nestCloudChats(input.cloudChats);
  const botOfCloud = new Map<string, string>();
  const visitCloud = (chat: CloudChatSummary, bot: BotGroup | null) => {
    const key = cloudChatRowKey(chat.identity);
    let owner = bot;
    const kind = statedChatTitleKind(chat);
    if (kind === "bot") {
      owner = {
        key,
        label: input.labelOf(chat.title ?? ""),
        mascot: { chatId: chat.identity.chatId, appearance: null },
        local: new Set(),
        cloud: [],
      };
      groups.push(owner);
    } else {
      owner?.cloud.push(chat);
      if (kind !== "thread") total += 1;
    }
    if (owner !== null) botOfCloud.set(chat.identity.chatId, owner.key);
    for (const child of forest.childrenByKey.get(key) ?? []) {
      visitCloud(child, owner);
    }
  };
  for (const root of forest.roots) visitCloud(root, null);

  const byKey = new Map(groups.map((group) => [group.key, group]));
  const workersOf = (group: BotGroup): number =>
    [...group.local].filter((id) => input.kindOf(id) !== "thread").length +
    group.cloud.filter((chat) => statedChatTitleKind(chat) !== "thread").length;
  return {
    options: [
      { key: null, label: ALL_BOTS_LABEL, count: total, mascot: null },
      ...groups.map((group) => ({
        key: group.key,
        label: group.label,
        count: workersOf(group),
        mascot: group.mascot,
      })),
    ],
    keys: new Set(byKey.keys()),
    localRowsOf: (botKey) => byKey.get(botKey)?.local ?? null,
    cloudRowsOf: (botKey) => byKey.get(botKey)?.cloud ?? NO_CLOUD_ROWS,
    botOfChat: (chatId) =>
      chatId === null
        ? null
        : (botOfLocal.get(chatId) ?? botOfCloud.get(chatId) ?? null),
  };
}

const NO_CLOUD_ROWS: readonly CloudChatSummary[] = [];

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
