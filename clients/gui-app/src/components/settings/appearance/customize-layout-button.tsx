import { useId, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { LayoutAreaId } from "@/components/layout-editor/inspector/layout-areas";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { Button } from "@/components/ui/button";
import { LAYOUT_EDITOR_HELD_ELSEWHERE_REASON } from "@/lib/layout/editor-lease";
import { openLayoutEditor } from "@/lib/layout/editor-session";
import { useLayoutEditorFitsWindow } from "@/lib/layout/editor-width";
import { useLayoutEditorDoor } from "@/lib/layout/use-layout-editor-door";
import { activateTabIntent } from "@/lib/tab-navigation";
import { cn } from "@/lib/utils";

/**
 * The way from the page into the canvas editor (5.1), and the only entry in
 * Settings: at the end of the tab row, on the Layout tab.
 *
 * On that tab only, because it is the editor's own other half: the same
 * components, drawn full width, and the place the door itself lands when the
 * window is too narrow for a canvas (L-03, L-64). Below that threshold the
 * button is withheld rather than disabled - pressing it would navigate to the
 * page the user is already reading - and says so in its place, because the
 * search result "Customize layout" lands on it.
 *
 * In the installed app it is nothing at all: no window there is ever wide
 * enough, so "needs a wider window" names a remedy that does not exist. The
 * search result is withheld by the same predicate.
 * The windows share one editor lease, so while another window holds it the
 * button is disabled and says so under the tab row, through the same door every
 * other entry reads.
 *
 * Its parts are items of the tab row (`TabsRow`): the button at the row's end,
 * and the reason on a line of its own.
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
    <>
      <div
        data-settings-anchor={APPEARANCE.definitions.customizeEntry.anchor}
        // The margin centres it on the tabs rather than on their strip, which
        // is deeper by the rule below them.
        className={cn("mb-1", fits && "ml-auto")}
      >
        {fits ? (
          <Button
            type="button"
            size="sm"
            // Another window holds the editor's one lease: the door says so in
            // place, in the palette's words, rather than taking a press it
            // cannot act on.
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
      </div>
      {fits && heldElsewhere ? (
        <p
          id={reasonId}
          className="basis-full text-right text-ui-xs text-muted-foreground"
        >
          {LAYOUT_EDITOR_HELD_ELSEWHERE_REASON}
        </p>
      ) : null}
    </>
  );
}
