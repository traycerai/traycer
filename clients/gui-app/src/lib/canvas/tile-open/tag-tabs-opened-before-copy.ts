import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import {
  tagRecordedChatTile,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * Gives a tab of the header tab `tabId` that was opened before its chat had a
 * copy in Traycer cloud, and so names no owner, the owner `node` names now.
 * Runs before `node` is opened or takes over a copy's tab: neither would match
 * that tab otherwise, and the chat would hold two.
 */
export function tagTabsOpenedBeforeTheirCopy(
  epicId: string,
  tabId: string,
  node: EpicCanvasTileRef,
): void {
  if (node.type !== "chat" || node.ownerUserId === undefined) return;
  const address = { epicId, chatId: node.id, hostId: node.hostId };
  // An open by address tags the tiles it expects by its own proof.
  if (readChatOpenExpectation(address) !== null) return;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  // Only an untagged chat tile at this address takes the owner.
  for (const instanceId of Object.keys(canvas?.tilesByInstanceId ?? {}))
    tagRecordedChatTile({
      address,
      instanceId,
      ownerUserId: node.ownerUserId,
      publicId: node.publicId,
    });
}
