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
// The row's trailing switch or menu button and its inset.
const ROW_CONTROLS = 48;

// Leave the first third of the editor free for the service names. The row
// supplies the height and follows its scroller, even when the panel is portalled.
function submenuAnchor(row: HTMLElement, editor: HTMLElement | null) {
  if (editor === null) return { current: row };
  return {
    current: {
      contextElement: row,
      getBoundingClientRect() {
        const { left, width } = editor.getBoundingClientRect();
        const { top, height } = row.getBoundingClientRect();
        return new DOMRect(left + width / 3, top, 0, height);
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
  const editor = anchor.closest<HTMLElement>("[data-bot-editor]");
  // The tab panel itself scrolls with the rows. Its enclosing tabs stay put.
  const tabs = editor?.querySelector<HTMLElement>('[role="tablist"]');
  const reference = useMemo(
    () => submenuAnchor(anchor, editor),
    [anchor, editor],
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
        collisionBoundary={tabs?.parentElement ?? editor ?? undefined}
        collisionPadding={
          tabs ? { top: tabs.offsetHeight + GAP, right: ROW_CONTROLS } : GUTTER
        }
        className={cn(
          "w-84 max-w-(--radix-popover-content-available-width)",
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
