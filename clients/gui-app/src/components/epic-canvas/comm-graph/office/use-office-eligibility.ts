/**
 * Whether this office is allowed to DO anything.
 *
 * A mounted office can be hidden in a background epic tab or a cached
 * unselected pane tab, scrolled out of the canvas, or in a hidden document
 * or minimised window.
 *
 * One boolean composes all four, and it gates everything the office costs:
 * the first plan, `scene.sync`, `tick`, the draw and the static layer.
 *
 * A VISIBLE BUT UNFOCUSED SPLIT PANE STAYS ELIGIBLE. "Only the view in focus
 * renders" is read as "on screen": both halves of a split are on screen, and
 * freezing the one you are not typing in reads as a hang rather than as a
 * saving.
 */
import { useEffect, useState } from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

export interface OfficeEligibilityInput {
  /** The canvas element's own intersection state, from its observer. */
  readonly intersecting: boolean;
}

/**
 * Window on-screen bit, live. A minimised desktop window and a background
 * browser tab both arrive here through `document-visibility.ts` - Page
 * Visibility alone stays `"visible"` on desktop.
 */
function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(isDocumentVisible);
  useEffect(() => {
    const apply = (): void => setVisible(isDocumentVisible());
    apply();
    return subscribeDocumentVisibility(apply);
  }, []);
  return visible;
}

export function useOfficeEligibility(input: OfficeEligibilityInput): {
  readonly eligible: boolean;
} {
  const paneVisible = usePaneVisible();
  const bodySelected = useTabBodySelected();
  const documentVisible = useDocumentVisible();
  return {
    eligible:
      paneVisible && bodySelected && documentVisible && input.intersecting,
  };
}
