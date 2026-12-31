import { useShallow } from "zustand/react/shallow";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useOpeningSendStore } from "@/stores/sandboxes/opening-send-store";

/**
 * The held sends whose opening tile is in the tab, in any pane and whatever
 * tile is in front of it. Not a tile another tab holds, and not one that
 * draws nothing because it is no send's own.
 */
export function useTabOpeningSendIds(tabId: string): readonly string[] {
  // Not the whole records: each key typed in an opening's box changes one.
  const instanceIds = useOpeningSendStore(
    useShallow((state) =>
      Object.values(state.byChatId).map(({ instanceId }) => instanceId),
    ),
  );
  const inTab = useEpicCanvasStore(
    useShallow((state) => {
      const tiles = state.canvasByTabId[tabId]?.tilesByInstanceId;
      return tiles === undefined
        ? []
        : instanceIds.filter((instanceId) => Object.hasOwn(tiles, instanceId));
    }),
  );
  return useOpeningSendStore(
    useShallow((state) =>
      Object.values(state.byChatId)
        .filter(({ instanceId }) => inTab.includes(instanceId))
        .map(({ sendId }) => sendId),
    ),
  );
}

/**
 * The chat whose start ended and whose tile in the tab draws the task's New
 * bot box; `null` where the box is the dialog's.
 */
export function useEndedChatInTab(
  epicId: string,
  tabId: string,
): string | null {
  const instanceIds = useOpeningSendStore(
    useShallow((state) =>
      Object.values(state.byChatId)
        .filter(
          (opening) =>
            opening.epicId === epicId &&
            opening.ended !== null &&
            opening.ended !== "returning",
        )
        .map(({ instanceId }) => instanceId),
    ),
  );
  return useEpicCanvasStore((state) => {
    const tiles = state.canvasByTabId[tabId]?.tilesByInstanceId ?? {};
    const shown = instanceIds.find((id) => Object.hasOwn(tiles, id));
    return shown === undefined ? null : (tiles[shown]?.id ?? null);
  });
}
