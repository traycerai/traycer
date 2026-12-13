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
import { createPortal, flushSync } from "react-dom";
import {
  CourierActionLineContext,
  type CourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

/**
 * `fade`: a tap on the message again or elsewhere, or Escape. `now`: a tap on
 * another message took the actions, the list scrolled, or nowhere in view was
 * clear for them.
 */
type CourierTouchRelease = "fade" | "now";

/** A message that can show its actions here, as its touch line registers it. */
interface CourierTouchEntry {
  readonly bubble: HTMLElement;
  /** Its strip while it shows, which the keyboard moves into and out of. */
  strip: HTMLElement | null;
}

/**
 * Which message's actions show on a touch screen: one message at a time in a
 * conversation, the one last tapped. Each message hears only about itself.
 */
interface CourierTouchSelection {
  readonly subscribe: (key: string, listener: () => void) => () => void;
  /** Every change, for a strip still fading out. */
  readonly subscribeAll: (listener: () => void) => () => void;
  readonly selected: () => string | null;
  /** How the last message let go. */
  readonly leftBy: () => CourierTouchRelease;
  readonly select: (key: string) => void;
  /** Lets `key` go, if it is the one selected. */
  readonly release: (key: string, how: CourierTouchRelease) => void;
  readonly register: (key: string, entry: CourierTouchEntry) => () => void;
  readonly entry: (key: string) => CourierTouchEntry | null;
  /** The message whose bubble is `element`, if it registered. */
  readonly keyOf: (element: Element) => string | null;
}

function createCourierTouchSelection(): CourierTouchSelection {
  let selected: string | null = null;
  let leftBy: CourierTouchRelease = "now";
  const byKey = new Map<string, Set<() => void>>();
  const all = new Set<() => void>();
  const entries = new Map<string, CourierTouchEntry>();
  const keys = new WeakMap<Element, string>();
  const emit = (changed: ReadonlyArray<string | null>): void => {
    for (const key of changed) {
      if (key === null) continue;
      for (const listener of byKey.get(key) ?? []) listener();
    }
    for (const listener of all) listener();
  };
  return {
    subscribe: (key, listener) => {
      const listeners = byKey.get(key) ?? new Set();
      listeners.add(listener);
      byKey.set(key, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) byKey.delete(key);
      };
    },
    subscribeAll: (listener) => {
      all.add(listener);
      return () => {
        all.delete(listener);
      };
    },
    selected: () => selected,
    leftBy: () => leftBy,
    select: (key) => {
      if (selected === key) return;
      const before = selected;
      selected = key;
      leftBy = "now";
      emit([before, key]);
    },
    release: (key, how) => {
      if (selected !== key) return;
      selected = null;
      leftBy = how;
      emit([key]);
    },
    register: (key, entry) => {
      entries.set(key, entry);
      keys.set(entry.bubble, key);
      return () => {
        if (entries.get(key) === entry) entries.delete(key);
        keys.delete(entry.bubble);
      };
    },
    entry: (key) => entries.get(key) ?? null,
    keyOf: (element) => keys.get(element) ?? null,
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

/** The element a bubble and its actions are one group in. */
const BUBBLE_GROUP = "[data-courier-bubble-group]";

/** The bubble's own box, the part a tap selects the message from. */
const BUBBLE_BOX = "[data-courier-bubble-box]";

/** A strip of actions in the layer, which carries its message's key. */
const STRIP = "[data-courier-touch-key]";

/** What a tap completes on rather than selecting the message. */
const INTERACTIVE =
  'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [contenteditable="true"]';

/** A card or menu opened from one of the actions, drawn outside the strip. */
const POPPER = "[data-radix-popper-content-wrapper]";

/** A press held this long is a long press, which selects text, not the message. */
const LONG_PRESS_MS = 500;

/**
 * Around a conversation's list: the layer a tapped message's actions are
 * drawn in, over the list and outside its rows, which paint only inside
 * their own boxes, so the actions never take a row's room or move one. It
 * covers the list's box; the actions in it take taps, the rest of it none.
 *
 * One set of listeners for the whole conversation, not one per message: a
 * completed tap on a bubble's own words selects it, or lets it go when it is
 * selected, while a tap on anything a tap completes on (a link, the thread's
 * chip, a card's button) is left to it. A key reaches the actions from a
 * focused bubble: Enter or Space shows them and moves to the first, the
 * arrow keys, Home and End move along them, and Escape takes them away and
 * returns to the bubble. Tab or Shift+Tab in them takes them away and hands
 * the key back to the bubble, from which the browser moves on as it would,
 * through the message's own links and chips.
 */
export function CourierTouchLayer(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [selection] = useState(createCourierTouchSelection);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const value = useMemo(() => ({ selection, layer }), [layer, selection]);
  useLayoutEffect(() => {
    const root = layer?.parentElement ?? null;
    if (layer === null || root === null) return;
    let pressedAt: number | null = null;
    const onPress = (event: PointerEvent): void => {
      pressedAt = event.timeStamp;
    };
    // A press the browser took over (a drag that scrolled) is no long press.
    const onCancel = (): void => {
      pressedAt = null;
    };
    const onTap = (event: MouseEvent): void => {
      const target = event.target;
      // A press long enough to be a long press selects text, not the message;
      // a click a key or assistive technology made has no press.
      const held =
        pressedAt !== null && event.timeStamp - pressedAt > LONG_PRESS_MS;
      pressedAt = null;
      if (!(target instanceof Element) || held) return;
      if (target.closest(INTERACTIVE) !== null) return;
      const box = target.closest(BUBBLE_BOX);
      const key = box === null ? null : selection.keyOf(box);
      if (key === null) return;
      const text = window.getSelection();
      if (text !== null && !text.isCollapsed) return;
      toggle(selection, key);
    };
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const key = selection.keyOf(target);
      if (key !== null) onBubbleKey(selection, key, event);
      else onStripKey(selection, target, event);
    };
    root.addEventListener("pointerdown", onPress, true);
    root.addEventListener("pointercancel", onCancel, true);
    root.addEventListener("click", onTap);
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("pointerdown", onPress, true);
      root.removeEventListener("pointercancel", onCancel, true);
      root.removeEventListener("click", onTap);
      root.removeEventListener("keydown", onKey);
    };
  }, [layer, selection]);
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

function toggle(selection: CourierTouchSelection, key: string): void {
  if (selection.selected() === key) selection.release(key, "fade");
  else selection.select(key);
}

/** Enter or Space on a focused bubble shows its actions and moves to the first. */
function onBubbleKey(
  selection: CourierTouchSelection,
  key: string,
  event: KeyboardEvent,
): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (selection.selected() === key) {
    selection.release(key, "fade");
    return;
  }
  // Drawn now, so the focus lands in it.
  flushSync(() => {
    selection.select(key);
  });
  selection.entry(key)?.strip?.querySelector("button")?.focus();
}

/**
 * A key in a strip, a toolbar: the arrow keys, Home and End move along its
 * actions; Escape takes them away and returns to the bubble; Tab or
 * Shift+Tab takes them away and returns to the bubble without stopping the
 * key, so the browser moves on from the bubble as it would.
 */
function onStripKey(
  selection: CourierTouchSelection,
  target: HTMLElement,
  event: KeyboardEvent,
): void {
  const strip = target.closest(STRIP);
  const key = strip?.getAttribute("data-courier-touch-key") ?? null;
  const entry = key === null ? null : selection.entry(key);
  if (strip === null || key === null || entry === null) return;
  if (event.key === "Escape" || event.key === "Tab") {
    if (event.key === "Escape") event.preventDefault();
    selection.release(key, event.key === "Tab" ? "now" : "fade");
    entry.bubble.focus({ preventScroll: true });
    return;
  }
  const buttons = [...strip.querySelectorAll("button")];
  const at = buttons.indexOf(target as HTMLButtonElement);
  if (at < 0) return;
  const next = toolbarStep(event.key, at, buttons.length);
  if (next === null) return;
  event.preventDefault();
  buttons[next]?.focus();
}

/** Where an arrow key, Home or End moves to along `count` actions, wrapping. */
function toolbarStep(key: string, at: number, count: number): number | null {
  if (key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowLeft") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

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
    (listener) => selection.subscribe(key, listener),
    () => selection.selected() === key,
    () => false,
  );
  const [fading, setFading] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const entryRef = useRef<CourierTouchEntry | null>(null);
  const [place, setPlace] = useState<TouchPlace | null>(null);

  // Known to the conversation's one set of listeners by its bubble.
  useLayoutEffect(() => {
    if (bubble === null) return;
    const entry: CourierTouchEntry = { bubble, strip: null };
    entryRef.current = entry;
    const unregister = selection.register(key, entry);
    // Space on it shows or hides its actions, so the chat does not scroll.
    bubble.setAttribute("data-space-activates", "");
    return () => {
      bubble.removeAttribute("data-space-activates");
      unregister();
      entryRef.current = null;
      selection.release(key, "now");
    };
  }, [bubble, key, selection]);

  // Selected: the bubble shows its ring, and a tap elsewhere, a scroll, a
  // key's focus moving off it or Escape lets the message go. A tap or the
  // focus in its own details card does not.
  useLayoutEffect(() => {
    if (!selected || bubble === null) return;
    const group = bubble.closest(BUBBLE_GROUP);
    group?.setAttribute("data-courier-selected", "");
    const scroller = scrollParent(bubble);
    const ours = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      (bubble.contains(target) ||
        stripRef.current?.contains(target) === true ||
        (target instanceof Element && target.closest(POPPER) !== null));
    const onOutside = (event: PointerEvent): void => {
      if (ours(event.target)) return;
      // A tap on another message takes the actions there at once.
      const other =
        event.target instanceof Element &&
        event.target.closest(BUBBLE_GROUP) !== null;
      selection.release(key, other ? "now" : "fade");
    };
    const onFocus = (event: FocusEvent): void => {
      if (!ours(event.target)) selection.release(key, "fade");
    };
    const onScroll = (): void => {
      selection.release(key, "now");
    };
    // Escape in the details card closes the card alone; the next takes the
    // actions away. In the strip the conversation's own listener takes it.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (ours(event.target) && !bubble.contains(event.target as Node)) return;
      selection.release(key, "fade");
    };
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      group?.removeAttribute("data-courier-selected");
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [bubble, key, selected, selection]);

  // Let go by a tap or Escape it fades out; taken by another message or a
  // scroll it is gone at once, and so is a strip still fading when another
  // message is selected, so only one shows.
  const [wasSelected, setWasSelected] = useState(selected);
  if (wasSelected !== selected) {
    setWasSelected(selected);
    setFading(
      !selected && selection.leftBy() === "fade" && !prefersReducedMotion(),
    );
    if (selected) setPlace(null);
  }
  useLayoutEffect(() => {
    if (!fading) return;
    return selection.subscribeAll(() => {
      if (selection.selected() !== null) setFading(false);
    });
  }, [fading, selection]);

  // Placed before it paints from the strip's own size, and again whenever
  // that, the bubble, its actions, the list, the message box over the list's
  // foot or the keyboard change while it shows. Where nowhere in view is
  // clear for it, the message lets go rather than cover a control.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!selected || strip === null || bubble === null || column === null) {
      return;
    }
    const entry = entryRef.current;
    if (entry !== null) entry.strip = strip;
    const scroller = scrollParent(bubble);
    const measure = (inCommit: boolean): void => {
      // A toolbar: its actions are reached from the bubble and by the arrow
      // keys, never by Tab from elsewhere in the page.
      for (const button of strip.querySelectorAll("button")) {
        button.tabIndex = -1;
      }
      const next = placeTouchStrip({
        bubble,
        column,
        layer,
        scroller,
        strip,
        end,
      });
      if (next === null) {
        selection.release(key, "now");
        return;
      }
      if (inCommit) setPlace(next);
      else
        flushSync(() => {
          setPlace(next);
        });
    };
    const measureNow = (): void => {
      measure(false);
    };
    measure(true);
    const sizes = new ResizeObserver(measureNow);
    sizes.observe(bubble);
    sizes.observe(layer);
    if (scroller !== null) sizes.observe(scroller);
    const actions = new MutationObserver(measureNow);
    actions.observe(strip, { childList: true, subtree: true });
    const inset = new MutationObserver(measureNow);
    if (scroller !== null) {
      inset.observe(scroller, { attributes: true, attributeFilter: ["style"] });
    }
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", measureNow);
    viewport?.addEventListener("scroll", measureNow);
    window.addEventListener("resize", measureNow);
    return () => {
      if (entry !== null) entry.strip = null;
      sizes.disconnect();
      actions.disconnect();
      inset.disconnect();
      viewport?.removeEventListener("resize", measureNow);
      viewport?.removeEventListener("scroll", measureNow);
      window.removeEventListener("resize", measureNow);
    };
  }, [bubble, column, end, key, layer, selected, selection]);

  if (!selected && !fading) return null;
  return createPortal(
    <CourierActionLineContext value={TOUCH_LINE}>
      <TooltipsSuppressedProvider value>
        <div
          ref={stripRef}
          data-testid="courier-bubble-line"
          data-courier-touch-key={key}
          role="toolbar"
          aria-label="Message actions"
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
            // where it was measured to where it stands. Its 44px buttons
            // give it its height.
            "absolute flex items-center px-0.75 transition-none [&_svg]:size-4",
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

/**
 * How far the strip stands off the bubble: 8px beside it, or on its edge 16px
 * in from the sender's side and 21px past the edge.
 */
const GAP_PX = 8;
const EDGE_INSET_PX = 16;
const EDGE_HANG_PX = 21;

/** The step the strip is moved by when looking for clear room in view. */
const HOLD_STEP_PX = 4;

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
 * The part of the conversation in view: the list's box, under the header and
 * above the message box over the list's foot, inside the window the keyboard
 * leaves, and across the layer's width.
 */
function visiblePane(scroller: HTMLElement | null, layer: HTMLElement): Band {
  const l = layer.getBoundingClientRect();
  const viewport = window.visualViewport;
  const viewTop = viewport === null ? 0 : viewport.offsetTop;
  const viewBottom =
    viewport === null
      ? window.innerHeight
      : viewport.offsetTop + viewport.height;
  const list = scroller?.getBoundingClientRect() ?? l;
  const inset =
    scroller === null
      ? Number.NaN
      : Number.parseFloat(
          getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
        );
  const foot = Number.isFinite(inset) ? inset : 0;
  return {
    left: l.left,
    right: l.right,
    top: Math.max(list.top, l.top, viewTop),
    bottom: Math.min(list.bottom - foot, l.bottom, viewBottom),
  };
}

/**
 * Where the strip stands, in the layer's coordinates, from its measured size:
 * wholly in view and over no control (a link, the thread's chip, a card's
 * button, the list's own controls). Beside the bubble when its column leaves
 * the strip and the 8px gap free, centred on the part of the bubble in view;
 * otherwise 16px in from the sender's edge, 21px past the bubble's bottom
 * edge, or its top edge; where neither is clear, held in view at the
 * bubble's nearest visible edge, moved off any control and any message's
 * words. `null` where nowhere in view is clear.
 */
function placeTouchStrip(input: {
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly layer: HTMLElement;
  readonly scroller: HTMLElement | null;
  readonly strip: HTMLElement;
  readonly end: boolean;
}): TouchPlace | null {
  const { end, layer } = input;
  const width = input.strip.offsetWidth;
  const height = input.strip.offsetHeight;
  const b = input.bubble.getBoundingClientRect();
  const c = input.column.getBoundingClientRect();
  const l = layer.getBoundingClientRect();
  const view = visiblePane(input.scroller, layer);
  const controls = controlsIn(layer, input.strip);
  const at = (kind: TouchPlacement, left: number, top: number): TouchPlace => ({
    kind,
    left: left - l.left,
    top: top - l.top,
  });
  const clear = (left: number, top: number): boolean => {
    const box = { left, right: left + width, top, bottom: top + height };
    return (
      box.left >= view.left &&
      box.right <= view.right &&
      box.top >= view.top &&
      box.bottom <= view.bottom &&
      !controls.some((control) => overlaps(box, control))
    );
  };
  const shownTop = Math.max(b.top, view.top);
  const shownBottom = Math.min(b.bottom, view.bottom);
  const room = end ? b.left - c.left : c.right - b.right;
  if (room >= width + GAP_PX) {
    const left = end ? b.left - GAP_PX - width : b.right + GAP_PX;
    const centre = Math.min(
      Math.max((b.top + b.bottom) / 2, shownTop + height / 2),
      shownBottom - height / 2,
    );
    const top = Math.min(
      Math.max(centre - height / 2, view.top),
      view.bottom - height,
    );
    if (clear(left, top)) return at("beside", left, top);
  }
  const anchored = end
    ? b.right - EDGE_INSET_PX - width
    : b.left + EDGE_INSET_PX;
  const left = Math.min(Math.max(anchored, view.left), view.right - width);
  const below = b.bottom + EDGE_HANG_PX - height;
  if (clear(left, below)) return at("below", left, below);
  const above = b.top - EDGE_HANG_PX;
  if (clear(left, above)) return at("above", left, above);
  // Held: over no control and no message's words either.
  const words = wordsIn(layer, view);
  const clearOfWords = (left: number, top: number): boolean => {
    const box = { left, right: left + width, top, bottom: top + height };
    return !words.some((line) => overlaps(box, line));
  };
  // Held in view from the bubble's nearest visible edge inwards (its bottom,
  // else its top, else the foot of the view), the first spot clear of every
  // control.
  const fromBottom = b.bottom <= view.bottom || b.top < view.top;
  // The band it may stand in touches the part of the bubble in view, even a
  // sliver shorter than the strip, and lies wholly in view.
  const lowest = Math.max(shownTop - height, view.top);
  const highest = Math.min(shownBottom, view.bottom - height);
  if (lowest > highest) return null;
  const first = fromBottom
    ? Math.min(below, view.bottom - height)
    : Math.max(above, view.top);
  const start = Math.min(Math.max(first, lowest), highest);
  // Nearest that edge first, then further out on either side.
  for (let step = 0; start - step >= lowest || start + step <= highest;) {
    const tops = fromBottom
      ? [start - step, start + step]
      : [start + step, start - step];
    for (const top of tops) {
      if (
        top >= lowest &&
        top <= highest &&
        clear(left, top) &&
        clearOfWords(left, top)
      ) {
        return at("held", left, top);
      }
    }
    step += HOLD_STEP_PX;
  }
  return null;
}

/** The lines of every message's words in view, which a held strip must not cover. */
function wordsIn(layer: HTMLElement, view: Band): ReadonlyArray<Band> {
  const root = layer.parentElement ?? layer;
  const range = document.createRange();
  const lines: Band[] = [];
  for (const bubble of root.querySelectorAll(
    "[data-courier-bubble], [data-courier-bubble-box]",
  )) {
    const box = bubble.getBoundingClientRect();
    if (box.bottom < view.top || box.top > view.bottom) continue;
    range.selectNodeContents(bubble);
    for (const line of range.getClientRects()) {
      if (line.width > 0 && line.height > 0) lines.push(line);
    }
  }
  return lines;
}

/** The controls in the conversation the strip's targets must not cover. */
function controlsIn(
  layer: HTMLElement,
  strip: HTMLElement,
): ReadonlyArray<Band> {
  const root = layer.parentElement ?? layer;
  const bands: Band[] = [];
  for (const control of root.querySelectorAll(INTERACTIVE)) {
    if (strip.contains(control)) continue;
    const rect = control.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    bands.push(rect);
  }
  return bands;
}
