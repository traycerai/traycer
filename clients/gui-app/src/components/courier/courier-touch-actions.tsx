import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  CourierActionLineContext,
  type CourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

/**
 * Which message's actions show on a touch screen: one message at a time in a
 * conversation, the one last tapped.
 */
interface CourierTouchSelection {
  readonly subscribe: (listener: () => void) => () => void;
  readonly selected: () => string | null;
  /** How the last message let go: faded out, or cleared at once. */
  readonly leftBy: () => CourierTouchRelease;
  readonly select: (key: string) => void;
  /** Lets `key` go, if it is the one selected. */
  readonly release: (key: string, how: CourierTouchRelease) => void;
}

/**
 * `fade`: a tap on the message again or elsewhere, or Escape. `now`: a tap on
 * another message took the actions, or the list scrolled.
 */
type CourierTouchRelease = "fade" | "now";

function createCourierTouchSelection(): CourierTouchSelection {
  let selected: string | null = null;
  let leftBy: CourierTouchRelease = "now";
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    selected: () => selected,
    leftBy: () => leftBy,
    select: (key) => {
      if (selected === key) return;
      selected = key;
      leftBy = "now";
      emit();
    },
    release: (key, how) => {
      if (selected !== key) return;
      selected = null;
      leftBy = how;
      emit();
    },
  };
}

interface CourierTouchLayerValue {
  readonly selection: CourierTouchSelection;
  /** The layer over the conversation the actions are drawn in. */
  readonly layer: HTMLElement | null;
}

const CourierTouchLayerContext = createContext<CourierTouchLayerValue | null>(
  null,
);

/**
 * Around a conversation's list: the layer a tapped message's actions are
 * drawn in, over the list and outside its rows, which paint only inside
 * their own boxes, so the actions never take a row's room or move one. It
 * covers the list's box; the actions in it take taps, the rest of it none.
 */
export function CourierTouchLayer(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [selection] = useState(createCourierTouchSelection);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const value = useMemo(() => ({ selection, layer }), [layer, selection]);
  return (
    <CourierTouchLayerContext value={value}>
      {props.children}
      <div
        ref={setLayer}
        data-testid="courier-touch-layer"
        className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      />
    </CourierTouchLayerContext>
  );
}

/** The element a bubble and its actions are one group in. */
const BUBBLE_GROUP = "[data-courier-bubble-group]";

/** What a tap completes on rather than selecting the message. */
const INTERACTIVE =
  'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [contenteditable="true"]';

/** A card or menu opened from one of the actions, drawn outside the strip. */
const POPPER = "[data-radix-popper-content-wrapper]";

/** A press held this long is a long press, which selects text, not the message. */
const LONG_PRESS_MS = 500;

/**
 * The actions' sizes on a touch screen: 44px targets with no gap and 3px at
 * each end, 8px off the bubble when they stand beside it, 16px in from the
 * sender's edge and 21px past the bubble's edge when they stand on it.
 */
const TARGET_PX = 44;
const GAP_PX = 8;
const EDGE_INSET_PX = 16;
const EDGE_HANG_PX = 21;

const TOUCH_LINE: CourierActionLine = {
  size: "icon-sm-touch",
  tooltipBoundary: null,
};

/** Where the strip stands: beside the bubble, on its bottom or top edge, or held in view. */
type TouchPlacement = "beside" | "below" | "above" | "held";

interface TouchPlace {
  readonly kind: TouchPlacement;
  readonly left: number;
  readonly top: number;
}

/**
 * A message's actions on a touch screen: nothing until the message is tapped,
 * then one strip of 44px targets over the conversation, beside the bubble
 * where its column leaves room for it, otherwise on the bubble's bottom edge,
 * or its top edge where the bottom would cross the message box, the keyboard
 * or another control. A tap on the message again, a tap anywhere else, a
 * scroll or Escape takes it away; a tap on another message moves it there.
 * Nothing in the list moves for it.
 */
export function CourierBubbleTouchLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
  readonly column: HTMLElement | null;
}): ReactNode {
  const context = use(CourierTouchLayerContext);
  if (context === null || context.layer === null) return null;
  return (
    <TouchLine
      align={props.align}
      actions={props.actions}
      bubble={props.bubble}
      column={props.column}
      selection={context.selection}
      layer={context.layer}
    />
  );
}

function TouchLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
  readonly column: HTMLElement | null;
  readonly selection: CourierTouchSelection;
  readonly layer: HTMLElement;
}): ReactNode {
  const { bubble, column, selection, layer } = props;
  const end = props.align === "end";
  const key = useId();
  const selected = useSyncExternalStore(
    selection.subscribe,
    () => selection.selected() === key,
    () => false,
  );
  const [fading, setFading] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<TouchPlace | null>(null);

  // A completed tap on the bubble's own words selects the message, or lets it
  // go when it is the one selected. A link, the thread's chip or any other
  // control in it completes as it would, and a drag, a long press or a text
  // selection selects nothing.
  useLayoutEffect(() => {
    if (bubble === null) return;
    let pressedAt = 0;
    const onPress = (event: PointerEvent): void => {
      pressedAt = event.timeStamp;
    };
    const onTap = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(INTERACTIVE) !== null) return;
      if (event.timeStamp - pressedAt > LONG_PRESS_MS) return;
      const text = window.getSelection();
      if (text !== null && !text.isCollapsed) return;
      if (selection.selected() === key) selection.release(key, "fade");
      else selection.select(key);
    };
    bubble.addEventListener("pointerdown", onPress);
    bubble.addEventListener("click", onTap);
    return () => {
      bubble.removeEventListener("pointerdown", onPress);
      bubble.removeEventListener("click", onTap);
      selection.release(key, "now");
    };
  }, [bubble, key, selection]);

  // Selected: the bubble shows its ring, and a tap elsewhere, a scroll or
  // Escape lets the message go. A tap in its own details card does not.
  useLayoutEffect(() => {
    if (!selected || bubble === null) return;
    const group = bubble.closest(BUBBLE_GROUP);
    group?.setAttribute("data-courier-selected", "");
    const scroller = scrollParent(bubble);
    const onOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (bubble.contains(target)) return;
      if (stripRef.current?.contains(target) === true) return;
      if (target instanceof Element && target.closest(POPPER) !== null) {
        return;
      }
      // A tap on another message takes the actions there at once.
      const other =
        target instanceof Element && target.closest(BUBBLE_GROUP) !== null;
      selection.release(key, other ? "now" : "fade");
    };
    const onScroll = (): void => {
      selection.release(key, "now");
    };
    // Escape in the details card closes the card alone; the next takes the
    // actions away.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (
        event.target instanceof Element &&
        event.target.closest(POPPER) !== null
      ) {
        return;
      }
      selection.release(key, "fade");
    };
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onKey);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      group?.removeAttribute("data-courier-selected");
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("keydown", onKey);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [bubble, key, selected, selection]);

  // Let go by a tap or Escape it fades out; taken by another message or a
  // scroll it is gone at once.
  const [wasSelected, setWasSelected] = useState(selected);
  if (wasSelected !== selected) {
    setWasSelected(selected);
    setFading(
      !selected && selection.leftBy() === "fade" && !prefersReducedMotion(),
    );
    if (selected) setPlace(null);
  }

  // Placed before it paints, from the strip's own width, and again when the
  // bubble or the list changes size while it shows.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!selected || strip === null || bubble === null || column === null) {
      return;
    }
    const scroller = scrollParent(bubble);
    const measure = (): void => {
      setPlace(
        placeTouchStrip({
          bubble,
          column,
          layer,
          scroller,
          width: strip.offsetWidth,
          end,
        }),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bubble);
    observer.observe(layer);
    return () => {
      observer.disconnect();
    };
  }, [bubble, column, end, layer, selected]);

  if (!selected && !fading) return null;
  return createPortal(
    <CourierActionLineContext value={TOUCH_LINE}>
      <TooltipsSuppressedProvider value>
        <div
          ref={stripRef}
          data-testid="courier-bubble-line"
          data-placement={place?.kind}
          onAnimationEnd={() => {
            if (!selected) setFading(false);
          }}
          style={
            place === null ? undefined : { left: place.left, top: place.top }
          }
          className={cn(
            // Only its opacity moves: the duration below times the fade, and
            // with no transition of its own the strip would also glide from
            // where it was measured to where it stands.
            "absolute flex h-11 items-center px-0.75 transition-none [&_svg]:size-4",
            // Measured before it paints, then placed.
            place === null && "invisible top-0 left-0",
            selected
              ? "pointer-events-auto ease-out motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150"
              : "pointer-events-none ease-in [animation-fill-mode:forwards] motion-safe:animate-out motion-safe:fade-out-0 motion-safe:duration-100",
            place?.kind === "beside" ? BESIDE_SURFACE : EDGE_SURFACE,
          )}
        >
          <div
            data-testid="courier-bubble-actions"
            className="flex items-center"
          >
            {props.actions}
          </div>
        </div>
      </TooltipsSuppressedProvider>
    </CourierActionLineContext>,
    layer,
  );
}

/** Beside the bubble the whole strip is painted, as a card. */
const BESIDE_SURFACE =
  "rounded-lg bg-background text-muted-foreground ring-1 ring-input ring-inset";

/**
 * On the bubble's edge only the middle 22px of the 44px targets is painted,
 * the float a mouse sees there, so the strip reads as small while its targets
 * stay a finger's size.
 */
const EDGE_SURFACE = cn(
  "text-foreground/78",
  "before:absolute before:inset-x-0 before:inset-y-2.75 before:-z-10 before:rounded-[0.375rem] before:bg-background before:shadow-[0_1px_3px_rgb(0_0_0/0.16),0_0_2px_rgb(0_0_0/0.10)] dark:before:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--background))]",
  "isolate",
);

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow === "auto" || overflow === "scroll") return at;
  }
  return null;
}

interface Band {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function overlaps(a: Band, b: Band): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/**
 * The part of the list in view: under the conversation's header, above the
 * message box over the list's foot and above the keyboard.
 */
function visibleTranscript(scroller: HTMLElement | null): {
  readonly top: number;
  readonly bottom: number;
} {
  const viewport = window.visualViewport;
  const keyboardTop =
    viewport === null
      ? window.innerHeight
      : viewport.offsetTop + viewport.height;
  if (scroller === null) return { top: 0, bottom: keyboardTop };
  const rect = scroller.getBoundingClientRect();
  const inset = Number.parseFloat(
    getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
  );
  const foot = Number.isFinite(inset) ? inset : 0;
  return {
    top: Math.max(rect.top, 0),
    bottom: Math.min(rect.bottom - foot, keyboardTop),
  };
}

/**
 * Where the strip stands, in the layer's coordinates. Beside the bubble when
 * its column leaves the strip and the 8px gap free, centred on the part of
 * the bubble in view. Otherwise 16px in from the sender's edge, 21px past the
 * bubble's bottom edge, or its top edge where the bottom would cross the
 * message box, the keyboard or a control (a link, the thread's chip, a card's
 * button); where neither edge is clear, held in view at the bubble's nearest
 * visible edge.
 */
function placeTouchStrip(input: {
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly layer: HTMLElement;
  readonly scroller: HTMLElement | null;
  readonly width: number;
  readonly end: boolean;
}): TouchPlace {
  const { width, end } = input;
  const b = input.bubble.getBoundingClientRect();
  const c = input.column.getBoundingClientRect();
  const l = input.layer.getBoundingClientRect();
  const view = visibleTranscript(input.scroller);
  const at = (kind: TouchPlacement, left: number, top: number): TouchPlace => ({
    kind,
    left: left - l.left,
    top: top - l.top,
  });
  const room = end ? b.left - c.left : c.right - b.right;
  if (room >= width + GAP_PX) {
    const left = end ? b.left - GAP_PX - width : b.right + GAP_PX;
    const half = TARGET_PX / 2;
    let centre = (b.top + b.bottom) / 2;
    const low = Math.max(b.top, view.top) + half;
    const high = Math.min(b.bottom, view.bottom) - half;
    if (low <= high) centre = Math.min(Math.max(centre, low), high);
    return at("beside", left, centre - half);
  }
  const anchored = end
    ? b.right - EDGE_INSET_PX - width
    : b.left + EDGE_INSET_PX;
  const left = Math.min(Math.max(anchored, l.left), l.right - width);
  const controls = controlsNear(input.scroller, input.bubble);
  const clear = (top: number): boolean => {
    const box = { left, right: left + width, top, bottom: top + TARGET_PX };
    return (
      box.top >= view.top &&
      box.bottom <= view.bottom &&
      !controls.some((control) => overlaps(box, control))
    );
  };
  const below = b.bottom + EDGE_HANG_PX - TARGET_PX;
  if (clear(below)) return at("below", left, below);
  const above = b.top - EDGE_HANG_PX;
  if (clear(above)) return at("above", left, above);
  const held =
    b.bottom > view.bottom
      ? view.bottom - TARGET_PX
      : Math.max(Math.min(below, view.bottom - TARGET_PX), view.top);
  return at("held", left, held);
}

/** The controls in the list the strip's targets must not cover. */
function controlsNear(
  scroller: HTMLElement | null,
  bubble: HTMLElement,
): ReadonlyArray<Band> {
  const root = scroller ?? bubble;
  const bands: Band[] = [];
  for (const control of root.querySelectorAll(INTERACTIVE)) {
    const rect = control.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    bands.push(rect);
  }
  return bands;
}
