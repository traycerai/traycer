import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

export interface OpenChat {
  readonly id: string;
  readonly epicId: string;
  readonly tabId: string;
  readonly name: string;
  readonly look: ChatAppearance;
}

const SHOWN = 2;
/** What a chat is called until its first message names it. */
const UNNAMED: readonly string[] = [
  displayTitle("", "chat"),
  DEFAULT_EPIC_NODE_NAMES.chat,
  // The same two in version 1.
  "Untitled chat",
  "New chat",
];

/** The first chats open in this window's tabs, as the bots they are now. */
export function openChats(): readonly OpenChat[] {
  const { openTabOrder, tabsById, canvasByTabId } =
    useEpicCanvasStore.getState();
  const chats = new Map<string, OpenChat>();
  for (const tabId of openTabOrder) {
    const epicId = tabsById[tabId]?.epicId;
    if (epicId === undefined) continue;
    const tiles = canvasByTabId[tabId]?.tilesByInstanceId ?? {};
    for (const tile of Object.values(tiles)) {
      if (tile?.type !== "chat") continue;
      const name = displayTitle(tile.name, "chat");
      if (UNNAMED.includes(name)) continue;
      chats.set(tile.id, {
        id: tile.id,
        epicId,
        tabId,
        name,
        look: savedChatAppearance(tile.id, null),
      });
      if (chats.size === SHOWN) return Array.from(chats.values());
    }
  }
  return Array.from(chats.values());
}
