import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { getCurrentNestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { pruneRecoveryTiles } from "@/lib/tab-recovery/history";
import { EMPTY_CANVAS } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

function discardDeletedPreviews(
  epicId: string,
  matches: (tile: EpicCanvasTileRef) => boolean,
): void {
  const { tabsById, closedTilePayloadsByTabId, discardClosedTilePayload } =
    useEpicCanvasStore.getState();
  for (const [tabId, payloads] of Object.entries(closedTilePayloadsByTabId)) {
    if (tabsById[tabId]?.epicId !== epicId || payloads === undefined) continue;
    for (const [instanceId, payload] of Object.entries(payloads)) {
      if (payload !== undefined && matches(payload.node)) {
        discardClosedTilePayload(tabId, instanceId);
      }
    }
  }
}

/**
 * Applies only the roots the serving index confirmed deleted. The stream
 * supplies removal of descendants and updates the selection and levels.
 */
export function useApplyCheckedArtifactDeletes(epicId: string, tabId: string) {
  const navigateNested = useEpicNestedFocusNavigation();
  return (artifactIds: readonly string[]): void => {
    if (artifactIds.length === 0) return;
    const deleted = new Set(artifactIds);
    const matches = (tile: EpicCanvasTileRef): boolean =>
      isEpicArtifactKind(tile.type) && deleted.has(tile.id);
    pruneRecoveryTiles(
      (tile, ownerEpicId) => ownerEpicId === epicId && matches(tile),
    );
    discardDeletedPreviews(epicId, matches);
    const {
      canvasByTabId,
      prepareCloseCanvasTabFocusTarget,
      discardClosedTilePayload,
    } = useEpicCanvasStore.getState();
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
          discardClosedTilePayload(tabId, tile.instanceId);
        }
        return getCurrentNestedFocusTarget(
          useEpicCanvasStore.getState().canvasByTabId[tabId] ?? EMPTY_CANVAS,
        );
      },
      "user",
    );
  };
}
