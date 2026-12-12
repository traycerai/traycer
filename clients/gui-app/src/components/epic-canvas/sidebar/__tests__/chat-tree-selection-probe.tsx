import type { RefObject } from "react";
import { useSidebarBulkSelection } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";

/**
 * The fixture's own buttons around the tree, held by reference: finding one by
 * role would compute the accessible name of every row button in the tree.
 */
export interface FixtureButtons {
  readonly enterSelectionMode: RefObject<HTMLButtonElement | null>;
  readonly selectEveryRow: RefObject<HTMLButtonElement | null>;
  readonly beforeTree: RefObject<HTMLButtonElement | null>;
  readonly afterTree: RefObject<HTMLButtonElement | null>;
}

/** The panel's bulk selection, driven and read from outside the tree. */
export function SelectionProbe({
  enterSelectionModeRef,
  selectEveryRowRef,
}: {
  readonly enterSelectionModeRef: FixtureButtons["enterSelectionMode"];
  readonly selectEveryRowRef: FixtureButtons["selectEveryRow"];
}) {
  const selection = useSidebarBulkSelection();
  return (
    <div>
      <button
        ref={enterSelectionModeRef}
        type="button"
        onClick={selection.enterSelectionMode}
      >
        Enter selection mode
      </button>
      <button
        ref={selectEveryRowRef}
        type="button"
        onClick={selection.selectAllVisible}
      >
        Select every row
      </button>
      <output data-testid="selected-count">{selection.selectedCount}</output>
    </div>
  );
}
