import { useId, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { LayoutAreaId } from "@/components/layout-editor/inspector/layout-areas";
import { LAYOUT } from "@/components/settings/panels/layout-settings.definitions";
import { Button } from "@/components/ui/button";
import { LAYOUT_EDITOR_HELD_ELSEWHERE_REASON } from "@/lib/layout/editor-lease";
import { openLayoutEditor } from "@/lib/layout/editor-session";
import { useLayoutEditorFitsWindow } from "@/lib/layout/editor-width";
import { useLayoutEditorDoor } from "@/lib/layout/use-layout-editor-door";
import { activateTabIntent } from "@/lib/tab-navigation";

/**
 * The way from this page into the canvas editor (5.1), and the only entry in
 * Settings: the page header's action, where Providers keeps its refresh (H2).
 *
 * It lives HERE rather than on Appearance because this page is the editor's own
 * other half: the same components, drawn full width, and the place the door
 * itself lands when the window is too narrow for a canvas (L-03, L-64).
 * Below that threshold the button is withheld rather than disabled - pressing
 * it would navigate to the page the user is already reading - and says so in
 * its place, because it is still the guide's final coachmark target (L-50)
 * and the search result "Customize layout" lands on it.
 *
 * In the installed app it is nothing at all: no window there is ever wide
 * enough, so "needs a wider window" names a remedy that does not exist. The
 * search result and the guide's step are withheld by the same predicate.
 * While another window holds the editor it is disabled and says so under
 * itself, through the same door every other entry reads (T6).
 */
export function CustomizeLayoutButton(props: {
  /** The area on screen, which the editor opens on and its Done returns to. */
  readonly area: LayoutAreaId;
}): ReactNode {
  const navigate = useNavigate();
  const fits = useLayoutEditorFitsWindow();
  const door = useLayoutEditorDoor();
  const reasonId = useId();
  if (door === "absent") return null;
  const heldElsewhere = door === "held-elsewhere";
  return (
    <div
      data-settings-anchor={LAYOUT.definitions.customizeEntry.anchor}
      className="flex flex-col items-end gap-1"
    >
      {fits ? (
        <Button
          type="button"
          size="sm"
          // Another window holds the editor (T6): the door says so in place,
          // in the palette's words, rather than taking a press it cannot act on.
          disabled={heldElsewhere}
          aria-describedby={heldElsewhere ? reasonId : undefined}
          onClick={(event) => {
            openLayoutEditor({
              source: "direct_ui",
              // A click with no pointer behind it is Enter or Space.
              entry: event.detail === 0 ? "keyboard" : "pointer",
              target: null,
              origin: {
                kind: "settings",
                area: props.area === "presets" ? null : props.area,
              },
              navigateToTabIntent: (intent) =>
                activateTabIntent(navigate, intent, undefined),
            });
          }}
        >
          Customize layout
        </Button>
      ) : (
        // The button's own height, so the line sits where the button would.
        <p className="flex h-7 items-center text-ui-sm text-muted-foreground">
          The editor needs a wider window
        </p>
      )}
      {fits && heldElsewhere ? (
        <p id={reasonId} className="text-ui-xs text-muted-foreground">
          {LAYOUT_EDITOR_HELD_ELSEWHERE_REASON}
        </p>
      ) : null}
    </div>
  );
}
