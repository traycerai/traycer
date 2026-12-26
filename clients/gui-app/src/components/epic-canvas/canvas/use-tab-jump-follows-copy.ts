import { useEffect, useMemo } from "react";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
  type ChatJumpTile,
} from "@/stores/chats/chat-transcript-jump-store";
import type {
  EpicCanvasTileRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";

/**
 * Hands a jump parked for a chat's tab to the copy the tab shows in place of
 * the chat. The copy is a tile of its own, read from another host, so it would
 * never see the jump, and the tab would make it whenever its host came back.
 *
 * A jump the copy has not made when it goes returns to the tab, whose next
 * reader takes it: the chat itself, or the copy again under a new instance.
 */
export function useTabJumpFollowsCopy(
  tab: EpicCanvasTileRef,
  copy: PublishedChatTileRef,
): void {
  const { chatId } = copy;
  const tabTile = useMemo<ChatJumpTile>(
    () => ({ hostId: tab.hostId, chatId, tileInstanceId: tab.instanceId }),
    [chatId, tab.hostId, tab.instanceId],
  );
  const copyTile = useMemo<ChatJumpTile>(
    () => ({ hostId: copy.hostId, chatId, tileInstanceId: copy.instanceId }),
    [chatId, copy.hostId, copy.instanceId],
  );
  const moveTileJump = useChatTranscriptJumpStore((s) => s.moveTileJump);
  const isWaiting = useChatTranscriptJumpStore(
    (s) =>
      s.requestsByChatId[chatTranscriptJumpKey(tabTile.hostId, chatId)]
        ?.tileInstanceId === tabTile.tileInstanceId,
  );
  useEffect(() => {
    if (isWaiting) moveTileJump(tabTile, copyTile);
  }, [copyTile, isWaiting, moveTileJump, tabTile]);
  useEffect(
    () => () => moveTileJump(copyTile, tabTile),
    [copyTile, moveTileJump, tabTile],
  );
}
