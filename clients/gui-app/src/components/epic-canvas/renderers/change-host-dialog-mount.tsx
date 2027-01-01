import { useState, useEffect, type ReactNode } from "react";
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

/** A group move outlives its original chat tab, but stays on this task tab. */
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
  const [batch, setBatch] = useState<typeof request>();
  const closed = request !== undefined && !chatOpen && batch !== request;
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
        onBatchStart={() => setBatch(request)}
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
