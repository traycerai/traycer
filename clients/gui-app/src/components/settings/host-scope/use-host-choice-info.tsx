import {
  useCallback,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HOVER_CARD_OPEN_DELAY_MS } from "@/components/ui/hover-card";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { hostNameFromLabel } from "@/lib/host/host-name";
import { HostChoiceInfoContent } from "./host-choice-info-content";
import type { HostChoice } from "./host-choice-model";
import { HOST_SWITCHER_LIST_ATTRIBUTE } from "./host-switcher-portal";

const CLOSE_DELAY_MS = 150;
const CARD_GAP = 8;
const MIN_SIDE_ROOM = 226;

interface Inspection {
  readonly choice: HostChoice;
  readonly button: HTMLButtonElement;
  readonly mode:
    | "waiting"
    | "hover"
    | "pinned"
    | "keyboard"
    | { readonly leavingAt: number };
}

function detailsLabel(choice: HostChoice): string {
  return `Details for ${hostNameFromLabel(choice.name, choice.hostId)}`;
}

function canHover(event: ReactPointerEvent): boolean {
  return (
    event.pointerType === "mouse" ||
    (event.pointerType === "pen" && event.buttons === 0)
  );
}

// The flipped card can be a whole row away from the icon. Extend the grace
// period only while the pointer moves toward the card, never while idle.
function allowPassage(card: HTMLElement, startX: number, dismiss: () => void) {
  const bounds = card.getBoundingClientRect();
  const distance = (x: number) =>
    Math.max(bounds.left - x, x - bounds.right, 0);
  let previous = distance(startX);
  let timer = window.setTimeout(dismiss, CLOSE_DELAY_MS);
  function move(event: PointerEvent) {
    const next = distance(event.clientX);
    if (
      next < previous &&
      event.clientY >= bounds.top &&
      event.clientY <= bounds.bottom
    ) {
      window.clearTimeout(timer);
      timer = window.setTimeout(dismiss, CLOSE_DELAY_MS);
    }
    previous = next;
  }
  const doc = card.ownerDocument;
  doc.addEventListener("pointermove", move);
  return () => {
    doc.removeEventListener("pointermove", move);
    window.clearTimeout(timer);
  };
}

interface HostChoiceInfoProps {
  readonly rows: readonly HostChoice[];
  readonly getRowDetails?: (choice: HostChoice) => string | null;
  readonly onInspect: () => void;
}

export function useHostChoiceInfo({
  rows,
  getRowDetails,
  onInspect,
}: HostChoiceInfoProps) {
  const id = useId();
  const detailsId = `${id}-details`;
  const panel = useRef<HTMLDivElement>(null);
  const insets = useSafeAreaCollisionPadding();
  const [target, setTarget] = useState<Inspection | null>(null);
  const dismiss = useCallback(() => setTarget(null), []);
  const buttonId = (choice: HostChoice) =>
    `${id}-${encodeURIComponent(choice.hostId)}`;

  // Follow live facts, but never carry an inspection across a replacement.
  const live =
    target &&
    rows.find(
      (row) =>
        row.hostId === target.choice.hostId &&
        row.ownerKey === target.choice.ownerKey &&
        row.kind === target.choice.kind &&
        row.qualifiers?.registeredAt === target.choice.qualifiers?.registeredAt,
    );
  if (target && !live) setTarget(null);
  const open = target?.mode === "waiting" ? null : live;
  const button = target?.button;
  const anchor = useMemo(
    () =>
      button && {
        current: {
          contextElement: button,
          getBoundingClientRect() {
            const row = button.parentElement ?? button;
            const rect = row.getBoundingClientRect();
            const popup =
              row.closest(
                `[${HOST_SWITCHER_LIST_ATTRIBUTE}], [data-slot="popover-content"], [data-slot="dropdown-menu-sub-content"], [data-slot="dropdown-menu-content"], [data-slot="sheet-content"]`,
              ) ??
              row.closest('[role="listbox"]') ??
              row;
            const bounds = popup.getBoundingClientRect();
            const width = row.ownerDocument.documentElement.clientWidth;
            const room = Math.max(
              bounds.left - insets.left,
              width - bounds.right - insets.right,
            );
            // Keep the card outside the picker with its center on the row.
            // In a narrow sheet only the space beside the icon is usable.
            if (room < MIN_SIDE_ROOM + 2 * CARD_GAP)
              return button.getBoundingClientRect();
            return new DOMRect(
              bounds.left,
              rect.top,
              bounds.width,
              rect.height,
            );
          },
        },
      },
    [button, insets],
  );

  const reveal = useEffectEvent((pending: Inspection) => {
    if (!pending.button.isConnected) return dismiss();
    onInspect();
    setTarget({ ...pending, mode: "hover" });
  });
  useLayoutEffect(() => {
    if (!target) return;
    if (target.mode === "waiting") {
      const timer = window.setTimeout(
        () => reveal(target),
        HOVER_CARD_OPEN_DELAY_MS,
      );
      return () => window.clearTimeout(timer);
    }
    if (typeof target.mode === "object" && panel.current)
      return allowPassage(panel.current, target.mode.leavingAt, dismiss);
  }, [target, dismiss]);

  useLayoutEffect(() => {
    if (!button) return;
    const cancelOnScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(button))
        dismiss();
    };
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", cancelOnScroll, true);
    return () => {
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", cancelOnScroll, true);
    };
  }, [button, dismiss]);

  function pin(
    choice: HostChoice,
    element: HTMLButtonElement,
    mode: "pinned" | "keyboard",
  ) {
    onInspect();
    setTarget({ choice, button: element, mode });
  }

  function showForKeyboard(choice: HostChoice) {
    const element = document.getElementById(buttonId(choice));
    if (element instanceof HTMLButtonElement) pin(choice, element, "keyboard");
  }

  function scrollPage(key: "PageUp" | "PageDown") {
    const card = panel.current;
    if (!card) return;
    // Leave a little overlap so a line split at the edge remains readable.
    card.scrollTop += card.clientHeight * (key === "PageUp" ? -0.9 : 0.9);
  }

  function handleInfoKey(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || event.key === "Tab") dismiss();
    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      scrollPage(event.key);
    }
  }

  function keepOpen() {
    // A direct move from the button to the card batches leave and enter.
    setTarget((current) =>
      current && typeof current.mode === "object"
        ? { ...current, mode: "hover" }
        : current,
    );
  }

  function leave(event: ReactPointerEvent) {
    if (!target || !canHover(event)) return;
    if (target.mode === "waiting") dismiss();
    if (target.mode === "hover")
      setTarget({ ...target, mode: { leavingAt: event.clientX } });
  }

  function trigger(choice: HostChoice): ReactNode {
    const expanded = open?.hostId === choice.hostId;
    return (
      <button
        type="button"
        id={buttonId(choice)}
        data-slot="host-choice-info"
        tabIndex={-1}
        aria-label={detailsLabel(choice)}
        aria-haspopup="dialog"
        aria-controls={expanded ? id : undefined}
        aria-expanded={expanded}
        className="inline-flex size-7.5 shrink-0 cursor-help items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/host-choice:opacity-100 group-focus-within/host-choice:opacity-100 group-data-[highlighted=true]/host-choice:opacity-100 hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-primary/10 aria-expanded:text-primary aria-expanded:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none"
        onPointerEnter={(event) => {
          if (!canHover(event)) return;
          if (expanded) keepOpen();
          else
            setTarget({ choice, button: event.currentTarget, mode: "waiting" });
        }}
        onPointerLeave={leave}
        onPointerCancel={dismiss}
        onMouseDown={(event) => event.preventDefault()}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible"))
            pin(choice, event.currentTarget, "pinned");
        }}
        onBlur={(event) => {
          if (!panel.current?.contains(event.relatedTarget)) dismiss();
        }}
        onKeyDown={handleInfoKey}
        onClick={(event) => {
          event.stopPropagation();
          if (expanded) dismiss();
          else pin(choice, event.currentTarget, "pinned");
        }}
      >
        <Info aria-hidden className="size-4" />
      </button>
    );
  }

  const card =
    open && anchor ? (
      <Popover
        key={open.hostId}
        open
        onOpenChange={(next) => {
          if (!next) dismiss();
        }}
      >
        <PopoverAnchor virtualRef={anchor} />
        <PopoverContent
          ref={panel}
          id={id}
          data-slot="host-choice-card"
          {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}
          aria-label={detailsLabel(open)}
          className="relative max-w-[var(--radix-popover-content-available-width)]"
          side="right"
          sideOffset={CARD_GAP}
          collisionPadding={{
            top: insets.top + CARD_GAP,
            right: insets.right + CARD_GAP,
            bottom: insets.bottom + CARD_GAP,
            left: insets.left + CARD_GAP,
          }}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[data-slot="host-choice-info"]')
            )
              event.preventDefault();
          }}
          onPointerEnter={keepOpen}
          onPointerLeave={leave}
          onKeyDown={handleInfoKey}
          onClick={(event) => event.stopPropagation()}
        >
          <div id={detailsId}>
            <HostChoiceInfoContent
              choice={open}
              extra={getRowDetails?.(open) ?? null}
            />
          </div>
          <Button
            type="button"
            variant="muted"
            size="icon-sm-touch"
            className="absolute end-1.5 top-1.5 max-md:end-0 max-md:top-0 pointer-coarse:end-0 pointer-coarse:top-0"
            aria-label="Close details"
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={dismiss}
          >
            <X aria-hidden />
          </Button>
        </PopoverContent>
      </Popover>
    ) : null;

  return {
    trigger,
    card,
    detailsId: open ? detailsId : undefined,
    keyboardOrigin:
      target?.mode === "keyboard" && open ? target.choice : undefined,
    dismiss,
    inspecting: !!open,
    showForKeyboard,
    scrollPage,
  };
}
