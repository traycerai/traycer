import type { ReactNode } from "react";
import { SquareSplitHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  selectMobileTile,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * Opens the second pane with the task's list in it, for the person to choose
 * what reads beside this tile. Drawn only while one tile shows and a second
 * would fit.
 */
export function MobileTileSplitButton(props: {
  readonly onSplit: (() => void) | undefined;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Open a second tile"
      data-testid="mobile-tile-split"
      className="shrink-0"
      disabled={props.onSplit === undefined}
      onClick={props.onSplit}
    >
      <SquareSplitHorizontal aria-hidden="true" />
    </Button>
  );
}

/**
 * Back to one tile: the second one leaves the screen. It stays in the task's
 * list unless nobody asked to keep it, which is what the slot's store decides.
 */
export function MobileSecondaryTileClose(props: {
  readonly tabId: string;
}): ReactNode {
  const { tabId } = props;
  const setSecondary = useEpicCanvasStore((s) => s.setMobileSecondaryTile);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Close this side"
      data-testid="mobile-secondary-tile-close"
      className="shrink-0"
      onClick={() => setSecondary(tabId, null)}
    >
      <X aria-hidden="true" />
    </Button>
  );
}

/**
 * Back to one tile from the first tile's side: the second tile becomes the one
 * shown, in the first tile's place. The first stays in the task's list, as the
 * second does when its own side closes. Drawn only while two tiles show.
 */
export function MobilePrimaryTileClose(props: {
  readonly epicId: string;
  readonly tabId: string;
  /** The second tile, which takes the screen. */
  readonly secondary: MobileTileSelection;
}): ReactNode {
  const { epicId, tabId, secondary } = props;
  const navigateNested = useEpicNestedFocusNavigation();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Close this side"
      data-testid="mobile-primary-tile-close"
      className="shrink-0"
      onClick={() => {
        const store = useEpicCanvasStore.getState();
        // The second tile is the shown one before its slot clears, so the
        // clear keeps it: a transient slot is evicted only while it is not
        // what the first tile shows.
        navigateNested(
          epicId,
          tabId,
          () =>
            store.prepareSetActiveTileTabFocusTarget(
              tabId,
              secondary.paneId,
              secondary.ref.instanceId,
            ),
          "user",
        );
        const current = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (
          current &&
          selectMobileTile(current)?.ref.instanceId === secondary.ref.instanceId
        )
          store.setMobileSecondaryTile(tabId, null);
      }}
    >
      <X aria-hidden="true" />
    </Button>
  );
}
