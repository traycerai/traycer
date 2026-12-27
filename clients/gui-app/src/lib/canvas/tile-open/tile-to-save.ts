import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import { withKnownChatTilePublicId } from "@/lib/chats/chat-open-tile-ref";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";

/**
 * `tile` as it goes on the canvas of a tab of `taskId`, which this device
 * keeps. Includes the chat's held public ID so the reducer can match it. A chat that is drawn ahead of its task's own list goes there as an
 * untitled one, whoever opens it: what it is called is not confirmed yet. Its
 * tab shows the title all the same, and takes it over once the list has it.
 */
export function tileToSave(
  taskId: string,
  node: EpicCanvasTileRef,
  checkedOwner: string | undefined,
): EpicCanvasTileRef {
  const tile = withKnownChatTilePublicId(taskId, node, checkedOwner, undefined);
  const isCopy = isPublishedChatTileRef(tile);
  if (!isCopy && tile.type !== "chat") return tile;
  const chatId = isCopy ? tile.chatId : tile.id;
  const task = getOpenEpicRegistry().peek(taskId)?.store.getState();
  if (task === undefined || Object.hasOwn(task.chats.byId, chatId)) return tile;
  const drawn = taskAsDrawn(task);
  return Object.hasOwn(drawn.chats.byId, chatId)
    ? { ...tile, name: displayTitle("", chatTitleKindIn(drawn, chatId)) }
    : tile;
}
