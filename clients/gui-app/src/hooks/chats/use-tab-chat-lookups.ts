import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { ensureChatsHeld } from "@/lib/chats/ensure-chats-held";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { tabTiles } from "@/stores/epics/canvas/tile-modal";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * Has the chats of the task's tabs read by id while this is mounted: those of
 * the open tabs, and those of the closed tabs that can come back, so that one
 * whose chat is gone is known before it would be shown. Only the task's own
 * computer is asked, which cannot say of a tab bound to another.
 */
export function useTabChatLookups(epicId: string): void {
  const handle = useMaybeOpenEpicHandle();
  const hostId = handle?.hostId ?? null;
  const onCanvas = useEpicCanvasStore(
    useShallow((state) => canvasChatIds(state, epicId, hostId)),
  );
  const inRecovery = useTabRecoveryHistory(
    useShallow(({ entries }) =>
      chatIdsOn(
        entries.flatMap(({ items }) =>
          items.flatMap((item) =>
            item.kind === "epic" && item.tab.epicId === epicId
              ? Object.values(item.canvas.tilesByInstanceId)
              : [],
          ),
        ),
        hostId,
      ),
    ),
  );
  const pendingCreates = useEpicCanvasStore(
    (state) => state.pendingCreateArtifactIds,
  );
  useEffect(() => {
    if (handle === null) return;
    return ensureChatsHeld(
      handle,
      [...onCanvas, ...inRecovery].filter((id) => !pendingCreates.has(id)),
      handle.hostId,
    );
  }, [handle, onCanvas, inRecovery, pendingCreates]);
}

/** The chats of the task's open tiles, and of those Back or Forward reopens. */
function canvasChatIds(
  state: EpicCanvasStore,
  epicId: string,
  hostId: string | null,
): readonly string[] {
  const tabIds = Object.keys(state.tabsById).filter(
    (tabId) => state.tabsById[tabId]?.epicId === epicId,
  );
  return chatIdsOn(
    tabIds.flatMap((tabId) => [
      ...tabTiles(state, tabId),
      ...Object.values(state.closedTilePayloadsByTabId[tabId] ?? {}).flatMap(
        (closed) =>
          closed === undefined || closed.pendingCreate ? [] : [closed.node],
      ),
    ]),
    hostId,
  );
}

function chatIdsOn(
  tiles: ReadonlyArray<EpicCanvasTileRef | undefined>,
  hostId: string | null,
): readonly string[] {
  return tiles.flatMap((tile) =>
    tile?.type === "chat" && tile.hostId === hostId ? [tile.id] : [],
  );
}
