import { MoreHorizontal } from "lucide-react";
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
import { useSidebarRowDropdownMount } from "@/components/epic-canvas/sidebar/use-sidebar-row-dropdown-mount";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { useMenuAnchorHold } from "@/components/ui/overlay-anchor-hold";

/** Keep an untouched row's trigger accessible without mounting a Radix root. */
export function SidebarRowMoreMenu(props: {
  readonly nodeId: string;
  readonly label: string;
  readonly className: string;
  /**
   * `rowControlSize`'s answer for the row, or `icon-sm-touch` for a row tall
   * enough to hold a finger-sized control of its own in the phone layout.
   */
  readonly size: "icon-xs-row" | "icon-xs" | "icon-sm-touch";
  readonly entries: ReadonlyArray<SidebarRowMenuEntry>;
}) {
  const {
    mounted,
    open,
    setOpen,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(false);
  const onCloseAutoFocus = useMenuAnchorHold(open);
  const placement = useColumnOverlayPlacement("row");
  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size={props.size}
      // A row control's own hit area (`icon-xs-row`) is kept from the phone
      // shell's 44px one, which would reach into the rows above and below.
      data-own-hit-area={props.size === "icon-xs-row" ? "" : undefined}
      ref={triggerRef}
      {...triggerIdProps}
      aria-label={props.label}
      aria-haspopup="menu"
      aria-expanded={open}
      data-state={open ? "open" : "closed"}
      data-slot="dropdown-menu-trigger"
      data-testid={`epic-sidebar-more-${props.nodeId}`}
      // The row's long press opens this menu on touch (`openRowMenu`).
      data-row-menu-trigger=""
      className={props.className}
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
        side={placement?.side}
        align={placement?.align ?? "end"}
        className="w-max"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SidebarDropdownMenuItems entries={props.entries} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
