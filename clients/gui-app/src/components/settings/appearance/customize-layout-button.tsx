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
 * The only Settings entry sits at the end of the Layout tab row. Narrow
 * windows already show the fallback page, so replace the button with a
 * width hint and keep its search target. The installed mobile app omits
 * both entry and result at every width. When the button fits but another
 * window holds the editor lease, disable it and show the shared reason
 * below the tab row.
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
