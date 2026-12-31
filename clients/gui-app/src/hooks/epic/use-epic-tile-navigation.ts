import { use, useCallback, useMemo } from "react";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  MANUAL_TILE_OPEN,
  openTileReportingPlacement,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import type { PlacedFocusTarget } from "@/stores/epics/canvas/store";

export interface EpicTileNavigation {
  /**
   * Resolve placement from the intent, settings, canvas and viewport, then
   * commit through nested focus. Return null when no focus was committed
   * (background open, PiP or no-op).
   *
   * Callers must supply provenance. Claiming user action can retire a
   * pending route request. Either foreground or background placement
   * can come from a gesture or an automatic open.
   */
  readonly openTile: (
    intent: TileOpenIntent,
    provenance: NestedFocusProvenance,
  ) => NestedFocusTarget | null;
  /**
   * {@link openTile}, also returning the placement the canvas decided: the
   * instance the open created, under the id it landed with, or the tile
   * already open that it resolved to.
   */
  readonly openTileReportingPlacement: (
    intent: TileOpenIntent,
    provenance: NestedFocusProvenance,
  ) => PlacedFocusTarget;
}

export function useEpicTileNavigation(): EpicTileNavigation {
  const navigateNested = useEpicNestedFocusNavigation();
  const mobileTarget = use(MobileTileOpenTargetContext);

  const openTile = useCallback(
    (
      intent: TileOpenIntent,
      provenance: NestedFocusProvenance,
    ): NestedFocusTarget | null =>
      openTileWithNavigation(intent, navigateNested, {
        ...MANUAL_TILE_OPEN,
        provenance,
        mobileTarget,
      }),
    [mobileTarget, navigateNested],
  );

  const openTileReportingPlacementForHook = useCallback(
    (
      intent: TileOpenIntent,
      provenance: NestedFocusProvenance,
    ): PlacedFocusTarget =>
      openTileReportingPlacement(intent, navigateNested, {
        ...MANUAL_TILE_OPEN,
        provenance,
        mobileTarget,
      }),
    [mobileTarget, navigateNested],
  );

  return useMemo(
    () => ({
      openTile,
      openTileReportingPlacement: openTileReportingPlacementForHook,
    }),
    [openTile, openTileReportingPlacementForHook],
  );
}
