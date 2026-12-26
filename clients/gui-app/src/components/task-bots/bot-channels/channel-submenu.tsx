import { useMemo, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const GAP = 8;
const GUTTER = 12;

// In a bot's window the menu stands beside the window and follows the row as it
// scrolls. Anywhere else, `editor` is the pressed control itself.
function submenuAnchor(row: HTMLElement, editor: HTMLElement) {
  return {
    current: {
      contextElement: row,
      getBoundingClientRect() {
        const bounds = editor.getBoundingClientRect();
        const button = row.getBoundingClientRect();
        const root = row.ownerDocument.documentElement;
        const minWidth =
          (parseFloat(getComputedStyle(root).fontSize) || 16) * 19;
        // On a small tablet neither side fits. Let the left popover
        // overlap the editor as far as it needs to stay on screen.
        const left = Math.max(
          bounds.left,
          Math.min(root.clientWidth, minWidth + GAP + GUTTER),
        );
        return new DOMRect(
          left,
          button.top,
          Math.max(0, bounds.right - left),
          button.height,
        );
      },
    },
  };
}

function maxHeightClass(tall: boolean | "window"): string {
  if (tall === "window")
    return "max-h-(--radix-popover-content-available-height)";
  return tall
    ? "max-h-[min(30rem,var(--radix-popover-content-available-height))]"
    : "max-h-[min(26rem,var(--radix-popover-content-available-height))]";
}

export function ChannelSubmenu(props: {
  readonly anchor: HTMLElement;
  readonly name: string;
  readonly title: ReactNode;
  readonly children: ReactNode;
  readonly footer: ReactNode;
  readonly onClose: () => void;
  readonly checkingName?: boolean;
  /**
   * Takes more of the window's height before it scrolls; "window" takes all
   * that is free.
   */
  readonly tall?: boolean | "window";
}): ReactNode {
  const { anchor, name, onClose } = props;
  const dialog = anchor.closest<HTMLElement>('[data-slot="dialog-content"]');
  const reference = useMemo(
    () =>
      submenuAnchor(
        anchor,
        anchor.closest<HTMLElement>("[data-bot-editor]") ?? anchor,
      ),
    [anchor],
  );
  const outside = useRef(false);
  const entered = useRef(false);
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverAnchor virtualRef={reference} />
      <PopoverContent
        container={dialog}
        data-channel-submenu=""
        aria-label={name}
        layout="panel"
        side="right"
        sideOffset={GAP}
        align="start"
        sticky="always"
        collisionPadding={GUTTER}
        className={cn(
          // What is left beside the editor, which is 38.5rem wide and centred.
          "w-[clamp(19rem,calc(50dvw-19.25rem-20px),25rem)] max-w-[calc(100dvw-1.5rem)]",
          maxHeightClass(props.tall ?? false),
        )}
        onInteractOutside={(event) => {
          // The dialog taking back a focus this menu lost: the person stayed.
          if (event.defaultPrevented) return;
          // The dialog's first focus as it opens, and the "⋯" menu that is
          // still closing, move the focus without the person leaving.
          if (
            event.detail.originalEvent.type === "focusin" &&
            !(
              entered.current &&
              event.target instanceof Node &&
              dialog?.contains(event.target)
            )
          ) {
            event.preventDefault();
            return;
          }
          // These controls coordinate their own transition with the name
          // check. Dismissing on pointerdown could disable them before click.
          if (
            props.checkingName &&
            event.target instanceof Element &&
            event.target.closest("[data-check-mention]")
          ) {
            event.preventDefault();
            // A press on another row or tab moves on from this menu: its
            // close must not take focus back from that control.
            if (!anchor.contains(event.target)) outside.current = true;
            return;
          }
          // The row's own controls, its switch among them, act beside the
          // open menu.
          if (
            event.target instanceof Node &&
            anchor.parentElement?.contains(event.target)
          )
            event.preventDefault();
          else outside.current = true;
        }}
        // Focus back inside means the person stayed, as when a refused
        // check refocuses the name: this menu's own close returns to the row.
        onFocusCapture={() => {
          outside.current = false;
          entered.current = true;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (
            !outside.current &&
            anchor.isConnected &&
            !dialog?.querySelector("[data-channel-submenu]")
          )
            anchor.focus({ preventScroll: true });
        }}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
          {props.title}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Close ${name}`}
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </header>
        <div
          data-channel-scroll=""
          className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain p-3"
        >
          {props.children}
        </div>
        {props.footer === null ? null : (
          <footer className="flex shrink-0 items-center border-t bg-foreground/3 px-3 py-2">
            {props.footer}
          </footer>
        )}
      </PopoverContent>
    </Popover>
  );
}
