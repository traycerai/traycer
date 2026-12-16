import { v4 as uuidv4 } from "uuid";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import { isOpenEpicChatPendingMove } from "@/lib/canvas/tile-open/open-tile";
import { displayTitle } from "@/lib/display-title";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

/**
 * A terminal tile of a chat confirmed on `hostId` is stale: the agent is a
 * chat now. The canvas keys a tile by id and host whatever its type, so the
 * chat could not open beside it and would focus the terminal. The chat takes
 * each such tile's place in the task's tabs instead
 * (`replacePublishedChatTileInTab`), and the stale tile is not kept for a
 * reopen to bring back. Nothing changes without a chat id or a host, or while
 * the agent is still moving into chats there: that open is refused
 * (`opensPendingMove`), so its terminal tile stays.
 */
export function retireStaleTerminalTiles(
  epicId: string,
  chatId: string | undefined,
  hostId: string | null,
): void {
  if (chatId === undefined || hostId === null) return;
  if (isOpenEpicChatPendingMove(epicId, chatId, hostId)) return;
  const state = useEpicCanvasStore.getState();
  for (const tab of Object.values(state.tabsById)) {
    if (tab === undefined || tab.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    // Replacing a duplicate can dissolve a pane. Visit the original instances
    // once, including any terminal sharing its identity with an open chat.
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type !== "terminal" ||
          tile.id !== chatId ||
          tile.hostId !== hostId
        )
          continue;
        state.replacePublishedChatTileInTab(
          tab.tabId,
          pane.id,
          instanceId,
          makeOpenableNodeRef({
            id: chatId,
            instanceId: uuidv4(),
            type: "chat",
            name: displayTitle("", chatTitleKindForTask(epicId, chatId)),
            hostId,
          }),
        );
      }
    }
  }
}
