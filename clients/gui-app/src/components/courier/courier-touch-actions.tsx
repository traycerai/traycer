import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { CourierFocusOverlay } from "@/components/courier/courier-focus-overlay";
import {
  blurTextEntry,
  isTextEntryFocused,
} from "@/components/layout/shell/shell-gestures";
import { readNativeKeyboardInsetPx } from "@/lib/native-keyboard";

/**
 * `fade`: an action taken, a tap on the message again or on the dim, or
 * Escape. `now`: the message left the screen or went.
 */
type CourierTouchRelease = "fade" | "now";

/**
 * Which message's actions show on a touch screen: one message at a time in a
 * conversation, the one last tapped. Each message hears only about itself.
 */
interface CourierTouchSelection {
  readonly subscribe: (key: string, listener: () => void) => () => void;
  /** Every change, for an overlay still fading out. */
  readonly subscribeAll: (listener: () => void) => () => void;
  readonly selected: () => string | null;
  /** How the last message let go. */
  readonly leftBy: () => CourierTouchRelease;
  readonly select: (key: string) => void;
  /** Lets `key` go, if it is the one selected. */
  readonly release: (key: string, how: CourierTouchRelease) => void;
  readonly register: (key: string, bubble: HTMLElement) => () => void;
  /** The message whose bubble is `element`, if it registered. */
  readonly keyOf: (element: Element) => string | null;
  /** Whether the message's bubble is still in the list. */
  readonly drawn: (key: string) => boolean;
}

function createCourierTouchSelection(): CourierTouchSelection {
  let selected: string | null = null;
  let leftBy: CourierTouchRelease = "now";
  const byKey = new Map<string, Set<() => void>>();
  const all = new Set<() => void>();
  const keys = new WeakMap<Element, string>();
  const bubbles = new Map<string, Element>();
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
    register: (key, bubble) => {
      keys.set(bubble, key);
      bubbles.set(key, bubble);
      return () => {
        if (keys.get(bubble) === key) keys.delete(bubble);
        if (bubbles.get(key) === bubble) bubbles.delete(key);
      };
    },
    keyOf: (element) => keys.get(element) ?? null,
    drawn: (key) => bubbles.has(key),
  };
}

interface CourierTouchLayerValue {
  readonly selection: CourierTouchSelection;
  /** Holds the conversation's view still; returns the release. */
  readonly holdView: () => () => void;
}

const CourierTouchLayerContext = createContext<CourierTouchLayerValue | null>(
  null,
);

/** The bubble's own box, the part a tap selects the message from. */
const BUBBLE_BOX = "[data-courier-bubble-box]";

/** What a tap completes on rather than selecting the message. */
const INTERACTIVE =
  'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [contenteditable="true"]';

/** A press held this long is a long press, which selects text, not the message. */
const LONG_PRESS_MS = 500;

/**
 * Around a conversation's list: one set of listeners for the whole
 * conversation, not one per message. A completed tap on a bubble's own words
 * opens its actions over the dimmed chat ({@link CourierFocusOverlay}), or
 * closes them when they are open, while a tap on anything a tap completes on
 * (a link, the thread's chip, a card's button) is left to it, and a long
 * press selects text. Enter or Space on a focused bubble opens them too, and
 * so does a click with no press before it (a screen reader's, or a switch's).
 */
export function CourierTouchLayer(props: {
  readonly enabled?: boolean;
  /**
   * Holds the conversation's view still as a finger resting on it does, and
   * returns the release: held while a message's actions are open, so a
   * running turn or a new message does not move the message under them.
   */
  readonly holdView: () => () => void;
  readonly children: ReactNode;
}): ReactNode {
  const [selection] = useState(createCourierTouchSelection);
  const { holdView } = props;
  const value = useMemo(() => ({ selection, holdView }), [holdView, selection]);
  // Marks where the conversation is: its parent holds the list.
  const [marker, setMarker] = useState<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const root = marker?.parentElement ?? null;
    if (root === null) return;
    let pressedAt: number | null = null;
    // Whether the keyboard was up when the press began, before the press
    // could move focus away from the text it was typing into.
    let keyboardAtPress = false;
    let cancelOpen: (() => void) | null = null;
    // A message opened or closed some other way (a key, the trigger) while
    // an open waits for the keyboard wins over that open.
    const stopListening = selection.subscribeAll(() => {
      cancelOpen?.();
    });
    const onPress = (event: PointerEvent): void => {
      pressedAt = event.timeStamp;
      keyboardAtPress = keyboardUp();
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
      // While an open waits for the keyboard the chat is moving, and a second
      // tap lands on whatever has come under the finger: the message tapped
      // first keeps its open.
      if (cancelOpen !== null) return;
      if (target.closest(INTERACTIVE) !== null) return;
      const box = target.closest(BUBBLE_BOX);
      if (box === null) return;
      const key = selection.keyOf(box);
      if (key === null) return;
      const text = window.getSelection();
      if (text !== null && !text.isCollapsed) return;
      if (!pressed || !keyboardAtPress || selection.selected() === key) {
        toggle(selection, key);
        return;
      }
      // Tapped while typing: the keyboard goes first, and the actions open on
      // the message where it rests once the chat has taken back the room the
      // keyboard held, so nothing moves under them after they open.
      // Focus put back into text in the wait (the keyboard coming back) drops
      // the open, and so does the message leaving the list.
      if (isTextEntryFocused()) blurTextEntry();
      const onFocusIn = (): void => {
        if (isTextEntryFocused()) cancelOpen?.();
      };
      const stopSettling = afterKeyboardSettles(box, () => {
        cancelOpen?.();
        if (selection.drawn(key)) toggle(selection, key);
      });
      document.addEventListener("focusin", onFocusIn);
      cancelOpen = () => {
        stopSettling();
        document.removeEventListener("focusin", onFocusIn);
        cancelOpen = null;
      };
    };
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      const key = selection.keyOf(target);
      if (key === null) return;
      event.preventDefault();
      // A held Enter or Space acts once.
      if (event.repeat) return;
      toggle(selection, key);
    };
    root.addEventListener("pointerdown", onPress, true);
    root.addEventListener("pointercancel", onCancel, true);
    root.addEventListener("click", onTap);
    root.addEventListener("keydown", onKey);
    return () => {
      cancelOpen?.();
      stopListening();
      root.removeEventListener("pointerdown", onPress, true);
      root.removeEventListener("pointercancel", onCancel, true);
      root.removeEventListener("click", onTap);
      root.removeEventListener("keydown", onKey);
    };
  }, [marker, selection]);
  return (
    <CourierTouchLayerContext value={props.enabled === false ? null : value}>
      {props.children}
      {props.enabled !== false && <span ref={setMarker} hidden />}
    </CourierTouchLayerContext>
  );
}

/** Frames the message must hold still before its actions open on it. */
const SETTLE_FRAMES = 3;

/** The longest the actions wait for the keyboard to go. */
const SETTLE_CAP_MS = 600;

/** Whether the soft keyboard is up: text is being typed, or the app's native keyboard covers part of the screen. */
function keyboardUp(): boolean {
  return isTextEntryFocused() || readNativeKeyboardInsetPx() > 0;
}

/**
 * Runs `run` once the keyboard has gone and `message` has come to rest where
 * the chat has taken back its room, or after `SETTLE_CAP_MS` at most. Returns
 * the cancel.
 */
function afterKeyboardSettles(message: Element, run: () => void): () => void {
  const transcript = message.closest("[data-chat-transcript]");
  const started = performance.now();
  let last = "";
  let still = 0;
  let frame = 0;
  const check = (now: number): void => {
    const viewport = window.visualViewport ?? null;
    const measure = [
      window.innerHeight,
      viewport?.height,
      viewport?.offsetTop,
      readNativeKeyboardInsetPx(),
      message.getBoundingClientRect().top,
      // A message cut off at the chat's foot can stand still while more of it
      // comes into view.
      transcript?.getBoundingClientRect().bottom,
    ].join("|");
    still = measure === last ? still + 1 : 0;
    last = measure;
    if (
      (!keyboardUp() && still >= SETTLE_FRAMES) ||
      now - started > SETTLE_CAP_MS
    ) {
      run();
      return;
    }
    frame = requestAnimationFrame(check);
  };
  frame = requestAnimationFrame(check);
  return () => {
    cancelAnimationFrame(frame);
  };
}

/** Opens a message's actions, drawn at once so the focus lands in them, or closes them. */
function toggle(selection: CourierTouchSelection, key: string): void {
  if (selection.selected() === key) {
    selection.release(key, "fade");
    return;
  }
  flushSync(() => {
    selection.select(key);
  });
}

/**
 * A message's actions on a touch screen: nothing until the message is tapped
 * or a key opens them, then the focus overlay over the dimmed chat, with the
 * message bright where it is, its reactions above it and its actions named
 * below it. Nothing in the list moves for it.
 *
 * A screen reader finds the actions by a button beside the message, which
 * opens them as Enter on the message does.
 */
export function CourierBubbleTouchLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
}): ReactNode {
  const layer = use(CourierTouchLayerContext);
  if (layer === null) return null;
  return (
    <TouchLine
      align={props.align}
      actions={props.actions}
      bubble={props.bubble}
      selection={layer.selection}
      holdView={layer.holdView}
    />
  );
}

function TouchLine(props: {
  readonly align: "start" | "end";
  readonly actions: ReactNode;
  readonly bubble: HTMLElement | null;
  readonly selection: CourierTouchSelection;
  readonly holdView: () => () => void;
}): ReactNode {
  const { bubble, selection, holdView } = props;
  const key = useId();
  const selected = useSyncExternalStore(
    (listener) => selection.subscribe(key, listener),
    () => selection.selected() === key,
    () => false,
  );
  const [fading, setFading] = useState(false);

  // Known to the conversation's one set of listeners by its bubble.
  useLayoutEffect(() => {
    if (bubble === null) return;
    const unregister = selection.register(key, bubble);
    // Space on it shows or hides its actions, so the chat does not scroll.
    bubble.setAttribute("data-space-activates", "");
    return () => {
      bubble.removeAttribute("data-space-activates");
      unregister();
      selection.release(key, "now");
    };
  }, [bubble, key, selection]);

  // The view holds still under the open actions, and is let go however they
  // close: the release runs on every path out, unmounting included.
  useLayoutEffect(() => {
    if (!selected || bubble === null) return;
    return holdView();
  }, [bubble, holdView, selected]);

  // Let go by a tap, an action or Escape it fades out; gone from the screen
  // it is gone at once, and so is one still fading when another message is
  // selected, so only one shows.
  const [wasSelected, setWasSelected] = useState(selected);
  if (wasSelected !== selected) {
    setWasSelected(selected);
    setFading(!selected && selection.leftBy() === "fade");
  }
  useLayoutEffect(() => {
    if (!fading) return;
    return selection.subscribeAll(() => {
      if (selection.selected() !== null) setFading(false);
    });
  }, [fading, selection]);

  const trigger = (
    <button
      type="button"
      data-courier-touch-trigger=""
      tabIndex={-1}
      className="sr-only"
      aria-label="Message actions"
      aria-expanded={selected}
      onClick={() => {
        toggle(selection, key);
      }}
    />
  );

  if (bubble === null || (!selected && !fading)) return trigger;
  return (
    <>
      {trigger}
      <CourierFocusOverlay
        bubble={bubble}
        align={props.align}
        actions={props.actions}
        closing={!selected}
        onDismiss={(how) => {
          selection.release(key, how === "gone" ? "now" : "fade");
        }}
        onClosed={() => {
          setFading(false);
        }}
      />
    </>
  );
}
