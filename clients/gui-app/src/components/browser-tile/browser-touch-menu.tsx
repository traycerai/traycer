import type { KeyboardEvent, ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type {
  ScreencastTouchMenu,
  ScreencastTouchMenuAction,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import {
  TOUCH_ACTION_LABELS,
  type ShownTouchAction,
  type TouchUiPlatform,
} from "./browser-touch-labels";
import {
  boxAt,
  floatPlacement,
  visibleRegion,
  type LayerSize,
} from "./browser-touch-placement";

/** One menu row: 44px of touch height. */
const MENU_ROW_PX = 44;

/** Each platform's items for a pressed link or image, in its own order. */
function menuItems(
  platform: TouchUiPlatform,
  target: "link" | "image",
): readonly ShownTouchAction[] {
  if (target === "image") return ["openImageInNewTab", "copyImageAddress"];
  return platform === "ios"
    ? ["openLink", "openInNewTab", "copyLinkAddress"]
    : ["openInNewTab", "copyLinkAddress", "copyLinkText"];
}

function moveMenuFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const key = listNavigationKey(event);
  if (key !== "ArrowDown" && key !== "ArrowUp") return;
  event.preventDefault();
  event.stopPropagation();
  const menu = event.currentTarget;
  const item = event.target instanceof HTMLButtonElement ? event.target : null;
  const next =
    key === "ArrowDown"
      ? (item?.nextElementSibling ?? menu.firstElementChild)
      : (item?.previousElementSibling ?? menu.lastElementChild);
  if (next instanceof HTMLElement) next.focus();
}

/**
 * A pressed link's or image's menu: Android's bottom sheet headed by the
 * address, or iOS's menu beside what was pressed, kept within the tile.
 * Each is a real menu: it takes focus, answers Escape and the arrow keys,
 * and a press anywhere else closes it without reaching the page.
 */
export function BrowserTouchMenu(props: {
  readonly menu: ScreencastTouchMenu & { readonly target: "link" | "image" };
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize;
  readonly boundary: HTMLDivElement | null;
  readonly platform: TouchUiPlatform;
  readonly onAction: (action: ScreencastTouchMenuAction) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const { menu, platform, frameSize } = props;
  const address =
    (menu.target === "link" ? (menu.href ?? menu.linkText) : menu.src) ?? "";
  const items = menuItems(platform, menu.target);
  const labels = TOUCH_ACTION_LABELS[platform];

  if (platform === "android") {
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) props.onDismiss();
        }}
      >
        <SheetContent
          side="bottom"
          showCloseButton={false}
          aria-describedby={undefined}
          className="gap-0 pb-safe-bottom"
        >
          <SheetHeader>
            <SheetTitle>
              <span className="block truncate">{address}</span>
            </SheetTitle>
          </SheetHeader>
          <div
            role="menu"
            tabIndex={-1}
            aria-label={address}
            className="flex flex-col"
            onKeyDown={moveMenuFocus}
          >
            {items.map((item) => (
              <Button
                key={item}
                type="button"
                role="menuitem"
                variant="ghost"
                size="disclosure-row"
                className="w-full"
                onClick={() => {
                  props.onAction(item);
                }}
              >
                {labels[item]}
              </Button>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  const placement = floatPlacement({
    anchor: visibleRegion(menu.rect, frameSize),
    frameSize,
    layer: props.layer,
    floatHeight: items.length * MENU_ROW_PX + 8,
    clearBelow: 0,
    platform,
  });
  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (!open) props.onDismiss();
      }}
    >
      <DropdownMenuTrigger asChild>
        <div
          aria-hidden
          data-touch-menu-anchor=""
          className="pointer-events-none absolute"
          style={boxAt(frameSize, placement.anchor)}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={address}
        // Radix names the menu by its trigger, here an empty anchor.
        aria-labelledby={undefined}
        side={placement.side}
        sideOffset={placement.sideOffset}
        sticky="always"
        collisionBoundary={props.boundary}
        className="w-auto"
      >
        {items.map((item) => (
          <DropdownMenuItem
            key={item}
            onSelect={(event) => {
              // The session closes the menu on a choice; Radix closing it
              // too would report a dismissal the person did not make.
              event.preventDefault();
              props.onAction(item);
            }}
          >
            {labels[item]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
