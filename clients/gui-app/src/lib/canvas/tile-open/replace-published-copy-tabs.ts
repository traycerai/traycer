import {
  chatPlaceNow,
  giveCopysTab,
} from "@/lib/canvas/tile-open/chat-open-gate";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * Closes the published copies a saved layout holds beside the chat's own tab
 * in the header tab `tabId`. Nothing opens on a restore, and a copy that is
 * not the selected tab never renders to convert itself.
 *
 * Only a chat that names its owner counts: it reads its copy in Traycer cloud
 * itself, where one that names none may have nothing else to show.
 */
export function closeCopiesBesideTheirChat(tabId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return;
  for (const tile of Object.values(canvas.tilesByInstanceId)) {
    if (tile?.type !== "chat" || tile.ownerUserId === undefined) continue;
    const placement = chatPlaceNow({
      node: tile,
      chatOwnerUserId: tile.ownerUserId,
      tabId,
      fresh: false,
    });
    if (placement?.kind !== "open") continue;
    for (const replacement of placement.takes) giveCopysTab(tabId, replacement);
  }
}
