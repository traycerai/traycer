import type { ReactNode } from "react";
import { useLayoutFormHost } from "@/components/layout-editor/inspector/layout-form-host";
import { LAYOUT_REGIONS } from "@/components/layout-editor/regions/layout-regions";
import {
  rowAvailabilityText,
  type RowJump,
  type ShownRowAvailability,
} from "@/components/layout-editor/regions/row-availability";
import { Button } from "@/components/ui/button";
import {
  navigateToLayoutRegion,
  navigateToLayoutRegionRow,
  navigateToSettingsAnchor,
} from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";

/**
 * Both hosts show a disabled reason or live note beneath the form row's
 * description or the list row's name. Link to the controller when available.
 * Point the control group's aria-describedby at this id so screen readers
 * announce the explanation with the control.
 */
export function RowAvailabilityLine(props: {
  readonly id: string;
  readonly availability: ShownRowAvailability;
  /** Where the host places the line in its own row, or `null`. */
  readonly layoutClassName: string | null;
}): ReactNode {
  const { id, availability, layoutClassName } = props;
  const page = useLayoutFormHost() === "page";
  const text = rowAvailabilityText(availability);
  if (text === null) return null;
  const jump = availability.kind === "disabled" ? availability.jump : null;
  return (
    <p
      id={id}
      data-row-availability={availability.kind}
      className={cn(
        "mt-0.5 max-w-[72ch] text-pretty text-muted-foreground",
        page ? "text-ui-sm" : "text-ui-xs",
        layoutClassName,
      )}
    >
      {text}
      {jump === null ? null : <RowJumpLink jump={jump} page={page} />}
    </p>
  );
}

/**
 * The controller's link. A settings page outside Layout is reachable from the
 * page host only: from the editor it would end the session the user is
 * editing in, so there the reason's words, which name the page, stand alone.
 */
function RowJumpLink(props: {
  readonly jump: RowJump;
  readonly page: boolean;
}): ReactNode {
  const { jump, page } = props;
  if (jump.kind === "settings" && !page) return null;
  return (
    <>
      {" "}
      <Button
        type="button"
        variant="link"
        size={page ? "inline" : "inline-xs"}
        onClick={() => {
          followRowJump(jump, page);
        }}
      >
        {jump.label}
      </Button>
    </>
  );
}

function followRowJump(jump: RowJump, page: boolean): void {
  if (jump.kind === "settings") {
    navigateToSettingsAnchor(jump.section, jump.anchor);
    return;
  }
  // Each host lands on the region's own row its own way: the page as a
  // settings result does, the editor by opening its area with the row open.
  if (page) {
    if (jump.row === null) navigateToLayoutRegion(jump.regionId);
    else navigateToLayoutRegionRow(jump.regionId, jump.row);
    return;
  }
  useLayoutEditorStore
    .getState()
    .openArea(LAYOUT_REGIONS[jump.regionId].surface, jump.regionId);
}
