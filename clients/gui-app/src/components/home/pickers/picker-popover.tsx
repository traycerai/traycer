import { createContext, use, type ComponentProps, type ReactNode } from "react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";

/** Whether the picker under this root opens as a bottom sheet. */
const PickerSheetContext = createContext(false);

/**
 * A picker's popover, which on a phone opens as a bottom sheet a thumb can
 * reach. On a wider screen it is the popover, with the props it was given.
 */
export function PickerPopover(
  props: ComponentProps<typeof Popover>,
): ReactNode {
  const sheet = useIsMobileViewport();
  return (
    <PickerSheetContext value={sheet}>
      {sheet ? <Sheet {...props} /> : <Popover {...props} />}
    </PickerSheetContext>
  );
}

export function PickerPopoverTrigger(
  props: ComponentProps<typeof PopoverTrigger>,
): ReactNode {
  return use(PickerSheetContext) ? (
    <SheetTrigger {...props} />
  ) : (
    <PopoverTrigger {...props} />
  );
}

/** What the popover is placed against when not its trigger; a sheet has no place. */
export function PickerPopoverAnchor(
  props: ComponentProps<typeof PopoverAnchor>,
): ReactNode {
  return use(PickerSheetContext) ? null : <PopoverAnchor {...props} />;
}

type PickerPopoverContentProps = ComponentProps<typeof PopoverContent> & {
  /** The sheet's heading on a phone, where no chip beside it says what it picks. */
  readonly sheetTitle: string;
};

export function PickerPopoverContent(
  props: PickerPopoverContentProps,
): ReactNode {
  const { sheetTitle: _sheetTitle, ...popover } = props;
  if (use(PickerSheetContext)) return <PickerSheetContent {...props} />;
  return <PopoverContent {...popover} />;
}

/**
 * The popover's box around its contents, without its plate: the sheet draws
 * the plate, a padded body lines up with the heading, and the list of `panel`
 * and `unfolded` scrolls in a descendant as it does in the popover.
 */
const SHEET_BODY_LAYOUTS = {
  padded: "gap-2.5 px-4 pb-4",
  bare: "",
  panel: "overflow-hidden",
  unfolded: "overflow-hidden",
  strip: "flex-row gap-0.5 px-4 pb-4",
  pill: "flex-row items-center gap-0.5 px-4 pb-4",
} as const;

/**
 * Everything that places a popover beside its trigger is dropped; the rest
 * (handlers, ref, role, labels) reaches the sheet as it would the popover.
 * The caller's class sizes the contents under the heading, at the sheet's full
 * width. Contents that size from Radix's available height read the sheet's
 * room under its heading instead: its cap, less the home indicator and the
 * heading.
 */
function PickerSheetContent(props: PickerPopoverContentProps): ReactNode {
  const {
    sheetTitle,
    className,
    children,
    layout,
    onOpenAutoFocus,
    side: _side,
    sideOffset: _sideOffset,
    align: _align,
    alignOffset: _alignOffset,
    arrowPadding: _arrowPadding,
    avoidCollisions: _avoidCollisions,
    collisionBoundary: _collisionBoundary,
    collisionPadding: _collisionPadding,
    sticky: _sticky,
    hideWhenDetached: _hideWhenDetached,
    updatePositionStrategy: _updatePositionStrategy,
    container: _container,
    appearance: _appearance,
    ...content
  } = props;
  return (
    <SheetContent
      side="bottom"
      showCloseButton={false}
      className="gap-0 pb-safe-bottom data-[side=bottom]:bottom-(--keyboard-inset) data-[side=bottom]:max-h-[min(86dvh,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))]"
      onOpenAutoFocus={onOpenAutoFocus ?? declineListSearchAutoFocus}
      {...content}
    >
      <SheetHeader>
        <SheetTitle>{sheetTitle}</SheetTitle>
      </SheetHeader>
      <div
        className={cn(
          "flex min-h-0 flex-col [--radix-popover-content-available-height:calc(min(86dvh,calc(var(--spacing-safe-dvh)_-_var(--spacing-safe-bottom)))_-_var(--spacing-safe-bottom)_-_3.5rem)]",
          SHEET_BODY_LAYOUTS[layout ?? "padded"],
          className,
          "w-full max-w-none",
        )}
      >
        {children}
      </div>
    </SheetContent>
  );
}
