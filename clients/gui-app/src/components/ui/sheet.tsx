import * as React from "react";
import { Dialog as SheetPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { usePortalConcealed } from "@/components/ui/portal-concealment-context";
import { Button } from "@/components/ui/button";
import { XIcon } from "lucide-react";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { useOverlayDragSuppressionRef } from "@/stores/layout/title-bar-drag-store";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useOverlayFocusReturnWithCompletion } from "@/components/ui/overlay-focus-return";

function Sheet({ ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    >
      <BackdropDimSource strength="10" />
    </SheetPrimitive.Overlay>
  );
}

function SheetContent({
  ref,
  className,
  children,
  side = "right",
  showCloseButton = true,
  onCloseAutoFocus,
  onFocusReturnComplete,
  returnFocusTo,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  onFocusReturnComplete?: () => void;
  /** As `DialogContent`'s: the control whose activation opened this sheet. */
  returnFocusTo?: HTMLElement | null;
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
}) {
  // Concealed region (see `portal-concealment-context`): un-present the
  // portal; the root keeps its open state and it re-presents on return.
  const concealed = usePortalConcealed();
  const contentRef = useDialogSurfaceRef(useOverlayDragSuppressionRef(ref));
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturnWithCompletion(
      contentRef,
      onCloseAutoFocus,
      onFocusReturnComplete,
      returnFocusTo ?? null,
    );
  if (concealed) return null;
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        ref={focusReturnRef}
        onCloseAutoFocus={returnFocusOnClose}
        data-slot="sheet-content"
        data-side={side}
        data-close-button={showCloseButton}
        className={cn(
          // `outline-none`, as on `DialogContent`: the sheet takes focus itself
          // when it opens on a touch screen, and Safari rings it.
          "group/sheet-content fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-ui-sm text-popover-foreground shadow-lg outline-none transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-[side=bottom]:data-open:slide-in-from-bottom-10 data-[side=left]:data-open:slide-in-from-left-10 data-[side=right]:data-open:slide-in-from-right-10 data-[side=top]:data-open:slide-in-from-top-10 data-closed:animate-out data-closed:fade-out-0 data-[side=bottom]:data-closed:slide-out-to-bottom-10 data-[side=left]:data-closed:slide-out-to-left-10 data-[side=right]:data-closed:slide-out-to-right-10 data-[side=top]:data-closed:slide-out-to-top-10",
          // Safe-area inset, per side, and AFTER the side rules above so it
          // displaces the height they set rather than losing to it. A sheet is
          // portalled and `fixed`, so it resolves against the viewport and
          // never sees `#root`'s padding; insetting it here is what keeps every
          // sheet in the app clear of the status bar and of the landscape
          // sensor housing without each one remembering.
          //
          // Margin, not a `top`/`inset-y` override: those rules are variant-
          // prefixed, and `cn` only displaces a class whose modifiers match,
          // so a bare `top-safe-top` would tie rather than win. Margin
          // is a different property and cannot tie.
          //
          // The bottom edge is left alone deliberately - a sheet anchored there
          // is meant to meet the screen edge, and pads its own contents.
          //
          // A side sheet also takes a width cap. Its width is the caller's, and
          // a caller asking for `w-full` gets 100% of a FIXED element's
          // containing block - the whole viewport - so the horizontal margin
          // alone would push that width off the opposite edge instead of
          // shrinking it. The cap carries no modifier, so a caller's
          // `sm:max-w-*` still wins at width.
          "data-[side=left]:mt-safe-top data-[side=left]:ml-safe-left data-[side=left]:h-safe-dvh data-[side=left]:max-w-safe-dvw data-[side=right]:mt-safe-top data-[side=right]:mr-safe-right data-[side=right]:h-safe-dvh data-[side=right]:max-w-safe-dvw data-[side=top]:mt-safe-top data-[side=top]:ml-safe-left data-[side=top]:mr-safe-right data-[side=bottom]:ml-safe-left data-[side=bottom]:mr-safe-right",
          // Top and bottom sheets size to their content (`h-auto`). The cap is
          // the safe viewport: `100dvh` minus the top inset and keyboard
          // (`--spacing-safe-dvh`) minus the bottom inset. Side sheets are
          // already `h-safe-dvh`. The scroll is on the sheet; a caller that
          // pins a footer puts `min-h-0 overflow-y-auto` on the body.
          "data-[side=top]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom))] data-[side=top]:min-h-0 data-[side=top]:overflow-y-auto data-[side=bottom]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom))] data-[side=bottom]:min-h-0 data-[side=bottom]:overflow-y-auto",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <SheetPrimitive.Close data-slot="sheet-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-3 right-3"
              size="icon-sm"
            >
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </SheetPrimitive.Close>
        ) : null}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
}

/**
 * A sheet over one edge of a region of the page instead of the window.
 * `container` is that region: positioned, and clipping what slides in from its
 * edge. It draws no close button; the caller's header holds a `SheetClose`.
 */
function SheetRegionContent({
  ref,
  container,
  side = "left",
  className,
  onCloseAutoFocus,
  onFocusReturnComplete,
  returnFocusTo,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  container: HTMLElement | null;
  side?: "left" | "right";
  onFocusReturnComplete?: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  const concealed = usePortalConcealed();
  const contentRef = useDialogSurfaceRef(useOverlayDragSuppressionRef(ref));
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturnWithCompletion(
      contentRef,
      onCloseAutoFocus,
      onFocusReturnComplete,
      returnFocusTo ?? null,
    );
  if (concealed) return null;
  return (
    <SheetPrimitive.Portal container={container}>
      <SheetPrimitive.Overlay
        data-slot="sheet-overlay"
        className="absolute inset-0 z-40 bg-black/40 transition-none duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
      />
      <SheetPrimitive.Content
        ref={focusReturnRef}
        onCloseAutoFocus={returnFocusOnClose}
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "absolute inset-y-0 z-40 flex w-[85%] max-w-80 flex-col bg-popover bg-clip-padding text-ui-sm text-popover-foreground shadow-lg outline-none duration-200 ease-in-out data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          side === "right"
            ? "right-0 border-l data-open:slide-in-from-right-10 data-closed:slide-out-to-right-10"
            : "left-0 border-r data-open:slide-in-from-left-10 data-closed:slide-out-to-left-10",
          className,
        )}
        {...props}
      />
    </SheetPrimitive.Portal>
  );
}

/**
 * `pe-12` when the sheet draws a close button: it floats at `top-3 right-3`
 * over whatever is in that corner, which is this header. Read off the content
 * rather than set per site, because whether the button is there is
 * `SheetContent`'s `showCloseButton`, not the header's.
 */
function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        "flex shrink-0 flex-col gap-0.5 p-4 group-data-[close-button=true]/sheet-content:pe-12",
        className,
      )}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex shrink-0 flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "font-heading text-ui font-medium text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-ui-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetRegionContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
