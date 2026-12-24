import * as React from "react";
import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePaneAwareContentGuard } from "@/components/epic-tabs/pane-visibility-context";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";
import { usePortalConcealed } from "@/components/ui/portal-concealment-context";
import {
  callerCollisionPadding,
  useSafeAreaCollisionPadding,
} from "@/components/ui/safe-area-collision-padding";
import {
  DisabledReasonText,
  disabledReasonProps,
} from "@/components/ui/disabled-reason";
import { MenuOpenMarker } from "@/components/ui/open-menus";
import { QuietHint } from "@/components/ui/quiet-hint";
import { useOverlayDragSuppressionRef } from "@/stores/layout/title-bar-drag-store";

function ContextMenu({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuTrigger({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return (
    <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />
  );
}

function ContextMenuContent({
  ref,
  className,
  collisionPadding,
  onCloseAutoFocus,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  // A modal context menu drives `hideOthers` + scroll-lock while open, so a
  // background split pane un-presents it by unmounting. That unmount runs Radix
  // The close-autofocus half lives in `usePaneAwareContentGuard`.
  const { paneFocused, handleCloseAutoFocus } =
    usePaneAwareContentGuard(onCloseAutoFocus);
  // Concealed region (see `portal-concealment-context`): un-present with the
  // region, exactly like the pane case above.
  const concealed = usePortalConcealed();
  // Read above the early returns so hook order does not depend on presentation.
  // A context menu is pointer-anchored, so its origin can be any pixel the
  // user can touch - including one right against a reserved edge. The insets
  // are the DEFAULT collision padding and `max-w-safe-dvw` the default width
  // cap; both are displaceable by a caller (see
  // `safe-area-collision-padding.ts` and `dropdown-menu.tsx`).
  const safeAreaInsets = useSafeAreaCollisionPadding();
  const contentRef = useOverlayDragSuppressionRef(ref);
  if (!paneFocused || concealed) return null;
  // During the exit animation, hover must not let a closed menu item steal
  // focus from the control its action just opened (for example, inline rename).
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={contentRef}
        data-slot="context-menu-content"
        collisionPadding={callerCollisionPadding(
          safeAreaInsets,
          collisionPadding,
          props.collisionBoundary,
        )}
        className={cn(
          "z-50 max-h-(--radix-context-menu-content-available-height) max-w-safe-dvw min-h-0 min-w-40 overflow-x-hidden overflow-y-auto rounded-lg bg-raised-surface p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 dark:ring-foreground/20 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      >
        {/* Mounted with the open menu: no hover card opens meanwhile. */}
        <MenuOpenMarker />
        {/* This menu portals to `document.body`, so its submenus do too. */}
        <DialogOverlayBoundaryContext.Provider value={null}>
          {children}
        </DialogOverlayBoundaryContext.Provider>
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  );
}

/**
 * A closing menu must not take focus back from the control its item's action
 * just focused. The content goes `pointer-events: none` for its exit animation
 * (above), and Chrome answers that by dispatching `pointerleave` on the item
 * still under the pointer - no mouse movement needed. Radix's handler for that
 * leave focuses the menu CONTENT, which blurs the inline rename input the item
 * just opened; `useInlineRename` blur-commits and unmounts it before a
 * keystroke lands. Default-preventing the item's own `pointerleave` while its
 * content is closed is the seam Radix leaves for this: its composed handler
 * runs only when the event is not default-prevented. An OPEN menu keeps the
 * behaviour, which is what un-highlights an item the pointer leaves.
 */
function preventClosedMenuItemLeaveRefocus(
  event: React.PointerEvent<HTMLDivElement>,
): void {
  const content = event.currentTarget.closest(
    '[data-slot="context-menu-content"], [data-slot="context-menu-sub-content"]',
  );
  if (content?.getAttribute("data-state") === "closed") event.preventDefault();
}

/**
 * Every tappable ROW here - this one, the checkbox and radio items, and the
 * sub-trigger - owns its coarse-pointer target through its own height
 * (`pointer-coarse:min-h-11`), as `ui/dropdown-menu.tsx` sizes its rows and
 * for the same reasons. Keep the four in step: a row left behind reads as a
 * ragged list on touch, and is the one that gets mis-tapped.
 */
function ContextMenuItem({
  className,
  inset,
  variant = "default",
  disabledReason = null,
  onPointerLeave,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  /** Turns the item off and says why (see `ui/disabled-reason.tsx`). */
  disabledReason?: string | null;
}) {
  const reasonId = React.useId();
  const off = disabledReason !== null;
  const asChild = props.asChild === true;
  const item = (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        preventClosedMenuItemLeaveRefocus(event);
      }}
      className={cn(
        "group/context-menu-item relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-ui-sm outline-hidden select-none focus:bg-row-highlight focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive data-disabled:pointer-events-none data-disabled:opacity-50 aria-disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
        className,
      )}
      {...props}
      {...(off
        ? disabledReasonProps(reasonId, props["aria-describedby"])
        : undefined)}
    >
      {asChild ? (
        // Alone, because `asChild` takes exactly one child.
        children
      ) : (
        <>
          {children}
          {off ? (
            <DisabledReasonText id={reasonId} reason={disabledReason} inRow />
          ) : null}
        </>
      )}
    </ContextMenuPrimitive.Item>
  );
  return (
    <>
      {/* Around the item whether or not it is off, so that it keeps its focus
          as its reason comes and goes while the menu is open. */}
      <QuietHint text={disabledReason} side="right" shownOn="focus">
        {item}
      </QuietHint>
      {off && asChild ? (
        <DisabledReasonText
          id={reasonId}
          reason={disabledReason}
          inRow={false}
        />
      ) : null}
    </>
  );
}

function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn(
        // An item left out must not leave its divider at an end of the menu or
        // beside another one.
        "-mx-1 my-1 h-px bg-border first:hidden last:hidden has-[+[data-slot=context-menu-separator]]:hidden",
        className,
      )}
      {...props}
    />
  );
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  onPointerLeave,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.CheckboxItem> & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      data-inset={inset}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        preventClosedMenuItemLeaveRefocus(event);
      }}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-ui-sm outline-hidden select-none focus:bg-row-highlight focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="context-menu-checkbox-item-indicator"
      >
        <ContextMenuPrimitive.ItemIndicator>
          <CheckIcon />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

function ContextMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioGroup>) {
  return (
    <ContextMenuPrimitive.RadioGroup
      data-slot="context-menu-radio-group"
      {...props}
    />
  );
}

function ContextMenuRadioItem({
  className,
  children,
  inset,
  onPointerLeave,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioItem> & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      data-inset={inset}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        preventClosedMenuItemLeaveRefocus(event);
      }}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-ui-sm outline-hidden select-none focus:bg-row-highlight focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 aria-disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="context-menu-radio-item-indicator"
      >
        <ContextMenuPrimitive.ItemIndicator>
          <CheckIcon />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

/** A section heading inside a menu, drawn like `DropdownMenuLabel`. */
function ContextMenuLabel({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Label>) {
  return (
    <ContextMenuPrimitive.Label
      data-slot="context-menu-label"
      className={cn(
        "px-1.5 py-1 text-ui-xs font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function ContextMenuSub({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Sub>) {
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-ui-sm outline-hidden select-none focus:bg-row-highlight focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-open:bg-row-highlight data-open:text-accent-foreground pointer-coarse:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </ContextMenuPrimitive.SubTrigger>
  );
}

function ContextMenuSubContent({
  ref,
  className,
  collisionPadding,
  layout = "menu",
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubContent> & {
  /** As on `DropdownMenuSubContent`: `menu` is a list of rows, `panel` a
   *  submenu holding a small control - the tab colour picker - which needs a
   *  reading margin rather than a row gutter. */
  readonly layout?: "menu" | "panel";
}) {
  // A submenu opens sideways from a row that is itself already near an edge, so
  // it is the surface most likely to need the clamp its parent content has.
  const safeAreaInsets = useSafeAreaCollisionPadding();
  // Beside the parent menu, in `document.body`: a submenu portalled anywhere
  // else can paint beneath it (see `DialogOverlayBoundaryContext`).
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        ref={ref}
        data-slot="context-menu-sub-content"
        data-layout={layout}
        collisionPadding={callerCollisionPadding(
          safeAreaInsets,
          collisionPadding,
          props.collisionBoundary,
        )}
        className={cn(
          "z-50 max-h-(--radix-context-menu-content-available-height) max-w-safe-dvw min-h-0 min-w-24 overflow-x-hidden overflow-y-auto rounded-lg bg-raised-surface text-popover-foreground shadow-lg ring-1 ring-foreground/10 dark:ring-foreground/20 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          layout === "panel" ? "p-3 text-ui-sm" : "p-1",
          className,
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuCheckboxItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
};
