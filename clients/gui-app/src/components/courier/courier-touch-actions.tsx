import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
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

/**
 * The room the docked strip takes at the conversation's foot, which "Jump to
 * latest" stands above (`--courier-touch-dock` on the layer's parent).
 */
interface CourierTouchDock {
  /** Lifts what stands above the strip by `px`, or lets it down with `null`. */
  readonly lift: (px: number | null) => void;
}

/**
 * The dock as the layer drives it. A lift let down while a press is held
 * waits for the press to end in its click: a tap on "Jump to latest" lets the
 * strip go, and the pill must not move from under the finger before its
 * click lands.
 */
interface CourierTouchDockControl extends CourierTouchDock {
  readonly attach: (root: HTMLElement | null) => void;
  readonly press: () => void;
  /** The press is over, or will be in `afterMs`. */
  readonly settle: (afterMs: number) => void;
}

/** The longest a tap's click trails its release: a double tap's wait. */
const CLICK_AFTER_RELEASE_MS = 400;

function createCourierTouchDock(): CourierTouchDockControl {
  let root: HTMLElement | null = null;
  let wanted: number | null = null;
  let pressing = false;
  let timer: number | null = null;
  const apply = (): void => {
    if (root === null) return;
    if (wanted === null) root.style.removeProperty(DOCK_PROPERTY);
    else root.style.setProperty(DOCK_PROPERTY, `${String(wanted)}px`);
  };
  const clearTimer = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  return {
    lift: (px) => {
      wanted = px;
      if (px !== null || !pressing) apply();
    },
    attach: (next) => {
      clearTimer();
      pressing = false;
      wanted = null;
      apply();
      root = next;
    },
    press: () => {
      clearTimer();
      pressing = true;
    },
    settle: (afterMs) => {
      clearTimer();
      timer = window.setTimeout(() => {
        timer = null;
        pressing = false;
        apply();
      }, afterMs);
    },
  };
}

interface CourierTouchLayerValue {
  readonly selection: CourierTouchSelection;
  readonly dock: CourierTouchDock;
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

/** The button a screen reader opens a message's actions with. */
const TRIGGER = "data-courier-touch-trigger";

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
 * through the message's own links and chips. A click with no press before it
 * (a screen reader's, or a switch's) acts as Enter does.
 */
export function CourierTouchLayer(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [selection] = useState(createCourierTouchSelection);
  const [dock] = useState(createCourierTouchDock);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const value = useMemo(
    () => ({ selection, dock, layer }),
    [dock, layer, selection],
  );
  useLayoutEffect(() => {
    const root = layer?.parentElement ?? null;
    if (layer === null || root === null) return;
    dock.attach(root);
    // Ahead of every other listener, so a press is known before anything it
    // lets go of lets the dock down; over once its click has been handled.
    const onPressStart = (): void => {
      dock.press();
    };
    const onPressEnd = (): void => {
      dock.settle(CLICK_AFTER_RELEASE_MS);
    };
    const onPressDone = (): void => {
      dock.settle(0);
    };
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
      const pressed = pressedAt !== null;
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
      if (pressed) toggle(selection, key);
      else activate(selection, key);
    };
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // A held Enter or Space acts once: its repeats would press the action
      // its first press moved to.
      if (event.repeat && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        return;
      }
      const key = selection.keyOf(target);
      if (key !== null) onBubbleKey(selection, key, event);
      else onStripKey(selection, target, event);
    };
    window.addEventListener("pointerdown", onPressStart, true);
    window.addEventListener("pointerup", onPressEnd, true);
    window.addEventListener("pointercancel", onPressDone, true);
    window.addEventListener("click", onPressDone);
    root.addEventListener("pointerdown", onPress, true);
    root.addEventListener("pointercancel", onCancel, true);
    root.addEventListener("click", onTap);
    root.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPressStart, true);
      window.removeEventListener("pointerup", onPressEnd, true);
      window.removeEventListener("pointercancel", onPressDone, true);
      window.removeEventListener("click", onPressDone);
      root.removeEventListener("pointerdown", onPress, true);
      root.removeEventListener("pointercancel", onCancel, true);
      root.removeEventListener("click", onTap);
      root.removeEventListener("keydown", onKey);
      dock.attach(null);
    };
  }, [dock, layer, selection]);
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
  activate(selection, key);
}

/**
 * Shows a message's actions and moves to the first, or takes them away when
 * they show: a key on the bubble, a screen reader's click, or its button.
 */
function activate(selection: CourierTouchSelection, key: string): void {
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

/**
 * A message's actions on a touch screen: nothing until the message is tapped
 * or a key opens them, then one strip of 44px targets docked at the foot of
 * the conversation in view, just above the message box, on the sender's side,
 * while the message shows its selection ring. "Jump to latest" stands above
 * it while it shows. Where the strip would cover a control of the selected
 * message (a link, a chip, "Show more"), it docks at the top of the
 * conversation instead. A tap on the message again, a tap anywhere else, a
 * scroll or Escape takes it away; selecting another message moves the ring.
 * Nothing in the list moves for it.
 *
 * A screen reader finds the actions by a button beside the message, which
 * opens them as Enter on the message does.
 */
export function CourierBubbleTouchLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
}): ReactNode {
  const context = use(CourierTouchLayerContext);
  if (context === null || context.layer === null) return null;
  return (
    <TouchLine
      align={props.align}
      actions={props.actions}
      bubble={props.bubble}
      selection={context.selection}
      dock={context.dock}
      layer={context.layer}
    />
  );
}

/** Where the strip stands: over the conversation's foot, or at its top. */
interface DockPlace {
  readonly edge: "bottom" | "top";
  /** From that edge of the layer, in px. */
  readonly offset: number;
}

function TouchLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
  readonly selection: CourierTouchSelection;
  readonly dock: CourierTouchDock;
  readonly layer: HTMLElement;
}): ReactNode {
  const { bubble, selection, dock, layer } = props;
  const key = useId();
  const selected = useSyncExternalStore(
    (listener) => selection.subscribe(key, listener),
    () => selection.selected() === key,
    () => false,
  );
  const [fading, setFading] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const entryRef = useRef<CourierTouchEntry | null>(null);
  // Where the strip stands, `null` until measured.
  const [place, setPlace] = useState<DockPlace | null>(null);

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
        triggerRef.current?.contains(target) === true ||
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

  // Docked before it paints, just above the message box over the list's foot
  // (or the keyboard), and again when that or the message changes while it
  // shows. "Jump to latest" stands above it there meanwhile.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!selected || strip === null || bubble === null) return;
    const entry = entryRef.current;
    if (entry !== null) entry.strip = strip;
    const scroller = scrollParent(bubble);
    const group = bubble.closest(BUBBLE_GROUP) ?? bubble;
    const measure = (inCommit: boolean): void => {
      const next = dockPlace(layer, strip, group, dockOffset(layer, scroller));
      dock.lift(
        next.edge === "bottom" ? strip.offsetHeight + DOCK_GAP_PX : null,
      );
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
    sizes.observe(layer);
    sizes.observe(group);
    if (scroller !== null) sizes.observe(scroller);
    const inset = new MutationObserver(measureNow);
    if (scroller !== null) {
      inset.observe(scroller, { attributes: true, attributeFilter: ["style"] });
    }
    // The actions change while they show (Edit comes or goes, a message the
    // host stores gains Reply): a key's focus on one that goes moves to the
    // one of the same name, else to the one in its place, else to the bubble.
    let focused: { readonly label: string | null; readonly at: number } | null =
      null;
    const onFocusIn = (event: FocusEvent): void => {
      const buttons = [...strip.querySelectorAll("button")];
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) return;
      const at = buttons.indexOf(target);
      focused =
        at < 0 ? null : { label: target.getAttribute("aria-label"), at };
    };
    const onFocusOut = (event: FocusEvent): void => {
      if (event.relatedTarget !== null) focused = null;
    };
    const actions = new MutationObserver(() => {
      const lost = focused;
      const active = document.activeElement;
      if (lost !== null && (active === null || active === document.body)) {
        const buttons = [...strip.querySelectorAll("button")];
        const same =
          buttons.find((b) => b.getAttribute("aria-label") === lost.label) ??
          buttons.at(Math.min(lost.at, buttons.length - 1));
        (same ?? bubble).focus({ preventScroll: true });
      }
      measure(false);
    });
    actions.observe(strip, { childList: true, subtree: true });
    strip.addEventListener("focusin", onFocusIn);
    strip.addEventListener("focusout", onFocusOut);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", measureNow);
    viewport?.addEventListener("scroll", measureNow);
    return () => {
      if (entry !== null) entry.strip = null;
      dock.lift(null);
      sizes.disconnect();
      inset.disconnect();
      actions.disconnect();
      strip.removeEventListener("focusin", onFocusIn);
      strip.removeEventListener("focusout", onFocusOut);
      viewport?.removeEventListener("resize", measureNow);
      viewport?.removeEventListener("scroll", measureNow);
    };
  }, [bubble, dock, layer, selected]);

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      data-courier-touch-trigger=""
      tabIndex={-1}
      className="sr-only"
      aria-label="Message actions"
      aria-expanded={selected}
      onClick={() => {
        activate(selection, key);
      }}
    />
  );

  if (!selected && !fading) return trigger;
  return (
    <>
      {trigger}
      {createPortal(
        <CourierActionLineContext value={TOUCH_LINE}>
          <TooltipsSuppressedProvider value>
            <div
              ref={stripRef}
              data-testid="courier-bubble-line"
              data-courier-touch-key={key}
              role="toolbar"
              aria-label="Message actions"
              data-placement={place?.edge === "top" ? "docked-top" : "docked"}
              onAnimationEnd={() => {
                if (!selected) setFading(false);
              }}
              // How far from its edge of the layer it stands; the edge is a
              // class below.
              style={
                {
                  "--courier-dock-offset": `${String(place?.offset ?? 0)}px`,
                } as CSSProperties
              }
              className={cn(
                // Only its opacity moves: the duration below times the fade, and
                // with no transition of its own the strip would also glide from
                // where it was measured to where it stands. Its 44px buttons
                // give it its height.
                "absolute flex items-center rounded-lg bg-background px-0.75 text-muted-foreground ring-1 ring-input transition-none ring-inset [&_svg]:size-4",
                // On the sender's side, in from the edge as the rows' own text.
                props.align === "end" ? "right-4" : "left-4",
                place?.edge === "top"
                  ? "top-(--courier-dock-offset)"
                  : "bottom-(--courier-dock-offset)",
                // Measured before it paints, then docked.
                place === null && "invisible bottom-0",
                selected
                  ? "pointer-events-auto ease-out motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150"
                  : "pointer-events-none ease-in [animation-fill-mode:forwards] motion-safe:animate-out motion-safe:fade-out-0 motion-safe:duration-100",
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
      )}
    </>
  );
}

/** The space the docked strip and its gap take, which "Jump to latest" stands above. */
const DOCK_PROPERTY = "--courier-touch-dock";

/** The strip's gap above the message box, and below "Jump to latest". */
const DOCK_GAP_PX = 8;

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

/**
 * Where the strip docks: `foot` above the layer's foot, unless there it would
 * cover a control of the selected message's `group`; then at the layer's top,
 * unless that would cover one too.
 */
function dockPlace(
  layer: HTMLElement,
  strip: HTMLElement,
  group: Element,
  foot: number,
): DockPlace {
  const l = layer.getBoundingClientRect();
  const s = strip.getBoundingClientRect();
  const height = strip.offsetHeight;
  const controls = [...group.querySelectorAll(INTERACTIVE)]
    .filter((control) => !control.hasAttribute(TRIGGER))
    .map((control) => control.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0);
  const covers = (top: number): boolean =>
    controls.some(
      (box) =>
        box.left < s.right &&
        box.right > s.left &&
        box.top < top + height &&
        box.bottom > top,
    );
  if (!covers(l.bottom - foot - height))
    return { edge: "bottom", offset: foot };
  if (!covers(l.top + DOCK_GAP_PX)) return { edge: "top", offset: DOCK_GAP_PX };
  return { edge: "bottom", offset: foot };
}

/**
 * How far above the layer's foot the docked strip stands: over the message
 * box at the list's foot (`--transcript-end-inset`), or over the keyboard
 * where it reaches higher, with the gap.
 */
function dockOffset(layer: HTMLElement, scroller: HTMLElement | null): number {
  const l = layer.getBoundingClientRect();
  const inset =
    scroller === null
      ? Number.NaN
      : Number.parseFloat(
          getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
        );
  const foot = l.bottom - (Number.isFinite(inset) ? inset : 0);
  const viewport = window.visualViewport;
  const keyboardTop =
    viewport === null ? foot : viewport.offsetTop + viewport.height;
  return l.bottom - Math.min(foot, keyboardTop) + DOCK_GAP_PX;
}
