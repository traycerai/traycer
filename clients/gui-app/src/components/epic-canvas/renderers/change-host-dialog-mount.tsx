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
  const request = useChangeHostDialogStore((state) =>
    state.request?.chat.tabId === tabId ? state.request : null,
  );
  const chatId = request?.chat.chatId ?? null;
  const chatOpen = useEpicCanvasStore((state) =>
    Object.values(state.canvasByTabId[tabId]?.tilesByInstanceId ?? {}).some(
      (tile) => tile !== undefined && isTileOfChat(tile, chatId),
    ),
  );
  const closed = request !== null && !chatOpen;
  useEffect(() => {
    if (closed) closeChangeHost();
  }, [closed]);
  useEffect(
    () => () => {
      const open = useChangeHostDialogStore.getState().request;
      if (open?.chat.tabId === tabId) closeChangeHost();
    },
    [tabId],
  );
  if (request === null || closed) return null;
  return (
    <MobileTileOpenTargetContext value={request.mobileTarget}>
      <ChangeHostDialog
        chat={request.chat}
        name={request.name}
        pickedHostId={request.pickedHostId}
        onClose={closeChangeHost}
      />
    </MobileTileOpenTargetContext>
  );
}

function isTileOfChat(tile: EpicCanvasTileRef, chatId: string | null): boolean {
  return isPublishedChatTileRef(tile)
    ? tile.chatId === chatId
    : tile.type === "chat" && tile.id === chatId;
}
