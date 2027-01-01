import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * Closes the tabs for roots the serving computer confirmed deleted. The stream
 * supplies removal of descendants and updates the selection and levels.
 * Saved previews are reconciled when an opened task supplies deletion evidence.
 */
export function useApplyArtifactDeletes(epicId: string, tabId: string) {
  const navigateNested = useEpicNestedFocusNavigation();
  return (
    artifactIds: readonly string[],
    ownsOpenTile: ((instanceId: string) => boolean) | null,
  ): void => {
    if (artifactIds.length === 0) return;
    const deleted = new Set(artifactIds);
    const matches = (tile: EpicCanvasTileRef): boolean =>
      isEpicArtifactKind(tile.type) &&
      deleted.has(tile.id) &&
      (ownsOpenTile === null || ownsOpenTile(tile.instanceId));
    const { canvasByTabId, prepareCloseCanvasTabsFocusTarget } =
      useEpicCanvasStore.getState();
    const canvas = canvasByTabId[tabId];
    if (canvas === undefined) return;
    const tiles = collectPanes(canvas.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((instanceId) => {
        const tile = canvas.tilesByInstanceId[instanceId];
        return tile !== undefined && matches(tile) ? [instanceId] : [];
      }),
    );
    if (tiles.length === 0) return;
    navigateNested(
      epicId,
      tabId,
      () => prepareCloseCanvasTabsFocusTarget(tabId, tiles),
      "user",
    );
  };
}
