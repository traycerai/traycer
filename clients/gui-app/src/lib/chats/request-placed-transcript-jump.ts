import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isChatTabTileRef, sameChat } from "@/stores/epics/canvas/types";

export interface TranscriptJumpIdentity {
  readonly chatId: string;
  readonly publicId: string | null | undefined;
}

export interface TranscriptJumpPlacement {
  readonly instanceId: string;
  readonly identity: TranscriptJumpIdentity;
}

export function placedTranscriptJump(
  instanceId: string | null,
  identity: TranscriptJumpIdentity,
): TranscriptJumpPlacement | null {
  return instanceId === null ? null : { instanceId, identity };
}

export function requestPlacedTranscriptJump(
  placement: TranscriptJumpPlacement | null,
  target: ChatTranscriptJumpTarget | null,
): void {
  if (placement === null || target === null) return;
  const { identity, instanceId } = placement;
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openTabOrder.find(
    (id) =>
      canvas.canvasByTabId[id]?.tilesByInstanceId[instanceId] !== undefined,
  );
  if (tabId === undefined) return;
  const placed = canvas.canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  if (placed === undefined || !isChatTabTileRef(placed)) return;
  if (!sameChat(identity, placed)) return;
  useChatTranscriptJumpStore.getState().requestJump({
    tileInstanceId: instanceId,
    chatId: identity.chatId,
    publicId: identity.publicId ?? null,
    target,
  });
}

export function jumpOnPlacement(
  identity: TranscriptJumpIdentity,
  target: ChatTranscriptJumpTarget,
) {
  return (placement: TilePlacement) => {
    if ("instanceId" in placement) {
      requestPlacedTranscriptJump(
        { identity, instanceId: placement.instanceId },
        target,
      );
    }
  };
}
