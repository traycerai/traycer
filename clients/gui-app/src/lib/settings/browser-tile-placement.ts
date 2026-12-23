import type {
  BrowserTilePlacement,
  TilePlacementSettings,
} from "@/stores/settings/settings-store";

export const BROWSER_TILE_PLACEMENT_LABELS: Readonly<
  Record<BrowserTilePlacement, string>
> = {
  tab: "In this pane",
  split: "In a new split",
  pip: "Picture in picture",
};

/** Where a browser tab lands now: its own choice, or the one for every tile. */
export function effectiveBrowserPlacement(
  placement: TilePlacementSettings,
): BrowserTilePlacement {
  return placement.default === "per-category"
    ? placement.browser
    : placement.default;
}

/** A narrow window draws one tile, so where a new one goes is not a choice. */
export const SINGLE_TILE_VIEWPORT_NOTE =
  "Narrow windows show one tile at a time, so everything opens in this pane.";
