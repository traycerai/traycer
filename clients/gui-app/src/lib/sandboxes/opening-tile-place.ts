import { afterChatTileComposing } from "@/components/chat/composer/composer-composition";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  readOpeningSend,
  type OpeningSend,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";

export interface OpeningTilePlace {
  readonly epicId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}

/**
 * Runs `then` once no word is being composed in the box of the chat's opening
 * tile. Whatever takes that box away waits here, in the order it asked.
 */
export function afterOpeningComposed(chatId: string, then: () => void): void {
  const opening = readOpeningSend(chatId);
  if (opening === null) then();
  else afterChatTileComposing(opening.instanceId, then);
}

/** Where the opening's tile is, in whichever tab it was moved to. */
export function openingTilePlace(
  opening: Pick<OpeningSend, "epicId" | "instanceId">,
): (OpeningTilePlace & { readonly name: string }) | null {
  const { epicId, instanceId } = opening;
  const { canvasByTabId } = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasByTabId)) {
    const tile = canvas?.tilesByInstanceId[instanceId];
    if (canvas === undefined || tile === undefined) continue;
    const pane = collectPanes(canvas.root).find(({ tabInstanceIds }) =>
      tabInstanceIds.includes(instanceId),
    );
    if (pane !== undefined)
      return { epicId, tabId, paneId: pane.id, instanceId, name: tile.name };
  }
  return null;
}

/**
 * Whether a box for the task's next bot is still open: the dialog, or an ended
 * chat's tile. A closed task tab keeps its tiles for a return, out of sight.
 */
export function newBotBoxOpen(epicId: string): boolean {
  const { request } = useNewConversationModalOpenStore.getState();
  if (request?.epicId === epicId) return true;
  const { openTabOrder } = useEpicCanvasStore.getState();
  return Object.values(useOpeningSendStore.getState().byChatId).some(
    (opening) => {
      if (opening.epicId !== epicId || !endedAsNewBotBox(opening)) return false;
      const place = openingTilePlace(opening);
      return place !== null && openTabOrder.includes(place.tabId);
    },
  );
}

/** Whether the opening's tile is a box for the task's next bot by now. */
export function endedAsNewBotBox({
  ended,
}: Pick<OpeningSend, "ended">): boolean {
  return ended !== null && ended !== "returning";
}

/** Puts another chat, on its way or on its computer, where the opening tile stood. */
export function replaceOpeningTile(
  place: OpeningTilePlace & { readonly name: string },
  chat: {
    readonly type: "chat" | "chat-opening";
    readonly id: string;
    readonly instanceId: string;
    readonly hostId: string;
  },
): void {
  useEpicCanvasStore
    .getState()
    .replacePublishedChatTileInTab(
      place.tabId,
      place.paneId,
      place.instanceId,
      { ...chat, name: place.name },
    );
}

/** Closes an opening tile that has nothing left to draw, and the Back entries that lead to it. */
export function retireOpeningTile(place: OpeningTilePlace): void {
  const { epicId, tabId, paneId, instanceId } = place;
  const close = (): NestedFocusTarget | null =>
    useEpicCanvasStore
      .getState()
      .prepareCloseCanvasTabFocusTarget(tabId, paneId, instanceId);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) close();
  else navigate(epicId, tabId, close, { retiredTileInstanceId: instanceId });
}

/** Brings the opening tile to the front of its tab. */
export function showOpeningTile(place: OpeningTilePlace): void {
  const { epicId, tabId, paneId, instanceId } = place;
  const show = (): NestedFocusTarget | null =>
    useEpicCanvasStore
      .getState()
      .prepareSetActiveTileTabFocusTarget(tabId, paneId, instanceId);
  const navigate = readNestedFocusNavigation();
  if (navigate === null) show();
  else navigate(epicId, tabId, show, "user");
}
