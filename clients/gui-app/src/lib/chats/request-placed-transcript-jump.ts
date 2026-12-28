import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-tab-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isChatTabTileRef,
  sameChat,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

export interface TranscriptJumpPlacement {
  readonly instanceId: string;
  readonly node: EpicCanvasTileRef;
}

export function requestPlacedTranscriptJump(
  placement: TranscriptJumpPlacement | null,
  target: ChatTranscriptJumpTarget | null,
): void {
  if (placement === null || target === null) return;
  const { node: source, instanceId } = placement;
  if (!isChatTabTileRef(source)) return;
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openTabOrder.find(
    (id) =>
      canvas.canvasByTabId[id]?.tilesByInstanceId[instanceId] !== undefined,
  );
  if (tabId === undefined) return;
  const placed = canvas.canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  if (placed === undefined || !isChatTabTileRef(placed)) return;
  const chatId = source.type === "published-chat" ? source.chatId : source.id;
  if (!sameChat({ chatId, publicId: source.publicId }, placed)) return;
  useChatTranscriptJumpStore.getState().requestJump({
    tileInstanceId: instanceId,
    chatId,
    publicId: source.publicId ?? null,
    target,
  });
}

export function jumpOnPlacement(
  node: EpicCanvasTileRef,
  target: ChatTranscriptJumpTarget | null,
) {
  return (placement: TilePlacement) => {
    if ("instanceId" in placement) {
      requestPlacedTranscriptJump(
        { node, instanceId: placement.instanceId },
        target,
      );
    }
  };
}
