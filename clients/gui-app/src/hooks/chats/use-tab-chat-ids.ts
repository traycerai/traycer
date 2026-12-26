import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * The chats of the task's tabs: those of the open tabs, on any computer, and
 * those of the closed tabs that can come back, so that one whose chat is gone
 * is known before it would be shown. An id two tabs name comes twice.
 */
export function useTabChatIds(epicId: string): readonly string[] {
  const onCanvas = useEpicCanvasStore(
    useShallow((state) => canvasChatIds(state, epicId)),
  );
  const inRecovery = useTabRecoveryHistory(
    useShallow(({ entries }) =>
      chatIdsOf(
        entries.flatMap(({ items }) =>
          items.flatMap((item) =>
            item.kind === "epic" && item.tab.epicId === epicId
              ? Object.values(item.canvas.tilesByInstanceId)
              : [],
          ),
        ),
      ),
    ),
  );
  return useMemo(() => [...onCanvas, ...inRecovery], [onCanvas, inRecovery]);
}

/** The chats of the task's open tiles, and of those Back or Forward reopens. */
function canvasChatIds(
  state: EpicCanvasStore,
  epicId: string,
): readonly string[] {
  const tabIds = Object.keys(state.tabsById).filter(
    (tabId) => state.tabsById[tabId]?.epicId === epicId,
  );
  return chatIdsOf(
    tabIds.flatMap((tabId) => [
      ...Object.values(state.canvasByTabId[tabId]?.tilesByInstanceId ?? {}),
      ...Object.values(state.closedTilePayloadsByTabId[tabId] ?? {}).flatMap(
        (closed) =>
          closed === undefined || closed.pendingCreate ? [] : [closed.node],
      ),
    ]),
  );
}

function chatIdsOf(
  tiles: ReadonlyArray<EpicCanvasTileRef | undefined>,
): readonly string[] {
  return tiles.flatMap((tile) => (tile?.type === "chat" ? [tile.id] : []));
}
