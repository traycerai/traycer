import { v4 as uuidv4 } from "uuid";
import { afterChatTileComposing } from "@/components/chat/composer/composer-composition";
import { handOverComposerFocus } from "@/lib/composer/composer-focus-handover";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { addTypedToChatDraft } from "@/stores/home/pending-task-stores";
import {
  dropOpeningSend,
  readOpeningSend,
  useOpeningSendStore,
  type OpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import {
  readPendingSandboxSend,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * Runs `then` once no word is being composed in the box of the chat's opening
 * tile. Whatever takes that box away waits here, in the order it asked.
 */
export function afterOpeningComposed(chatId: string, then: () => void): void {
  const opening = readOpeningSend(chatId);
  if (opening === null) then();
  else afterChatTileComposing(opening.instanceId, then);
}

/**
 * The first message was taken by `chat`'s computer: what was typed meanwhile
 * becomes the chat's draft, whether or not the opening tile is still open,
 * and the chat's own tile takes the opening tile's place. Nothing for a chat
 * this window holds no opening of, or has delivered.
 */
export function deliverOpeningSend(chat: {
  readonly chatId: string;
  readonly hostId: string;
  readonly userId: string | null;
}): void {
  const { chatId, hostId, userId } = chat;
  const opening = readOpeningSend(chatId);
  if (opening === null) return;
  if (opening.typed !== null)
    addTypedToChatDraft(
      { epicId: opening.epicId, chatId, hostId, userId },
      opening.typed,
      opening.selection,
    );
  handOverComposerFocus(chatId);
  const tile = openingTilePlace(opening);
  if (tile !== null)
    useEpicCanvasStore
      .getState()
      .replacePublishedChatTileInTab(
        tile.tabId,
        tile.paneId,
        opening.instanceId,
        {
          type: "chat",
          id: chatId,
          instanceId: uuidv4(),
          name: tile.name,
          hostId,
        },
      );
  dropOpeningSend(chatId);
}

/**
 * Follows each opening's held send, whichever window drives it: one that was
 * delivered hands its opening over to the chat, and one that ended with no
 * chat takes the opening and its tile with it. An opening is recorded once its
 * send is held.
 */
export function followOpeningSends(): () => void {
  settleOpeningSends();
  return usePendingSandboxSendStore.subscribe(settleOpeningSends);
}

function settleOpeningSends(): void {
  const openings = Object.entries(useOpeningSendStore.getState().byChatId);
  for (const [chatId, { sendId }] of openings) {
    const seen = readPendingSandboxSend(sendId);
    if (seen !== null && seen.delivery === null) continue;
    afterOpeningComposed(chatId, () => {
      // It can move on while a word is composed; one delivered and forgotten
      // since was still delivered.
      const send = readPendingSandboxSend(sendId) ?? seen;
      if (send === null) endOpeningSend(chatId);
      else if (send.delivery !== null)
        deliverOpeningSend({
          chatId,
          hostId: send.delivery.hostId,
          userId: send.userId,
        });
    });
  }
}

function endOpeningSend(chatId: string): void {
  const opening = readOpeningSend(chatId);
  if (opening === null) return;
  const { epicId, instanceId } = opening;
  const tile = openingTilePlace(opening);
  if (tile !== null)
    retireOpeningTile({
      epicId,
      tabId: tile.tabId,
      paneId: tile.paneId,
      instanceId,
    });
  dropOpeningSend(chatId);
}

/** Closes an opening tile that has nothing left to draw, and the Back entries that lead to it. */
export function retireOpeningTile(tile: {
  readonly epicId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}): void {
  const { epicId, tabId, paneId, instanceId } = tile;
  const close = (): NestedFocusTarget | null =>
    useEpicCanvasStore
      .getState()
      .prepareCloseCanvasTabFocusTarget(tabId, paneId, instanceId);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) close();
  else navigate(epicId, tabId, close, { retiredTileInstanceId: instanceId });
}

/** Where the opening's tile is, in whichever tab it was moved to. */
function openingTilePlace(opening: OpeningSend): {
  readonly tabId: string;
  readonly paneId: string;
  readonly name: string;
} | null {
  const { instanceId } = opening;
  const { canvasByTabId } = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasByTabId)) {
    const tile = canvas?.tilesByInstanceId[instanceId];
    if (canvas === undefined || tile === undefined) continue;
    const pane = collectPanes(canvas.root).find(({ tabInstanceIds }) =>
      tabInstanceIds.includes(instanceId),
    );
    if (pane !== undefined) return { tabId, paneId: pane.id, name: tile.name };
  }
  return null;
}
