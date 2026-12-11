import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { XIcon } from "lucide-react";
import { usePaneAwareContentGuard } from "@/components/epic-tabs/pane-visibility-context";
import { usePortalConcealed } from "@/components/ui/portal-concealment-context";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { useOverlayDragSuppressionRef } from "@/stores/layout/title-bar-drag-store";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useOverlayFocusReturnWithCompletion } from "@/components/ui/overlay-focus-return";

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    >
      <BackdropDimSource strength="10" />
    </DialogPrimitive.Overlay>
  );
}

function DialogContent({
  ref,
  className,
  children,
  showCloseButton = true,
  layout = "padded",
  onCloseAutoFocus,
  onFocusReturnComplete,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  onFocusReturnComplete?: () => void;
  showCloseButton?: boolean;
  /**
   * `padded` is one padded box - the dialog's own `p-4 gap-4`, with the footer
   * negative-margining out to the edges for its band.
   *
   * `banded` is a header band, a body and a footer band, each edge to edge
   * with its own padding. Thirty-one of this component's fifty-six call sites
   * were assembling it from `p-0 gap-0` here plus a band hand-written on
   * `DialogHeader` / `DialogFooter`, and they disagreed with each other:
   * `px-5` in fourteen places and `px-6` in twelve, `border-border/40` in
   * nine and `/70` in four, `bg-foreground/2` in five and `/3` in five. One
   * name for the composition is what settles that.
   */
  layout?: "padded" | "banded";
}) {
  // Dialog roots retain their logical open state so operation/staging state
  // survives split focus changes. A modal dialog kept mounted in the background
  // would keep aria-hiding + scroll-locking the focused split partner, so an
  // unfocused pane un-presents by unmounting only its document portal. That
  // The close-autofocus half lives in `usePaneAwareContentGuard`.
  const { paneFocused, handleCloseAutoFocus } =
    usePaneAwareContentGuard(onCloseAutoFocus);
  // A concealed region's dialog un-presents the same way an unfocused pane's
  // does: a portal's DOM escapes the region's own concealment (see
  // `portal-concealment-context`), so the portal unmounts while the root
  // keeps its open state and the owner keeps any staged form state, ready to
  // re-present when the region returns.
  const concealed = usePortalConcealed();
  const contentRef = useDialogSurfaceRef(useOverlayDragSuppressionRef(ref));
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturnWithCompletion(
      contentRef,
      handleCloseAutoFocus,
      onFocusReturnComplete,
    );
  if (!paneFocused || concealed) return null;
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={focusReturnRef}
        data-slot="dialog-content"
        data-layout={layout}
        data-close-button={showCloseButton ? "true" : "false"}
        className={cn(
          // `top-safe-center-y` / `left-safe-center-x`, not `top-1/2` /
          // `left-1/2`: a fixed element centres on the viewport, which on a
          // phone includes the strips the app never paints into - the status
          // bar above, and the sensor housing on one side in landscape. Both
          // collapse to the halfway marks wherever the insets are zero.
          //
          // `max-w-safe-dvw` caps the width against the same region. It is
          // unmodified so a caller's `sm:max-w-*` still wins at width; a caller
          // that sets an UNMODIFIED `max-w-*` displaces it, which is what the
          // contract test watches for.
          //
          // `grid-cols-1`, not the bare `grid` the shadcn source ships: a
          // bare grid's one column is `auto`, which grows to the widest
          // unbreakable line in the dialog - a launch command, a stack frame's
          // bundle URL - and widens the whole box past its `w-*`. Any caller
          // that also put `overflow-y-auto` on the box then got a horizontal
          // scrollbar, and a trackpad swipe shifted every band and the close
          // button with it (the profile edit dialog shipped that in desktop
          // v1.3.0). `grid-cols-1` is `minmax(0, 1fr)`, which pins the column
          // to the box. `overflow-x-hidden` keeps that pin when a caller
          // switches the box to `flex` so a list can shrink.
          //
          // The height cap is the safe viewport: `--spacing-safe-dvh` is
          // `100dvh` minus the top inset and the keyboard, and the bottom
          // inset comes off here. Radix Dialog does not publish an
          // available-height variable. `overflow-y-auto` is the fallback so a
          // caller that does not split header and footer can still reach
          // every control. A caller that pins them adds `flex flex-col` (it
          // displaces `grid`) and `min-h-0 overflow-y-auto` on the body.
          // A caller's own unprefixed `max-h-*` displaces this cap.
          "group/dialog-content fixed top-safe-center-y left-safe-center-x z-50 grid max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom))] min-h-0 grid-cols-1 w-full max-w-[min(calc(100%-2rem),var(--safe-area-width))] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-4 text-ui-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          // The bands carry the padding, so the box carries none.
          layout === "banded" && "gap-0 p-0",
          className,
        )}
        onOpenAutoFocus={declineListSearchAutoFocus}
        onCloseAutoFocus={returnFocusOnClose}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-2 right-2"
              size="icon-sm"
            >
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex shrink-0 flex-col gap-2",
        // The close button is `absolute top-2 right-2 size-7` on the content,
        // so it ends 2.25rem in from the edge. A title line must stop before
        // it, not run under it: a padded dialog's `p-4` leaves 1rem, so the
        // header adds `pr-8` while the button is shown; a banded header band
        // runs under the button whatever the caller chose, so it always
        // carries `pr-12`.
        "group-data-[close-button=true]/dialog-content:pr-8",
        "group-data-[layout=banded]/dialog-content:border-b group-data-[layout=banded]/dialog-content:px-5 group-data-[layout=banded]/dialog-content:py-4 group-data-[layout=banded]/dialog-content:pr-12",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        // `bg-foreground/5`, not `bg-muted/50`: the footer band renders on
        // `DialogContent`'s own `bg-popover`, and every preset dark theme
        // defines `--muted` equal to `--popover`, so the band used to
        // disappear in all of them and leave only `border-t`. See
        // `ui/skeleton.tsx` for the token collapse in full.
        "-mx-4 -mb-4 flex shrink-0 flex-col-reverse gap-2 rounded-b-xl border-t bg-foreground/5 p-4 sm:flex-row sm:justify-end",
        // A banded dialog's content has no padding to escape, so the footer is
        // already at the edges and sets its own band rhythm.
        "group-data-[layout=banded]/dialog-content:mx-0 group-data-[layout=banded]/dialog-content:mb-0 group-data-[layout=banded]/dialog-content:px-5 group-data-[layout=banded]/dialog-content:py-3",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton ? (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      ) : null}
    </div>
  );
}

const DIALOG_TITLE_SIZE = {
  sm: "text-ui-sm",
  default: "text-ui",
  lg: "text-ui-lg",
} as const;

function DialogTitle({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title> & {
  /**
   * Six sites wanted a title that was not the default rank - three smaller
   * (a fullscreen viewer's filename), three larger (a full-page composer) -
   * and wrote `text-ui-sm` / `text-ui-lg` to get it. Five more wrote
   * `text-base`, which is the same 1rem the default already sets.
   */
  size?: keyof typeof DIALOG_TITLE_SIZE;
}) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        // `font-semibold` and `leading-snug` are what 22 and 15 of the 60 title
        // sites were adding back; `leading-none` is too tight for a title that
        // wraps, which is most of them.
        "font-heading leading-snug font-semibold",
        DIALOG_TITLE_SIZE[size],
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "max-w-[72ch] text-ui-sm leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
