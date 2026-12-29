import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { TabActivationIntent } from "@/lib/tab-navigation";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { PlacedFocusTarget } from "@/stores/epics/canvas/store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

export function postedJumpForChat(chatId: string, hostId: string) {
  const canvas = useEpicCanvasStore.getState();
  const requests = useChatTranscriptJumpStore.getState().requestsByTileId;
  const matching = Object.values(requests).filter((jump) => {
    if (jump === undefined || jump.chatId !== chatId) return false;
    return canvas.openTabOrder.some(
      (tabId) =>
        canvas.canvasByTabId[tabId]?.tilesByInstanceId[jump.tileInstanceId]
          ?.hostId === hostId,
    );
  });
  if (matching.length > 1)
    throw new Error(
      `More than one occurrence received a jump for ${chatId} on ${hostId}`,
    );
  return matching[0];
}

/** A navigation double that still commits through the canvas reducer. */
export function placeFixtureTile(intent: TileOpenIntent): PlacedFocusTarget {
  const canvas = useEpicCanvasStore.getState();
  const tabId =
    "tabId" in intent.target
      ? intent.target.tabId
      : canvas.resolveTargetTabForEpic(intent.target.epicId, undefined);
  return { target: null, placement: canvas.openTileInTab(tabId, intent.node) };
}

export function activateFixtureTile(
  _navigate: unknown,
  intent: TabActivationIntent,
): boolean {
  if (intent.kind !== "open-epic" || intent.preparation?.kind !== "open-tile")
    return false;
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.resolveTargetTabForEpic(intent.epicId, undefined);
  const placement = canvas.openTileInTab(tabId, intent.preparation.node);
  intent.preparation.onPlacement?.(placement);
  return "instanceId" in placement;
}

export function placeFixtureChat(
  taskId: string,
  chatId: string,
  hostId: string,
) {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.resolveTargetTabForEpic(taskId, undefined);
  const node: EpicCanvasTileRef = {
    type: "chat",
    id: chatId,
    instanceId: taskId + ":" + hostId + ":" + chatId,
    name: chatId,
    hostId,
  };
  const placement = canvas.openTileInTab(tabId, node);
  return "instanceId" in placement
    ? { instanceId: placement.instanceId, identity: { chatId, publicId: null } }
    : null;
}
