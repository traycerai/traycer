import { useEffect, type ReactNode } from "react";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  closeChangeHost,
  useChangeHostDialogStore,
} from "@/stores/chats/change-host-dialog-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { ChangeHostDialog } from "./change-host-dialog";

/** Draws the Change host dialog of this task tab's chat while the chat has a tab. */
export function ChangeHostDialogMount(props: {
  readonly tabId: string;
}): ReactNode {
  const { tabId } = props;
  const request = useChangeHostDialogStore((state) => state.byTabId[tabId]);
  const chatId = request?.chat.chatId ?? null;
  const chatOpen = useEpicCanvasStore((state) =>
    Object.values(state.canvasByTabId[tabId]?.tilesByInstanceId ?? {}).some(
      (tile) => tile !== undefined && isTileOfChat(tile, chatId),
    ),
  );
  const closed = request !== undefined && !chatOpen;
  useEffect(() => {
    if (closed) closeChangeHost(tabId);
  }, [closed, tabId]);
  useEffect(() => () => closeChangeHost(tabId), [tabId]);
  if (request === undefined || closed) return null;
  const { epicId, sourceHostId } = request.chat;
  return (
    <MobileTileOpenTargetContext value={request.mobileTarget}>
      <ChangeHostDialog
        key={JSON.stringify([tabId, epicId, chatId, sourceHostId])}
        chat={request.chat}
        name={request.name}
        pickedHostId={request.pickedHostId}
        onClose={() => closeChangeHost(tabId)}
      />
    </MobileTileOpenTargetContext>
  );
}

function isTileOfChat(tile: EpicCanvasTileRef, chatId: string | null): boolean {
  return isPublishedChatTileRef(tile)
    ? tile.chatId === chatId
    : tile.type === "chat" && tile.id === chatId;
}
