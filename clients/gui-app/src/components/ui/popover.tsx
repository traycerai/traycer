"use client";

import * as React from "react";
import { Popover as PopoverPrimitive } from "radix-ui";

import { usePaneCloseAutoFocusGuard } from "@/components/epic-tabs/pane-visibility-context";
import { PaneFocusedContent } from "@/components/ui/pane-focused-content";
import { usePortalConcealed } from "@/components/ui/portal-concealment-context";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import {
  DialogOverlayBoundaryContext,
  nestedOverlayBoundary,
  useDialogOverlayBoundaryEl,
} from "@/providers/dialog-overlay-boundary-context";
import { useSurfaceOverlayContainerEl } from "@/providers/surface-overlay-container-context";
import { cn } from "@/lib/utils";
import { useOverlayDragSuppressionRef } from "@/stores/layout/title-bar-drag-store";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";

function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

/**
 * What the popover's own box contributes, which is a fact about what the
 * caller put inside it rather than about the popover.
 *
 * All three were being assembled by hand, and the copies disagreed: 19 sites
 * wrote `p-0`, 15 of them `gap-0`, and the four largest added `rounded-xl
 * overflow-hidden` on top. Three sites also restated `p-2.5` / `gap-2.5`,
 * which is what the default already sets.
 *
 * - `padded` — the popover IS the surface: a sentence, a small form, a few
 *   controls, laid out on the popover's own gutter and rhythm.
 * - `bare` — the content draws its own edges (a command list, a picker whose
 *   rows run to the plate's inner edge, a scroll region).
 * - `panel` — `bare` on a bigger plate: a wide surface with its own header and
 *   footer bands, which needs the larger radius to stay concentric with them.
 *   `overflow-hidden` clips those bands to the radius and wins over the
 *   content's own scroll, so a panel's list scrolls in a descendant.
 * - `unfolded` — part of the box it opens from, as wide as that and over its top
 *   edge: the box's own line around it, no shadow on the box, and no round
 *   corners where the two meet.
 * - `strip` — one row of small keys (a message's reactions), as wide as they
 *   are, on a 4px shell with 2px between them and 12px corners, and never
 *   wider than the room its collision boundary leaves: keys that may shrink
 *   share what there is.
 */
const POPOVER_CONTENT_LAYOUTS = {
  padded: "gap-2.5 rounded-lg p-2.5",
  bare: "gap-0 rounded-lg p-0",
  panel: "gap-0 overflow-hidden rounded-xl p-0",
  unfolded:
    "w-(--radix-popover-trigger-width) gap-0 overflow-hidden rounded-lg border border-border p-0 shadow-none ring-0 data-[side=top]:rounded-b-none data-[side=bottom]:shadow-md",
  strip:
    "w-fit max-w-(--radix-popover-content-available-width) flex-row gap-0.5 rounded-2xl p-1",
  pill: "w-fit max-w-(--radix-popover-content-available-width) flex-row items-center gap-0.5 rounded-full px-1 py-0.5 shadow-lg pointer-coarse:touch-chrome",
} as const;

type PopoverContentProps = React.ComponentProps<
  typeof PopoverPrimitive.Content
> & {
  readonly container?: React.ComponentProps<
    typeof PopoverPrimitive.Portal
  >["container"];
  readonly layout?: keyof typeof POPOVER_CONTENT_LAYOUTS;
  /**
   * `tooltip`: the label tooltips' theme tokens, for click-open path
   * disclosures. `callout`: iOS's floating selection capsule, frosted over the
   * page in the active light or dark theme.
   */
  readonly appearance?: "popover" | "tooltip" | "callout";
};

function PopoverContent({
  ref,
  className,
  align = "center",
  sideOffset = 4,
  collisionPadding,
  container,
  layout = "padded",
  appearance = "popover",
  onCloseAutoFocus,
  onFocusOutside,
  children,
  ...props
}: PopoverContentProps) {
  const handleCloseAutoFocus = usePaneCloseAutoFocusGuard(onCloseAutoFocus);
  // Concealed region (see `portal-concealment-context`): the portal's DOM
  // escapes the region's own concealment, so it un-presents here and
  // re-presents intact when the region returns.
  const concealed = usePortalConcealed();
  // Read above the early returns so hook order does not depend on presentation.
  // The insets are the DEFAULT collision padding and `max-w-safe-dvw` the
  // default width cap; both are displaceable by a caller (see
  // `safe-area-collision-padding.ts` and `dropdown-menu.tsx`).
  const safeAreaInsets = useSafeAreaCollisionPadding();
  // The node the nearest dialog or parent overlay published. Opened from a
  // modal dialog's content, a popover portals into the dialog: it runs no
  // scroll-lock of its own, so the dialog's lock would swallow wheel input
  // over it in `document.body` (see `DialogOverlayBoundaryContext`).
  const dialogBoundary = useDialogOverlayBoundaryEl();
  // A popover opened inside a top-layer surface must portal into it or it
  // paints beneath it (see `surface-overlay-container-context`).
  const surfaceContainer = useSurfaceOverlayContainerEl();
  const contentRef = useDialogSurfaceRef(useOverlayDragSuppressionRef(ref));
  if (concealed) return null;
  const portalContainer =
    container ?? dialogBoundary ?? surfaceContainer ?? null;
  return (
    <PopoverPrimitive.Portal container={portalContainer ?? undefined}>
      <PaneFocusedContent>
        <PopoverPrimitive.Content
          ref={contentRef}
          data-slot="popover-content"
          data-appearance={appearance}
          data-layout={layout}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding ?? safeAreaInsets}
          className={cn(
            // The cap is Radix's available height at every width, including phone
            // landscape. `overflow-y-auto` is the fallback scroll. A caller that
            // pins a footer puts `min-h-0 overflow-y-auto` on the list so this
            // box stays within the cap and the footer does not scroll away.
            // `data-[state=closed]:overflow-hidden` keeps the exit animation
            // from flashing a scrollbar. A caller's own `max-h-*` is the same
            // unprefixed utility, so it displaces this cap.
            "z-50 flex w-72 max-h-(--radix-popover-content-available-height) max-w-safe-dvw min-h-0 origin-(--radix-popover-content-transform-origin) flex-col overflow-x-hidden overflow-y-auto bg-popover text-ui-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            POPOVER_CONTENT_LAYOUTS[layout],
            appearance === "tooltip" &&
              "rounded-md bg-foreground text-background shadow-sm ring-0",
            appearance === "callout" &&
              "pointer-coarse:touch-chrome rounded-full bg-popover/95 text-popover-foreground shadow-lg ring-1 ring-foreground/10 supports-backdrop-filter:backdrop-blur-md dark:ring-foreground/15",
            className,
          )}
          onOpenAutoFocus={declineListSearchAutoFocus}
          onCloseAutoFocus={handleCloseAutoFocus}
          onFocusOutside={(event) => {
            onFocusOutside?.(event);
            // A control that turns itself off while focused drops the focus to
            // the body, and the modal dialog this popover sits in then takes it
            // onto its own node. The person has not left: Tab cannot land on
            // that node, and a press on it dismisses as a press outside.
            if (event.target === portalContainer) event.preventDefault();
          }}
          {...props}
        >
          <DialogOverlayBoundaryContext.Provider
            value={nestedOverlayBoundary(portalContainer)}
          >
            {children}
          </DialogOverlayBoundaryContext.Provider>
        </PopoverPrimitive.Content>
      </PaneFocusedContent>
    </PopoverPrimitive.Portal>
  );
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-ui-sm", className)}
      {...props}
    />
  );
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("font-heading font-medium", className)}
      {...props}
    />
  );
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
