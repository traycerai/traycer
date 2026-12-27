import { v4 as uuidv4 } from "uuid";
import { waitForPublication } from "@/lib/canvas/tile-open/chat-open-wait";
import {
  copiesOfMovedChat,
  liveTabsOf,
  placeChat,
  type ChatPlacement,
  type ChatPlaceQuestion,
  type CopyReplacement,
  type RequestedChat,
} from "@/lib/canvas/tile-open/chat-placement";
import { noteCopyOpenedAgain } from "@/lib/canvas/tile-open/copy-opened-again";
import type { RequestedTile } from "@/lib/canvas/tile-open/intent";
import {
  chatOwnerOnComputer,
  listedChatOwner,
  type ChatAddress,
} from "@/lib/canvas/tile-open/listed-chat-owner";
import {
  followFinishedChatMovesWith,
  type FinishedChatMove,
} from "@/lib/chats/chat-live-move-state";
import {
  canAskChatPublication,
  readChatPublication,
  UNANSWERED_PUBLICATION,
  type ChatPublication,
} from "@/lib/chats/chat-publication";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { findPaneTabForRef } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicArtifactRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

type ChatOpening = RequestedTile & {
  /** The header tab it opens in, or `null` for a task that has none. */
  readonly tabId: string | null;
  /** Asked as a second view of the chat (`dedupe` off, a middle-click). */
  readonly fresh: boolean;
};

/** A placement that is an answer: nobody is asked for it. */
type KnownChatPlacement = Exclude<ChatPlacement, { kind: "ask-first" }>;

/**
 * Puts the open in order and gives the tile it opens: {@link placeChat}'s
 * answer, once the copies that give it their tab have done so. Every open of a
 * chat goes through here before the canvas looks for a tab that is already
 * open. Anything that is no chat opens as it is.
 *
 * `null` while the chat's computer is asked which id its copy is under:
 * nothing opens until then, and `reopen` runs the open again with the answer,
 * unless the person opens something else in the header tab first.
 */
export function placeChatTile(
  opening: ChatOpening,
  reopen: (publication: ChatPublication) => void,
): EpicCanvasTileRef | null {
  const { tabId, node } = opening;
  const asked = chatInTab(opening);
  if (isPublishedChatTileRef(node)) noteCopyOpenedAgain(node.instanceId);
  if (tabId === null || asked === null) return node;
  const { chat, question } = asked;
  const placement = placeChat(chat, question);
  if (placement.kind === "ask-first") {
    waitForPublication(tabId, chat, reopen);
    return null;
  }
  if (placement.kind === "open-copy") {
    noteCopyOpenedAgain(placement.tile.instanceId);
    useEpicCanvasStore.getState().nameCopysFirstChat(tabId, placement.tile);
  }
  for (const replacement of placement.takes) giveCopysTab(tabId, replacement);
  return placement.tile;
}

/**
 * Where {@link placeChatTile} would show the chat by what is known now, for a
 * caller that opens nothing. `null` for anything it opens as it is.
 */
export function chatPlaceNow(opening: ChatOpening): KnownChatPlacement | null {
  const asked = chatInTab(opening);
  return asked === null ? null : placedNow(asked);
}

/** {@link chatPlaceNow} for a task's chat, whether or not the task has a tab. */
export function taskChatPlaceNow(
  taskId: string,
  asked: RequestedTile,
): KnownChatPlacement | null {
  const { canvasByTabId, resolveTabIdForEpic } = useEpicCanvasStore.getState();
  const tabId = resolveTabIdForEpic(taskId);
  const chat = chatOnCanvas(
    taskId,
    tabId === null ? undefined : canvasByTabId[tabId],
    { ...asked, fresh: false },
  );
  return chat === null ? null : placedNow(chat);
}

/**
 * The tile that shows a chat dropped on the header strip, for the header tab it
 * gets of its own: a second view of its tab in the header tab `tabId` it was
 * dragged from, else what it opens as in an empty one. Nobody is asked: where
 * its copy opens there, its computer has refused the task's data.
 */
export function chatTileInOwnHeaderTab(
  opening: RequestedTile & { readonly tabId: string },
): EpicCanvasTileRef {
  const { node, tabId } = opening;
  const held = chatPlaceNow({ ...opening, fresh: false });
  if (held?.kind === "open" || held?.kind === "open-copy")
    return { ...held.tile, instanceId: uuidv4() };
  const taskId = useEpicCanvasStore.getState().tabsById[tabId]?.epicId;
  const chat =
    taskId === undefined
      ? null
      : chatOnCanvas(taskId, undefined, { ...opening, fresh: false });
  return (chat === null ? null : placedNow(chat))?.tile ?? node;
}

function placedNow(asked: AskedChat): KnownChatPlacement | null {
  const placement = placeChat(asked.chat, { ...asked.question, canAsk: false });
  return placement.kind === "ask-first" ? null : placement;
}

/** Whether an open would come to the tab `instanceId`, by what is known now. */
export function chatOpensOnTab(
  opening: ChatOpening,
  instanceId: string,
): boolean {
  const { canvasByTabId } = useEpicCanvasStore.getState();
  const canvas =
    opening.tabId === null ? undefined : canvasByTabId[opening.tabId];
  if (canvas === undefined) return false;
  const tile = chatPlaceNow(opening)?.tile ?? opening.node;
  return findPaneTabForRef(canvas, tile)?.instanceId === instanceId;
}

/**
 * Puts `chat` where its published copy stands, in the tab `copyInstanceId`. The
 * copy stays where {@link placeChat} does not give its tab to the chat: it is
 * of another owner's chat, or another computer's, under the same id, or another
 * owner's tab holds the address.
 */
export function putChatInItsCopysTab(input: {
  readonly tabId: string;
  readonly copyInstanceId: string;
  readonly chat: EpicArtifactRef;
  /** Whose `chat` is, which the tile itself may not say. */
  readonly chatOwnerUserId: string;
}): void {
  const { tabId, copyInstanceId, chat, chatOwnerUserId } = input;
  const { canvasByTabId } = useEpicCanvasStore.getState();
  const copy = canvasByTabId[tabId]?.tilesByInstanceId[copyInstanceId];
  if (copy === undefined || !isPublishedChatTileRef(copy)) return;
  const placement = chatPlaceNow({
    node: chat,
    chatOwnerUserId,
    takesCopysTab: true,
    publication: { kind: "known", chatId: copy.chatId },
    tabId,
    fresh: false,
  });
  if (placement === null || placement.kind === "new-copy") return;
  const replacement = placement.takes.find((take) => take.copy === copy);
  if (replacement !== undefined) giveCopysTab(tabId, replacement);
}

/** Puts what `replacement` holds in the tab of its copy, wherever that stands. */
export function giveCopysTab(
  tabId: string,
  replacement: CopyReplacement,
): void {
  const store = useEpicCanvasStore.getState();
  const { instanceId } = replacement.copy;
  const pane = collectPanes(store.canvasByTabId[tabId]?.root ?? null).find(
    ({ tabInstanceIds }) => tabInstanceIds.includes(instanceId),
  );
  if (pane !== undefined)
    store.replacePublishedChatTileInTab(tabId, pane.id, replacement);
}

/**
 * Puts the open copies of a chat this window just saw move on its new computer,
 * in every open header tab of the task. One in a closed header tab follows the
 * task's records when that tab comes back. One opened later is of the computer
 * whose row it was opened from. A copy whose chat is published under another id
 * stays: what bears its own id is another chat.
 */
function giveMovedCopies(move: FinishedChatMove): void {
  const { epicId, chatId, ownerUserId, sourceHostId } = move;
  const publication = readChatPublication({
    taskId: epicId,
    ownerUserId,
    hostId: sourceHostId,
    chatId,
  });
  if (publication.kind === "known" && publication.chatId !== chatId) return;
  const { canvasByTabId, openTabOrder } = useEpicCanvasStore.getState();
  for (const tabId of openTabOrder) {
    const canvas = canvasByTabId[tabId];
    if (canvas === undefined) continue;
    for (const replacement of copiesOfMovedChat(move, canvas))
      giveCopysTab(tabId, replacement);
  }
}

followFinishedChatMovesWith(giveMovedCopies);

/** Whether a tab at the address is another owner's. */
export function otherOwnersTabAt(
  tabId: string,
  chat: ChatAddress,
  ownerUserId: string,
): boolean {
  const { canvasByTabId, tabsById } = useEpicCanvasStore.getState();
  const taskId = tabsById[tabId]?.epicId;
  return (
    taskId !== undefined &&
    liveTabsOf(
      { taskId, chatId: chat.id, hostId: chat.hostId },
      ownerUserId,
      canvasByTabId[tabId],
    ).some((tab) => tab.standing === "other")
  );
}

interface AskedChat {
  readonly chat: RequestedChat;
  readonly question: ChatPlaceQuestion;
}

function chatInTab(opening: ChatOpening): AskedChat | null {
  const { canvasByTabId, tabsById } = useEpicCanvasStore.getState();
  const { tabId } = opening;
  const taskId = tabId === null ? undefined : tabsById[tabId]?.epicId;
  return tabId === null || taskId === undefined
    ? null
    : chatOnCanvas(taskId, canvasByTabId[tabId], opening);
}

/**
 * The chat an open is for, and what is asked of its place. Whose it is: the
 * owner the opener's row names, else the one the task's records name at the
 * address.
 */
function chatOnCanvas(
  taskId: string,
  canvas: EpicCanvasState | undefined,
  opening: RequestedTile & { readonly fresh: boolean },
): AskedChat | null {
  const { node } = opening;
  if (node.type !== "chat") return null;
  const session = getOpenEpicRegistry().peek(taskId);
  const requestedOwner = node.ownerUserId ?? opening.chatOwnerUserId ?? null;
  const ownerUserId =
    opening.chatOwnerFromHostList === true
      ? chatOwnerOnComputer(requestedOwner, node.hostId)
      : (requestedOwner ?? listedChatOwner(taskId, node));
  const chat = { taskId, hostId: node.hostId, chatId: node.id };
  const owned = ownerUserId === null ? null : { ...chat, ownerUserId };
  // Read once, and only where the place depends on it.
  let publication = opening.publication;
  return {
    chat: {
      ...chat,
      ownerUserId,
      get publication() {
        publication ??=
          owned === null ? UNANSWERED_PUBLICATION : readChatPublication(owned);
        return publication;
      },
    },
    question: {
      canvas,
      live: node,
      readingHostId: session?.hostId ?? null,
      fresh: opening.fresh,
      asksCopy: opening.asksCopy === true,
      openTabFirst: opening.openTabFirst === true,
      takesCopysTab: opening.takesCopysTab === true,
      get connected() {
        return owned !== null && canAskChatPublication(owned);
      },
      get canAsk() {
        return opening.publication === undefined && this.connected;
      },
    },
  };
}
