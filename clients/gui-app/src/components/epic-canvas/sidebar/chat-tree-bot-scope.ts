import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { statedChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { cloudChatRowKey, nestCloudChats } from "@/lib/chats/unified-chat-list";
import type { AgentActivityTier } from "@/lib/epic-selectors";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type { TreeSlice } from "@/stores/epics/open-epic/types";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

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
  /** The bot the chat in front belongs to; `null` for none. */
  readonly botOfFront: (front: ChatTreeFront) => string | null;
}

/**
 * The chat in front, as the tree draws it: a local row by its chat id, or a
 * cloud row by its owner-qualified row key. `null` for no chat.
 */
export type ChatTreeFront =
  | { readonly kind: "local"; readonly chatId: string }
  | { readonly kind: "cloud"; readonly rowKey: string }
  | null;

/**
 * The chat a tile in front shows, as the tree draws it. A published copy is
 * the local row when this task holds that chat under the same owner, else
 * the cloud row of its owner; never a chat of another owner with the same id.
 */
export function chatTreeFrontOf(
  ref: EpicCanvasTileRef | null,
  localOwnerOf: (chatId: string) => string | null | undefined,
): ChatTreeFront {
  if (ref === null) return null;
  if (isPublishedChatTileRef(ref)) {
    if (localOwnerOf(ref.chatId) === ref.ownerUserId) {
      return { kind: "local", chatId: ref.chatId };
    }
    return {
      kind: "cloud",
      rowKey: cloudChatRowKey({
        taskId: ref.taskId,
        ownerUserId: ref.ownerUserId,
        chatId: ref.chatId,
      }),
    };
  }
  return ref.type === "chat" ? { kind: "local", chatId: ref.id } : null;
}

const ALL_BOTS_LABEL = "All bots";

interface BotGroup {
  readonly key: string;
  readonly label: string;
  readonly mascot: ChatTreeBotMascot;
  readonly local: Set<string>;
  readonly cloud: CloudChatSummary[];
  workers: number;
}

function botGroup(
  key: string,
  label: string,
  mascot: ChatTreeBotMascot,
): BotGroup {
  return { key, label, mascot, local: new Set(), cloud: [], workers: 0 };
}

export function chatTreeBots(input: {
  readonly tree: TreeSlice;
  /** The local roots the tree draws, in its order. */
  readonly rootIds: readonly string[];
  /** The local chats the tree's own filters keep; `null` keeps all. */
  readonly visibleIds: ReadonlySet<string> | null;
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
    if (input.visibleIds !== null && !input.visibleIds.has(id)) return;
    if (!Object.hasOwn(tree.nodeById, id)) return;
    const node = tree.nodeById[id];
    if (node.type !== "chat") return;
    seen.add(id);
    let owner = bot;
    const kind = input.kindOf(id);
    if (kind === "bot") {
      owner = botGroup(id, input.labelOf(node.title), {
        chatId: id,
        appearance: input.appearanceOf(id),
      });
      groups.push(owner);
    } else {
      owner?.local.add(id);
      if (kind !== "thread") {
        total += 1;
        if (owner !== null) owner.workers += 1;
      }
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
      owner = botGroup(key, input.labelOf(chat.title ?? ""), {
        chatId: chat.identity.chatId,
        appearance: null,
      });
      groups.push(owner);
    } else {
      owner?.cloud.push(chat);
      if (kind !== "thread") {
        total += 1;
        if (owner !== null) owner.workers += 1;
      }
    }
    if (owner !== null) botOfCloud.set(key, owner.key);
    for (const child of forest.childrenByKey.get(key) ?? NO_CLOUD_ROWS) {
      visitCloud(child, owner);
    }
  };
  for (const root of forest.roots) visitCloud(root, null);

  const byKey = new Map(groups.map((group) => [group.key, group]));
  return {
    options: [
      { key: null, label: ALL_BOTS_LABEL, count: total, mascot: null },
      ...groups.map((group) => ({
        key: group.key,
        label: group.label,
        count: group.workers,
        mascot: group.mascot,
      })),
    ],
    keys: new Set(byKey.keys()),
    localRowsOf: (botKey) => byKey.get(botKey)?.local ?? null,
    cloudRowsOf: (botKey) => byKey.get(botKey)?.cloud ?? NO_CLOUD_ROWS,
    botOfFront: (front) => {
      if (front === null) return null;
      return front.kind === "local"
        ? (botOfLocal.get(front.chatId) ?? null)
        : (botOfCloud.get(front.rowKey) ?? null);
    },
  };
}

const NO_CLOUD_ROWS: readonly CloudChatSummary[] = [];

/** A pick the person made: a bot, or every bot (`bot` null). */
export interface ChatTreeBotPick {
  readonly bot: string | null;
  /** What was in front when the pick was made (`chatTreeFrontAnchor`). */
  readonly anchor: string | null;
}

/**
 * What a pick is tied to: the local bot of the chat in front, read from the
 * task's own tree, or for a chat only the cloud lists, that row. The panel
 * and a reveal both read it this way, so a pick either writes holds in both.
 */
export function chatTreeFrontAnchor(
  front: ChatTreeFront,
  tree: TreeSlice,
  kindOf: (chatId: string) => ChatTitleKind,
): string | null {
  if (front === null) return null;
  if (front.kind === "cloud") return front.rowKey;
  return localBotOfChat(tree, kindOf, front.chatId);
}

/**
 * The bot the tree shows, `null` for every bot, derived at each render: the
 * person's pick while its bot is still listed and what is in front is still
 * what was in front when it was made; else the bot in front; else every bot.
 */
export function shownTreeBot(input: {
  readonly pick: ChatTreeBotPick | null;
  readonly anchor: string | null;
  readonly frontBot: string | null;
  readonly botKeys: ReadonlySet<string>;
}): string | null {
  const { pick, frontBot, botKeys } = input;
  if (
    pick !== null &&
    pick.anchor === input.anchor &&
    (pick.bot === null || botKeys.has(pick.bot))
  ) {
    return pick.bot;
  }
  return frontBot !== null && botKeys.has(frontBot) ? frontBot : null;
}

/**
 * The local bot a chat belongs to: itself when it is a bot, else the nearest
 * bot above it. For a caller outside the panel (a reveal), which reads the
 * task's own tree.
 */
export function localBotOfChat(
  tree: TreeSlice,
  kindOf: (chatId: string) => ChatTitleKind,
  chatId: string | null,
): string | null {
  const seen = new Set<string>();
  let id = chatId;
  while (id !== null && !seen.has(id) && Object.hasOwn(tree.nodeById, id)) {
    if (kindOf(id) === "bot") return id;
    seen.add(id);
    id = tree.nodeById[id].parentId;
  }
  return null;
}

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
