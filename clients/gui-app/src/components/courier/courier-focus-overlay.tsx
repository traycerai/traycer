import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  COURIER_FOCUS_SLOTS,
  CourierFocusMenuContext,
  type CourierFocusMenu,
  type CourierFocusSlot,
} from "@/components/courier/use-courier-focus-menu";
import {
  placeCourierFocus,
  type FocusBox,
  type FocusMenuSide,
  type FocusPlacement,
} from "@/components/courier/courier-focus-placement";
import {
  CourierActionLineContext,
  type CourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { readNativeKeyboardInsetPx } from "@/lib/native-keyboard";
import { readSafeAreaInsets } from "@/lib/safe-area-insets";
import { cn } from "@/lib/utils";

/**
 * Why the overlay asks to close: an action in it was taken, a tap on the dim,
 * Escape (the phone's back button), or the message left the screen.
 */
export type CourierFocusDismiss = "action" | "outside" | "escape" | "gone";

/** The actions drawn in the overlay are a touch screen's 44px targets. */
const FOCUS_LINE: CourierActionLine = {
  size: "icon-sm-touch",
  tooltipBoundary: null,
};

/** The raised surface the pill and the menu share. */
const SURFACE = cn(
  "bg-background dark:bg-[color-mix(in_oklab,var(--foreground)_11%,var(--background))]",
  "shadow-[0_0_0_1px_color-mix(in_oklab,var(--foreground)_11%,transparent),0_6px_16px_-4px_rgb(0_0_0/0.12),0_1px_2px_rgb(0_0_0/0.07)]",
  "dark:shadow-[0_0_0_1px_color-mix(in_oklab,var(--foreground)_17%,transparent),0_6px_16px_-4px_rgb(0_0_0/0.55),0_1px_2px_rgb(0_0_0/0.4)]",
);

/** Room kept between the pill or menu and the screen's edges, inside the insets. */
const EDGE_GUTTER_PX = 8;

const DIM_MS = 150;
const GROW_MS = 180;
const EMOJI_STAGGER_MS = 15;
const CLOSE_MS = 120;

/** The reactions people left under a message, which stay bright with it. */
const MARKS =
  '[data-testid="courier-person-reactions"] > *, [data-testid="courier-bot-reactions"] > *';

/** A card opened from one of the actions, drawn outside the overlay. */
const POPPER = "[data-radix-popper-content-wrapper]";

/** The element a bubble and what it draws under it are one group in. */
const BUBBLE_GROUP = "[data-courier-bubble-group]";

/**
 * A tapped message's actions on a touch screen, over the whole screen: the
 * screen dims but for the message and the reactions under it, which stay
 * bright exactly where they are; a pill of the six reactions stands 8px
 * above the message and a menu of named actions 8px below it (or both above
 * it where there is no room below), each one tap. Nothing in the list is
 * moved, copied or re-parented: the dim leaves holes where the message is,
 * and follows it frame by frame while the overlay is open.
 *
 * `actions` are the message's own action buttons; drawn here, each draws
 * itself as its row of the menu or as the pill (`useCourierFocusMenu`).
 * `closing` plays the close and then calls `onClosed`.
 */
export function CourierFocusOverlay(props: {
  readonly bubble: HTMLElement;
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly closing: boolean;
  readonly onDismiss: (how: CourierFocusDismiss) => void;
  readonly onClosed: () => void;
}): ReactNode {
  const { bubble, align, closing } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const dimRef = useRef<SVGSVGElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  // Whether the dim was there when the press began: the second half of a
  // double tap can end on a dim that has only just opened.
  const dimPressed = useRef(false);
  const pillRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(props.onDismiss);
  const closedRef = useRef(props.onClosed);
  useLayoutEffect(() => {
    dismissRef.current = props.onDismiss;
    closedRef.current = props.onClosed;
  });
  const [menu, setMenu] = useState<CourierFocusMenu | null>(null);

  // The slots exist once the overlay is drawn; the actions are drawn into
  // them in the same commit, before anything paints.
  useLayoutEffect(() => {
    const pill = pillRef.current;
    const list = menuRef.current;
    if (pill === null || list === null) return;
    const rows = new Map<CourierFocusSlot, HTMLElement>();
    for (const slot of COURIER_FOCUS_SLOTS) {
      const row = list.querySelector<HTMLElement>(
        `[data-courier-focus-slot="${slot}"]`,
      );
      if (row !== null) rows.set(slot, row);
    }
    setMenu({
      pill,
      rows,
      bubble,
      done: () => {
        dismissRef.current("action");
      },
    });
  }, [bubble]);

  // Placed before it paints, then every frame while it is open, so the holes,
  // the pill and the menu move with the message in the frame it moves in.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const dim = dimRef.current;
    const path = pathRef.current;
    const pill = pillRef.current;
    const list = menuRef.current;
    if (menu === null || closing) return;
    if (root === null || dim === null || path === null) return;
    if (pill === null || list === null) return;
    const group = bubble.closest(BUBBLE_GROUP) ?? bubble;
    const scroller = scrollParent(bubble);
    const radius = bubbleRadius(bubble);
    let frame = 0;
    let shape = "";
    // The side it took, kept while it is open; taken afresh while the
    // keyboard or the viewport moves, or the actions change size.
    let side: FocusMenuSide | null = null;
    let measure = "";
    const place = (): boolean => {
      if (!onScreen(bubble)) return false;
      const view = viewBox(scroller);
      const box = bubble.getBoundingClientRect();
      const message = clip(box, view);
      if (message === null) return false;
      const holes = [hole(box, message, radius)];
      let lower = message.bottom;
      for (const mark of group.querySelectorAll<HTMLElement>(MARKS)) {
        const at = mark.getBoundingClientRect();
        const shown = clip(at, view);
        if (shown === null) continue;
        holes.push(hole(at, shown, at.height / 2));
        lower = Math.max(lower, shown.bottom);
      }
      const width = window.innerWidth;
      const height = window.innerHeight;
      const next = [`M0 0H${px(width)}V${px(height)}H0Z`, ...holes].join("");
      if (next !== shape) {
        shape = next;
        path.setAttribute("d", next);
      }
      const hasPill = pill.querySelector("button") !== null;
      const nextMeasure = measureKey(hasPill ? pill.offsetHeight : 0, list);
      if (nextMeasure !== measure) {
        measure = nextMeasure;
        side = null;
      }
      const placed = placeCourierFocus({
        message,
        lower,
        room: room(width),
        pill: hasPill
          ? { width: pill.offsetWidth, height: pill.offsetHeight }
          : null,
        // Its whole height, which a scrolling menu keeps as `scrollHeight`.
        menu: { width: list.offsetWidth, height: list.scrollHeight },
        align,
        prefer: side,
      });
      // Its side no longer fits: it closes rather than jump to the other.
      if (side !== null && placed.side !== side) return false;
      side = placed.side;
      applyPlacement(pill, list, placed, align);
      return true;
    };
    const tick = (): void => {
      if (!place()) {
        dismissRef.current("gone");
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    if (!place()) {
      dismissRef.current("gone");
      return;
    }
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [align, bubble, closing, menu]);

  // Opening, or opening again while it fades out: the dim fades in, the
  // pill and the menu grow from 96% as they fade in, the emoji one after
  // another; and the person's focus moves into it, to the menu's first
  // action. Reduced motion fades alone. Closing hands the focus back.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const dim = dimRef.current;
    const pill = pillRef.current;
    const list = menuRef.current;
    if (menu === null || closing || root === null) return;
    if (dim === null || pill === null || list === null) return;
    const still = prefersReducedMotion();
    const enter = (delay: number): KeyframeAnimationOptions => ({
      duration: GROW_MS,
      delay,
      easing: "ease-out",
      fill: "backwards",
    });
    animate(dim, [{ opacity: 0 }, { opacity: 1 }], {
      ...enter(0),
      duration: DIM_MS,
    });
    const grow = still
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [
          { opacity: 0, transform: "scale(0.96)" },
          { opacity: 1, transform: "scale(1)" },
        ];
    animate(pill, grow, enter(0));
    animate(list, grow, enter(0));
    if (!still) {
      pill.querySelectorAll("button").forEach((emoji, at) => {
        animate(
          emoji,
          [
            { opacity: 0, transform: "scale(0.6)" },
            { opacity: 1, transform: "scale(1)" },
          ],
          enter(at * EMOJI_STAGGER_MS),
        );
      });
    }
    list
      .querySelector<HTMLElement>("[role=menuitem]")
      ?.focus({ preventScroll: true });
    return () => {
      // Closed with the person's focus still in it, or in a card opened from
      // it: it goes back to the message, unless an action took it elsewhere
      // (Reply, to the box).
      const active = document.activeElement;
      if (
        active === null ||
        active === document.body ||
        root.contains(active) ||
        active.closest(POPPER) !== null
      ) {
        bubble.focus({ preventScroll: true });
      }
    };
  }, [bubble, closing, menu]);

  // Closing: everything fades out together, then it is gone.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!closing || root === null) return;
    const fade = animate(root, [{ opacity: 1 }, { opacity: 0 }], {
      duration: CLOSE_MS,
      easing: "ease-in",
      // Held faded until it is gone, so it never shows again for a frame.
      fill: "forwards",
    });
    if (fade === null) {
      closedRef.current();
      return;
    }
    fade.finished.then(
      () => {
        closedRef.current();
      },
      () => undefined,
    );
    return () => {
      fade.cancel();
    };
  }, [closing]);

  // While it is open it is the app's one layer: the system Back closes it
  // first (as Escape), and no edge swipe reaches the app under it.
  useBlockingLayerClaim(true);

  // While it is open: a screen reader reads it alone, the rest of the page
  // hidden from it here rather than by `aria-modal`, so the card opened from
  // it, drawn beside it, stays readable; focus that leaves it for anything
  // but the message (a link in the message, then Tab) closes it; and when an
  // action the person's focus is on goes (the host took the message, so its
  // actions changed), focus moves to the action of the same name, else to
  // the one in its place, else to the message.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (menu === null || closing || root === null) return;
    const hidden: Element[] = [];
    for (const sibling of document.body.children) {
      if (sibling === root || sibling.matches(POPPER)) continue;
      if (sibling.getAttribute("aria-hidden") === "true") continue;
      sibling.setAttribute("aria-hidden", "true");
      hidden.push(sibling);
    }
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (root.contains(target) || target.closest(POPPER) !== null) return;
      if (target === bubble) return;
      dismissRef.current("outside");
    };
    // The menu's first action took focus as it opened, before this listened.
    let focused = focusedAction(root, document.activeElement);
    const onRootFocus = (event: FocusEvent): void => {
      focused = focusedAction(root, event.target);
      revealInMenu(event.target);
    };
    revealInMenu(document.activeElement);
    const actions = new MutationObserver(() => {
      const active = document.activeElement;
      if (focused === null) return;
      if (active !== null && active !== document.body) return;
      (recoverFocus(root, focused) ?? bubble).focus({ preventScroll: true });
    });
    actions.observe(root, { childList: true, subtree: true });
    document.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusin", onRootFocus);
    return () => {
      for (const sibling of hidden) sibling.removeAttribute("aria-hidden");
      document.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusin", onRootFocus);
      actions.disconnect();
    };
  }, [bubble, closing, menu]);

  // The message's words changed under it (an edit from elsewhere, under the
  // same message): its actions were for what it said before, so they go.
  useLayoutEffect(() => {
    if (closing) return;
    const words = new MutationObserver((records) => {
      if (records.some(changesWords)) dismissRef.current("gone");
    });
    words.observe(bubble, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      words.disconnect();
    };
  }, [bubble, closing]);

  // Escape anywhere while it is open, the phone's back button among them;
  // not one a card opened from it already took. The keys that move in it
  // are its own.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (closing || root === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      dismissRef.current("escape");
    };
    document.addEventListener("keydown", onKey);
    root.addEventListener("keydown", onFocusKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      root.removeEventListener("keydown", onFocusKey);
    };
  }, [closing]);

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Message actions"
      data-testid="courier-focus"
      data-closing={closing ? "" : undefined}
      className="pointer-events-none fixed inset-0 z-40"
    >
      <svg
        ref={dimRef}
        aria-hidden
        data-testid="courier-focus-dim"
        className="pointer-events-none absolute inset-0 size-full"
      >
        {/* It takes taps while it fades out too, so a second quick tap
            never reaches what is under it. */}
        <path
          ref={pathRef}
          fillRule="evenodd"
          onPointerDown={() => {
            dimPressed.current = true;
          }}
          onClick={() => {
            if (!closing && dimPressed.current) props.onDismiss("outside");
          }}
          className="pointer-events-auto fill-black/28 dark:fill-black/55"
        />
      </svg>
      <div
        ref={pillRef}
        role="toolbar"
        aria-label="Reactions"
        data-testid="courier-focus-reactions"
        inert={closing}
        className={cn(
          "absolute top-0 left-0 flex items-center rounded-full p-1 not-has-[button]:hidden",
          SURFACE,
          !closing && "pointer-events-auto",
        )}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-label="Actions"
        data-testid="courier-focus-menu"
        inert={closing}
        className={cn(
          "absolute top-0 left-0 flex w-58 max-w-[calc(100%-1rem)] flex-col overflow-y-auto overscroll-contain rounded-4xl p-1.5",
          // The rule over the details shows only with the details under it.
          "[&:has([data-courier-focus-slot=details]>*)_[role=separator]]:block",
          SURFACE,
          !closing && "pointer-events-auto",
        )}
      >
        {COURIER_FOCUS_SLOTS.map((slot) => (
          <FocusSlot key={slot} slot={slot} />
        ))}
      </div>
      {/* A screen reader's way out, where there is no Escape to press. */}
      <button
        type="button"
        tabIndex={-1}
        className="sr-only"
        onClick={() => {
          props.onDismiss("escape");
        }}
      >
        Close
      </button>
      {menu === null ? null : (
        <CourierActionLineContext value={FOCUS_LINE}>
          <TooltipsSuppressedProvider value>
            <CourierFocusMenuContext value={menu}>
              {props.actions}
            </CourierFocusMenuContext>
          </TooltipsSuppressedProvider>
        </CourierActionLineContext>
      )}
    </div>,
    document.body,
  );
}

function FocusSlot(props: { readonly slot: CourierFocusSlot }): ReactNode {
  return (
    <>
      {props.slot === "details" ? (
        <div
          role="separator"
          className="mx-3 my-1.5 hidden h-px shrink-0 bg-foreground/11 dark:bg-foreground/17"
        />
      ) : null}
      <div data-courier-focus-slot={props.slot} className="contents" />
    </>
  );
}

/**
 * The keys in the overlay: the arrow keys, Home and End move along the
 * menu's rows (up and down) or the pill's emoji (left and right), and Tab
 * moves between the pill and the menu without leaving the overlay.
 */
function onFocusKey(event: KeyboardEvent): void {
  const target = event.target;
  const root = event.currentTarget;
  if (!(target instanceof HTMLElement) || !(root instanceof HTMLElement)) {
    return;
  }
  // A held Enter or Space acts once: the key that opened the overlay must
  // not press the action its repeats land on.
  if (event.repeat && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    return;
  }
  const group = target.closest<HTMLElement>("[role=menu], [role=toolbar]");
  if (group === null) return;
  const inMenu = group.getAttribute("role") === "menu";
  if (event.key === "Tab") {
    event.preventDefault();
    const other = root.querySelector<HTMLElement>(
      inMenu ? "[role=toolbar]" : "[role=menu]",
    );
    const to =
      other?.querySelector<HTMLElement>("[aria-pressed=true]") ??
      other?.querySelector<HTMLElement>("button");
    to?.focus({ preventScroll: true });
    return;
  }
  const items = [...group.querySelectorAll<HTMLElement>("button")];
  const at = items.indexOf(target);
  if (at < 0) return;
  const next = step(event.key, inMenu, at, items.length);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus({ preventScroll: true });
}

function step(
  key: string,
  vertical: boolean,
  at: number,
  count: number,
): number | null {
  if (key === (vertical ? "ArrowDown" : "ArrowRight")) return (at + 1) % count;
  if (key === (vertical ? "ArrowUp" : "ArrowLeft"))
    return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * What the pill and the menu are placed against besides the message: the
 * viewport, the keyboard and their own sizes. A change of it places them
 * afresh, on either side.
 */
function measureKey(pillHeight: number, list: HTMLElement): string {
  const viewport = window.visualViewport ?? null;
  return [
    viewport?.height,
    viewport?.offsetTop,
    readNativeKeyboardInsetPx(),
    pillHeight,
    list.scrollHeight,
  ].join("|");
}

function applyPlacement(
  pill: HTMLElement,
  list: HTMLElement,
  placed: FocusPlacement,
  align: "start" | "end",
): void {
  if (placed.pill !== null) {
    setPlace(pill, placed.pill.top, placed.pill.left);
    pill.style.transformOrigin = origin("above", align);
  }
  setPlace(list, placed.menu.top, placed.menu.left);
  const maxHeight =
    placed.menuMaxHeight === null ? "" : `${px(placed.menuMaxHeight)}px`;
  if (list.style.maxHeight !== maxHeight) list.style.maxHeight = maxHeight;
  list.style.transformOrigin = origin(placed.side, align);
  list.dataset.side = placed.side;
}

function setPlace(element: HTMLElement, top: number, left: number): void {
  const nextTop = `${px(top)}px`;
  const nextLeft = `${px(left)}px`;
  if (element.style.top !== nextTop) element.style.top = nextTop;
  if (element.style.left !== nextLeft) element.style.left = nextLeft;
}

/** The pill and the menu grow from the message's side of them. */
function origin(side: FocusMenuSide, align: "start" | "end"): string {
  const x = align === "start" ? "left" : "right";
  return `${x} ${side === "above" ? "bottom" : "top"}`;
}

/** Rounded to the device pixel grid's quarter, so a path rewrites rarely. */
function px(value: number): string {
  return String(Math.round(value * 4) / 4);
}

/**
 * The part of the screen the list shows messages in: the list's box less
 * the message box over its foot (`--transcript-end-inset`), within the
 * screen in view above the keyboard.
 */
function viewBox(scroller: HTMLElement | null): FocusBox {
  const screen = { ...screenInView(), left: 0, right: window.innerWidth };
  if (scroller === null) return screen;
  const box = scroller.getBoundingClientRect();
  const inset = Number.parseFloat(
    getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
  );
  return {
    top: Math.max(screen.top, box.top),
    bottom: Math.min(
      screen.bottom,
      box.bottom - (Number.isFinite(inset) ? inset : 0),
    ),
    left: Math.max(screen.left, box.left),
    right: Math.min(screen.right, box.right),
  };
}

/** Where the pill and the menu may stand: the screen in view, less insets and a gutter. */
function room(width: number): FocusBox {
  const insets = readSafeAreaInsets();
  const { top, bottom } = screenInView();
  return {
    top: top + insets.top + EDGE_GUTTER_PX,
    bottom: bottom - insets.bottom - EDGE_GUTTER_PX,
    left: insets.left + EDGE_GUTTER_PX,
    right: width - insets.right - EDGE_GUTTER_PX,
  };
}

/**
 * The screen's band in view: the visual viewport, above the keyboard. Where a
 * browser or Android shrinks the viewport for the keyboard that is all of it;
 * the installed iOS app overlays the keyboard on a full-height viewport and
 * reports its height as `--keyboard-inset` instead. Whichever reading puts
 * the keyboard's top higher counts, so a keyboard is never taken off twice.
 */
function screenInView(): { readonly top: number; readonly bottom: number } {
  const viewport = window.visualViewport ?? null;
  const top = viewport?.offsetTop ?? 0;
  const bottom = viewport === null ? window.innerHeight : top + viewport.height;
  return {
    top,
    bottom: Math.min(bottom, window.innerHeight - readNativeKeyboardInsetPx()),
  };
}

/**
 * Whether the message is on screen at all: still in the page, not in a chat
 * hidden behind another (kept with its box, but invisible and inert).
 */
function onScreen(bubble: HTMLElement): boolean {
  if (!bubble.isConnected || bubble.closest("[inert]") !== null) return false;
  // A page that cannot tell (an older engine) is taken at its word.
  if (typeof bubble.checkVisibility !== "function") return true;
  return bubble.checkVisibility({
    visibilityProperty: true,
    opacityProperty: true,
  });
}

/** What a message's words are drawn in. */
const WORDS = "[data-chat-find-unit]";

/** Whether a change inside the message is a change to its words. */
function changesWords(record: MutationRecord): boolean {
  const at =
    record.target instanceof Element
      ? record.target
      : record.target.parentElement;
  if (at !== null && at.closest(WORDS) !== null) return true;
  return [...record.addedNodes, ...record.removedNodes].some(
    (node) =>
      node instanceof Element &&
      (node.matches(WORDS) || node.querySelector(WORDS) !== null),
  );
}

/**
 * A menu shorter than its rows scrolls: the row focus moved to is brought
 * into it by the menu's own scroll alone. Focus moves with `preventScroll`,
 * so nothing else on the page moves for it.
 */
function revealInMenu(target: EventTarget | null): void {
  if (!(target instanceof HTMLElement)) return;
  const menu = target.closest<HTMLElement>("[role=menu]");
  if (menu === null || menu.scrollHeight <= menu.clientHeight) return;
  const row = target.getBoundingClientRect();
  const view = menu.getBoundingClientRect();
  const parsed = Number.parseFloat(getComputedStyle(menu).paddingTop);
  const padding = Number.isFinite(parsed) ? parsed : 0;
  if (row.top < view.top + padding) {
    menu.scrollTop -= view.top + padding - row.top;
  } else if (row.bottom > view.bottom - padding) {
    menu.scrollTop += row.bottom - (view.bottom - padding);
  }
}

/** The action the person's focus was on: its group, its name and its place. */
interface FocusedAction {
  readonly group: "menu" | "toolbar";
  readonly name: string;
  readonly at: number;
}

function focusedAction(
  root: HTMLElement,
  target: EventTarget | null,
): FocusedAction | null {
  if (!(target instanceof HTMLElement)) return null;
  const group = target.closest("[role=menu], [role=toolbar]");
  if (group === null || !root.contains(group)) return null;
  const role = group.getAttribute("role") === "menu" ? "menu" : "toolbar";
  const items = [...group.querySelectorAll<HTMLElement>("button")];
  return { group: role, name: actionName(target), at: items.indexOf(target) };
}

/** The action standing for `focused` now, if one is left in its group. */
function recoverFocus(
  root: HTMLElement,
  focused: FocusedAction,
): HTMLElement | null {
  const groups = [`[role=${focused.group}]`, "[role=menu]", "[role=toolbar]"];
  for (const selector of groups) {
    const items = [
      ...(root
        .querySelector(selector)
        ?.querySelectorAll<HTMLElement>("button") ?? []),
    ];
    if (items.length === 0) continue;
    return (
      items.find((item) => actionName(item) === focused.name) ??
      items[Math.min(Math.max(focused.at, 0), items.length - 1)]
    );
  }
  return null;
}

function actionName(item: HTMLElement): string {
  return item.getAttribute("aria-label") ?? item.textContent;
}

function clip(box: DOMRect, view: FocusBox): FocusBox | null {
  const top = Math.max(box.top, view.top);
  const bottom = Math.min(box.bottom, view.bottom);
  const left = Math.max(box.left, view.left);
  const right = Math.min(box.right, view.right);
  if (bottom - top < 1 || right - left < 1) return null;
  return { top, bottom, left, right };
}

/**
 * A hole in the dim over `shown`, the part of `box` in view, rounded by
 * `radius` at the corners in view and square where the list cuts it.
 */
function hole(box: DOMRect, shown: FocusBox, radius: number): string {
  const width = shown.right - shown.left;
  const height = shown.bottom - shown.top;
  const r = Math.min(radius, width / 2, height / 2);
  const top = shown.top > box.top + 0.5 ? 0 : r;
  const bottom = shown.bottom < box.bottom - 0.5 ? 0 : r;
  const { left, right } = shown;
  return [
    `M${px(left + top)} ${px(shown.top)}`,
    `H${px(right - top)}`,
    `A${px(top)} ${px(top)} 0 0 1 ${px(right)} ${px(shown.top + top)}`,
    `V${px(shown.bottom - bottom)}`,
    `A${px(bottom)} ${px(bottom)} 0 0 1 ${px(right - bottom)} ${px(shown.bottom)}`,
    `H${px(left + bottom)}`,
    `A${px(bottom)} ${px(bottom)} 0 0 1 ${px(left)} ${px(shown.bottom - bottom)}`,
    `V${px(shown.top + top)}`,
    `A${px(top)} ${px(top)} 0 0 1 ${px(left + top)} ${px(shown.top)}`,
    "Z",
  ].join("");
}

/**
 * The bubble's corner radius: its own, or that of the first box inside it
 * that draws one (a person's bubble is drawn inside the box that takes focus).
 */
function bubbleRadius(bubble: HTMLElement): number {
  let at: Element | null = bubble;
  for (let depth = 0; at !== null && depth < 4; depth += 1) {
    const radius = Number.parseFloat(getComputedStyle(at).borderTopLeftRadius);
    if (Number.isFinite(radius) && radius > 0) return radius;
    at = at.firstElementChild;
  }
  return 0;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow === "auto" || overflow === "scroll") return at;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Plays `frames` on `element`, or nothing where the page cannot animate. */
function animate(
  element: Element,
  frames: Keyframe[],
  timing: KeyframeAnimationOptions,
): Animation | null {
  if (typeof element.animate !== "function") return null;
  return element.animate(frames, timing);
}
