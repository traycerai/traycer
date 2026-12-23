import { MoreHorizontal } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarDropdownMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { UndrawnRowMenuTrigger } from "@/components/epic-canvas/sidebar/undrawn-row-menu-trigger";
import { useSidebarRowDropdownMount } from "@/components/epic-canvas/sidebar/use-sidebar-row-dropdown-mount";
import { useUndrawnRowMenuTrigger } from "@/components/epic-canvas/sidebar/use-undrawn-row-menu-trigger";
import { useMenuAnchorHold } from "@/components/ui/overlay-anchor-hold";
import {
  useColumnOverlayGeometry,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/** Keep an untouched row's trigger accessible without mounting a Radix root. */
export function SidebarRowMoreMenu(props: {
  readonly nodeId: string;
  readonly label: string;
  /**
   * How the "…" is drawn; `null` on a touch device, where the row's long press
   * opens the menu (`SidebarRowMenuHost`'s `pressOpensMenu`) and the trigger
   * stays in the row with nothing to see.
   */
  readonly drawn: {
    readonly className: string;
    /**
     * `rowControlSize`'s answer for the row, or `icon-sm-touch` for a row tall
     * enough to hold a finger-sized control of its own in the phone layout.
     */
    readonly size: "icon-xs-row" | "icon-xs" | "icon-sm-touch";
  } | null;
  readonly entries: ReadonlyArray<SidebarRowMenuEntry>;
}) {
  const {
    mounted,
    open,
    setOpen,
    openMenu,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(false);
  const { openedByTouch, undrawnProps } = useUndrawnRowMenuTrigger({
    open,
    openMenu,
    onKeyDown,
  });
  const onCloseAutoFocus = useMenuAnchorHold(open);
  const placement = useColumnOverlayPlacement("row");
  const mobile = useIsMobileViewport();
  const contentRef = useRef<HTMLDivElement>(null);
  const geometry = useColumnOverlayGeometry({
    trigger: triggerRef,
    content: contentRef,
    preferred: mobile || props.drawn === null ? undefined : placement?.side,
    open,
    minimumWidthRem: 13,
  });
  const triggerProps = {
    ref: triggerRef,
    ...triggerIdProps,
    "aria-label": props.label,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "data-state": open ? "open" : "closed",
    "data-slot": "dropdown-menu-trigger",
    "data-testid": `epic-sidebar-more-${props.nodeId}`,
    // The row's long press opens this menu on touch (`openRowMenu`).
    "data-row-menu-trigger": "",
  };
  const { drawn } = props;
  const trigger =
    drawn === null ? (
      <UndrawnRowMenuTrigger
        {...triggerProps}
        {...undrawnProps}
        // The row's long press: the trigger itself takes no pointer.
        onPointerDown={(event) => {
          openedByTouch(true);
          onPointerDown(event);
        }}
        onClick={(event) => {
          event.stopPropagation();
          undrawnProps.onClick();
        }}
      />
    ) : (
      <Button
        type="button"
        variant="ghost"
        size={drawn.size}
        // A row control's own hit area (`icon-xs-row`) is kept from the phone
        // shell's 44px one, which would reach into the rows above and below.
        data-own-hit-area={drawn.size === "icon-xs-row" ? "" : undefined}
        {...triggerProps}
        className={drawn.className}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        <MoreHorizontal className="size-3" />
      </Button>
    );

  if (!mounted) return trigger;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        ref={contentRef}
        sideOffset={geometry.offset}
        side={mobile || drawn === null ? undefined : geometry.side}
        align={
          mobile || drawn === null || geometry.side === "bottom"
            ? "end"
            : (placement?.align ?? "start")
        }
        className="w-max"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SidebarDropdownMenuItems entries={props.entries} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
