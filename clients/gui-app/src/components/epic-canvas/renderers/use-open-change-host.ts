import { use, useCallback } from "react";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  openChangeHost,
  type ChangeHostRequest,
} from "@/stores/chats/change-host-dialog-store";

export function useOpenChangeHost(): (
  request: Omit<ChangeHostRequest, "mobileTarget">,
) => void {
  const mobileTarget = use(MobileTileOpenTargetContext);
  const instanceId = use(TileMinimapContext);
  return useCallback(
    (request) => {
      const { chat } = request;
      const tile =
        instanceId === null
          ? undefined
          : useEpicCanvasStore.getState().canvasByTabId[chat.tabId]
              ?.tilesByInstanceId[instanceId];
      openChangeHost({
        ...request,
        mobileTarget,
        chat: {
          ...chat,
          sourceTileInstanceId: instanceId ?? undefined,
          publicId:
            tile?.type === "chat" &&
            tile.id === chat.chatId &&
            tile.hostId === chat.sourceHostId
              ? (tile.publicId ?? chat.publicId)
              : chat.publicId,
        },
      });
    },
    [instanceId, mobileTarget],
  );
}
