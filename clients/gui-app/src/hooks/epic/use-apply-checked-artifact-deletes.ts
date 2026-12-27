import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { getCurrentNestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { EMPTY_CANVAS } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * Applies only the roots the serving index confirmed deleted. The stream
 * supplies removal of descendants and updates the selection and levels.
 * Saved previews are reconciled when an opened task supplies deletion evidence.
 */
export function useApplyCheckedArtifactDeletes(epicId: string, tabId: string) {
  const navigateNested = useEpicNestedFocusNavigation();
  return (artifactIds: readonly string[]): void => {
    if (artifactIds.length === 0) return;
    const deleted = new Set(artifactIds);
    const matches = (tile: EpicCanvasTileRef): boolean =>
      isEpicArtifactKind(tile.type) && deleted.has(tile.id);
    const { canvasByTabId, prepareCloseCanvasTabFocusTarget } =
      useEpicCanvasStore.getState();
    const canvas = canvasByTabId[tabId];
    if (canvas === undefined) return;
    const tiles = collectPanes(canvas.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((instanceId) => {
        const tile = canvas.tilesByInstanceId[instanceId];
        return tile !== undefined && matches(tile)
          ? [{ paneId: pane.id, instanceId }]
          : [];
      }),
    );
    if (tiles.length === 0) return;
    navigateNested(
      epicId,
      tabId,
      () => {
        for (const tile of tiles) {
          prepareCloseCanvasTabFocusTarget(tabId, tile.paneId, tile.instanceId);
        }
        return getCurrentNestedFocusTarget(
          useEpicCanvasStore.getState().canvasByTabId[tabId] ?? EMPTY_CANVAS,
        );
      },
      "user",
    );
  };
}
