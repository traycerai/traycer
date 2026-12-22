import { useRef, type KeyboardEvent, type ReactElement } from "react";
import { Compass, Copy, CopyPlus, Globe, Image } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  ScreencastTouchMenu,
  ScreencastTouchMenuAction,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import {
  TOUCH_ACTION_LABELS,
  type ShownTouchAction,
  type TouchUiPlatform,
} from "./browser-touch-labels";
import {
  boxAt,
  floatPlacement,
  touchFloatCollisionPadding,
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

function iosMenuIcon(action: ShownTouchAction): ReactElement | null {
  switch (action) {
    case "openLink":
      return <Compass aria-hidden />;
    case "openInNewTab":
    case "openImageInNewTab":
      return <CopyPlus aria-hidden />;
    case "copyLinkAddress":
    case "copyImageAddress":
      return <Copy aria-hidden />;
    default:
      return null;
  }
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
 * A pressed link's or image's menu: Android's centred dialog headed by the
 * link text and address (or address alone), or iOS's menu beside what was
 * pressed, kept within the tile. Each is a real menu: it takes focus, answers
 * Escape and the arrow keys, and a press anywhere else closes it without
 * reaching the page.
 */
export function BrowserTouchMenu(props: {
  readonly menu: ScreencastTouchMenu & { readonly target: "link" | "image" };
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize;
  readonly boundary: HTMLDivElement | null;
  readonly platform: TouchUiPlatform;
  /** Whether the opening gesture was touch rather than keyboard. */
  readonly isTouchOpen: () => boolean;
  readonly onAction: (action: ScreencastTouchMenuAction) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const { menu, platform, frameSize } = props;
  const safeAreaInsets = useSafeAreaCollisionPadding();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const address =
    (menu.target === "link" ? (menu.href ?? menu.linkText) : menu.src) ?? "";
  const items = menuItems(platform, menu.target);
  const labels = TOUCH_ACTION_LABELS[platform];

  if (platform === "android") {
    const linkText =
      menu.target === "link" ? (menu.linkText?.trim() ?? "") : "";
    const hasLinkHeading =
      menu.target === "link" &&
      linkText.length > 0 &&
      menu.href !== null &&
      linkText !== menu.href;
    const heading = hasLinkHeading ? linkText : address;
    const subheading = hasLinkHeading ? menu.href : null;
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) props.onDismiss();
        }}
      >
        <DialogContent
          layout="banded"
          appearance="touch-menu"
          showCloseButton={false}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            if (!props.isTouchOpen()) return;
            event.preventDefault();
            menuRef.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground/8 text-muted-foreground"
              >
                {menu.target === "image" ? (
                  <Image className="size-4" />
                ) : (
                  <Globe className="size-4" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <DialogTitle size="sm" className="truncate">
                  {heading}
                </DialogTitle>
                {subheading === null ? null : (
                  <p className="truncate text-ui-xs text-muted-foreground">
                    {subheading}
                  </p>
                )}
              </div>
            </div>
          </DialogHeader>
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={address}
            className="flex flex-col py-1 outline-none"
            onKeyDown={moveMenuFocus}
          >
            {items.map((item) => (
              <Button
                key={item}
                type="button"
                role="menuitem"
                variant="ghost"
                size="sheet-row"
                className="w-full"
                onClick={() => {
                  props.onAction(item);
                }}
              >
                {labels[item]}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    );
  }
  const placement = floatPlacement({
    anchor: visibleRegion(menu.rect, frameSize),
    frameSize,
    layer: props.layer,
    floatHeight: items.length * MENU_ROW_PX + 12,
    clearAbove: 0,
    clearBelow: 0,
    startHandle: null,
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
        appearance="touch-menu"
        aria-label={address}
        // Radix names the menu by its trigger, here an empty anchor.
        aria-labelledby={undefined}
        side={placement.side}
        sideOffset={placement.sideOffset}
        sticky="always"
        collisionBoundary={props.boundary}
        collisionPadding={touchFloatCollisionPadding(safeAreaInsets)}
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
            {iosMenuIcon(item)}
            <span className="min-w-0 flex-1">{labels[item]}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
