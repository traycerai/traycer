import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  chatRow,
  taskPanelBotsAndThreads,
  taskPanelChatList,
  threadParentId,
} from "@/components/task-bots/chat-rows";
import { threadWritten } from "@/components/task-bots/chat-authority";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { taskChatOpensPublishedCopy } from "@/lib/bots-in-tasks/open-task-pane";
import {
  chatPowersIn,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * A chat a person can send something to: a bot the task panel lists, or a
 * thread it lists under one, whose message box is the person's to write in.
 * A worker's chat has no message box, so it is never one; nor is an archived
 * chat, one the panel lists nowhere, or a teammate's.
 */
export interface Recipient {
  readonly chatId: string;
  readonly kind: "bot" | "thread";
  /** As the task panel names it. */
  readonly title: string;
  /** A bot's saved look for its mascot; `null` for a thread. */
  readonly appearance: ChatAppearance | null;
  /**
   * False for a chat on another computer than the source: its agent cannot
   * read the source there, so it is shown but never sent to.
   */
  readonly canReceive: boolean;
}

/** The open task's state its recipients are read from. */
export type RecipientsState = Pick<
  OpenEpicState,
  "epicId" | "chats" | "chatMigration"
>;

/**
 * The task's recipients in the task panel's order: each bot in the order it
 * was added, followed by its threads, newest first.
 *
 * `sessionHostId` is the computer serving the task's session; with none, no
 * message box can be written in. `sourceHostId` is the computer the content
 * lives on, or `null` when it lives on none in particular (an artifact is on
 * every computer serving the task). A chat bound to another computer cannot
 * receive it; one with no recorded computer adopts the tab's when opened, so
 * it can. A bot that cannot receive is listed alone, without its threads,
 * and a thread that cannot receive is left out.
 */
export function taskRecipients(
  state: RecipientsState,
  sessionHostId: string | null,
  sourceHostId: string | null,
): ReadonlyArray<Recipient> {
  if (sessionHostId === null) return [];
  const recipients: Recipient[] = [];
  // Whether the bot last listed can receive, so its threads may follow it.
  let botReceives = false;
  for (const { chat, kind, title } of taskPanelBotsAndThreads(state)) {
    const writable = personCanWriteIn(state, chat, sessionHostId);
    const canReceive =
      sourceHostId === null ||
      chat.hostId === null ||
      chat.hostId === sourceHostId;
    if (kind === "bot") {
      botReceives = writable && canReceive;
      if (!writable) continue;
    } else if (!botReceives || !writable || !canReceive) {
      continue;
    }
    recipients.push({
      chatId: chat.id,
      kind,
      title,
      appearance: kind === "bot" ? (chat.appearance ?? null) : null,
      canReceive,
    });
  }
  return recipients;
}

/**
 * Whether the person can write in a chat's message box: it is their own, it
 * does not open as a published copy, and its computer has checked it.
 */
export function personCanWriteIn(
  state: Pick<OpenEpicState, "epicId" | "chats" | "chatMigration">,
  chat: Pick<ChatProjection, "id" | "hostId" | "userId" | "ownedByViewer">,
  sessionHostId: string,
): boolean {
  if (
    !chat.ownedByViewer ||
    taskChatOpensPublishedCopy({
      taskId: state.epicId,
      chatId: chat.id,
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
      sessionHostId,
    })
  ) {
    return false;
  }
  const hostId = chat.hostId ?? sessionHostId;
  return (
    chatPowersIn(
      state,
      { chatId: chat.id, hostId },
      sessionHostId,
      readChatPowersFacts(chat.id, hostId, sessionHostId),
    ) !== "unchecked"
  );
}

/**
 * The bot behind a chat: the nearest chat above it in its parent chain that
 * the task panel lists as a bot or a thread, a worker's bot or thread, a
 * thread's bot. `null` when there is none.
 */
export function botBehindChat(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
  chatId: string,
): string | null {
  return recipientAncestor(state, chatId).recipientId;
}

/** The nearest recipient and the first missing chat in the route to it. */
export function recipientAncestor(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
  chatId: string | null,
): {
  readonly recipientId: string | null;
  readonly missingChatId: string | null;
} {
  const none = { recipientId: null, missingChatId: null };
  if (chatId === null) return none;
  const seen = new Set([chatId]);
  let chat = chatRow(state.chats.byId, chatId);
  if (chat === null) return { ...none, missingChatId: chatId };
  for (;;) {
    const aboveId = threadParentId(chat) ?? chat.parentId;
    if (aboveId === null || seen.has(aboveId)) return none;
    seen.add(aboveId);
    const above = chatRow(state.chats.byId, aboveId);
    if (above === null) {
      const artifactParent =
        chat.parentKind === "artifact" ||
        chat.parentKind === "deleted-artifact";
      return artifactParent ? none : { ...none, missingChatId: aboveId };
    }
    const list = taskPanelChatList(state, aboveId);
    if (list === "bots" || (list === "threads" && threadWritten(above))) {
      return { ...none, recipientId: aboveId };
    }
    chat = above;
  }
}

/**
 * `recipients` (in {@link taskRecipients}' order) as a Send to list draws
 * them: each bot with its threads, the bots in the person's Bots order
 * (`ownBotsInOrder`). Whom the button names is read from `recipients` as they
 * came, never from this.
 */
export function recipientsInBotOrder(
  recipients: ReadonlyArray<Recipient>,
  order: ReadonlyArray<string> | null,
): ReadonlyArray<Recipient> {
  if (order === null) return recipients;
  const blocks: Recipient[][] = [];
  for (const recipient of recipients) {
    const block = blocks.at(-1);
    if (recipient.kind === "bot" || block === undefined)
      blocks.push([recipient]);
    else block.push(recipient);
  }
  return ownBotsInOrder(blocks, (block) => block[0].chatId, order).flat();
}

/**
 * The first of `preferredChatIds` that can receive, else the first recipient
 * that can, which is always a bot. `null` when none can receive.
 */
export function preferredRecipient(
  recipients: ReadonlyArray<Recipient>,
  preferredChatIds: ReadonlyArray<string | null>,
): Recipient | null {
  const receiving = recipients.filter((recipient) => recipient.canReceive);
  for (const chatId of preferredChatIds) {
    const preferred = receiving.find(
      (recipient) => recipient.chatId === chatId,
    );
    if (preferred !== undefined) return preferred;
  }
  return receiving.at(0) ?? null;
}
