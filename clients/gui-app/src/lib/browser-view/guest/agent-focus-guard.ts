import type {
  BrowserViewAgentFocusReport,
  BrowserViewAgentFocusSignal,
  BrowserViewBridge,
} from "@traycer-clients/shared/platform/browser-view";
import {
  browserGuestRegistrationOf,
  browserGuestScale,
  presentedGuestOf,
} from "./persistent-browser-guest-host";

type Focusable = HTMLElement | SVGElement;

const FOCUS_EVENT_TYPES = ["blur", "focus", "focusin", "focusout"] as const;

/**
 * The page half of the agent focus guard; desktop main holds the other.
 *
 * Main opens a bracket (`begin`) before each agent input in a browser tile and
 * closes it (`end`) after handing focus back. Inside a bracket, a focus event the
 * person's input or app code caused reaches app code as it happens; the rest,
 * the agent's move and its hand-back among them, is held back. When the last
 * bracket closes, focus an agent took goes back to where the person had it,
 * and app code hears only the net change of what was held, as synthetic events.
 *
 * Intent - the element focus belongs on - moves only for the person and for
 * app code: a focus event with `sourceCapabilities` came from the person's
 * mouse or keyboard, one inside `focus()` / `blur()` came from app code, and a
 * move into the tile of an agent input in flight came from that agent unless
 * main said the person pressed there (`personPress`) or app code focused it.
 */
export function startAgentFocusGuard(bridge: BrowserViewBridge): () => void {
  let intent: Focusable | null = isFocusable(document.activeElement)
    ? document.activeElement
    : null;
  let pendingRestore: Focusable | null = null;
  let restoring = false;
  let scriptDepth = 0;
  let composing = false;
  let agentTiles = new Set<string>();
  /** Open brackets: bracket id to the tile its input is aimed at, or null for a take-back. */
  const brackets = new Map<string, string | null>();
  const fieldBrackets = new Set<string>();
  /**
   * Brackets held until an input-method composition ends, each with what
   * cancels its wait: main closing it first, or the guard stopping.
   */
  const held = new Map<string, AbortController>();
  /**
   * Tiles the person pressed into, or app code focused, while an agent input
   * there was in flight, until focus moves there, or the person or app code
   * puts focus on an element here.
   */
  const personPressed = new Set<string>();

  const isAgentTile = (element: Element | null): boolean => {
    const registrationId = browserGuestRegistrationOf(element);
    return registrationId !== null && agentTiles.has(registrationId);
  };
  const lostFocus = (element: Element | null): boolean =>
    element === null || element === document.body || isAgentTile(element);

  // What app code has heard: the window's focus and the element it last heard gain it.
  let heardWindow = document.hasFocus();
  let heardElement: Element | null =
    heardWindow && !lostFocus(document.activeElement)
      ? document.activeElement
      : null;
  /** The element whose repeated focus was just held back: its focusin goes too. */
  let heldFocusOf: Element | null = null;
  /** Counts elements' focus events as they reach the guard: a handler's move shows as a change. */
  let focusMoves = 0;
  /**
   * The element the guard last put back, until Chromium announces it: one put
   * back while this frame does not read as focused is announced again when
   * focus returns here. Cleared when it loses focus first, removal included,
   * which fires no blur and is caught on its ancestors.
   */
  let putBack: Element | null = null;
  let paint: number | null = null;
  let putBackRemoval: MutationObserver | null = null;
  const clearPutBack = (): void => {
    if (paint !== null) cancelAnimationFrame(paint);
    paint = null;
    putBack = null;
    putBackRemoval?.disconnect();
    putBackRemoval = null;
  };
  const expectAnnouncement = (element: Element): void => {
    clearPutBack();
    putBack = element;
    // Emulation keeps document.hasFocus() true, but Blink can still paint
    // the restored element without its caret until this frame regains focus.
    // If that hand-back missed paint, focus only the frame, never the element.
    paint = requestAnimationFrame(() => {
      paint = null;
      // A field edit or a press in the already focused tile can take
      // ownership after this check was queued, without another blur.
      if (fieldBrackets.size > 0 || personPressed.size > 0) return;
      if (
        document.activeElement === element &&
        intent === element &&
        document.hasFocus() &&
        !element.matches(":focus")
      ) {
        quietly(() => {
          window.focus();
        });
      }
    });
    putBackRemoval = new MutationObserver(() => {
      if (document.activeElement !== putBack) clearPutBack();
    });
    for (let node = element.parentNode; node !== null; node = node.parentNode) {
      putBackRemoval.observe(node, { childList: true });
    }
  };
  /** A focus event the person's mouse or keyboard caused, or app code's own call. */
  const byPersonOrApp = (event: Event): boolean => {
    // Chromium-only, and absent from the DOM typings.
    const capabilities: unknown = Reflect.get(event, "sourceCapabilities");
    return (
      (capabilities !== null && capabilities !== undefined) || scriptDepth > 0
    );
  };
  /**
   * Whether `event` is Chromium announcing the element the guard put back,
   * which it focuses again only as focus returns to this frame. Anything else
   * that moves focus first ends the wait for it.
   */
  const announcesPutBack = (event: Event): boolean => {
    if (putBack === null || event.target === window) return false;
    if (
      event.type === "focus" &&
      event.target === putBack &&
      !byPersonOrApp(event)
    ) {
      clearPutBack();
      return true;
    }
    if (
      (event.type === "blur" && event.target === putBack) ||
      (event.type === "focus" && event.target !== putBack)
    ) {
      clearPutBack();
    }
    return false;
  };
  const bracketOpenFor = (registrationId: string): boolean => {
    for (const tile of brackets.values()) {
      if (tile === registrationId) return true;
    }
    return false;
  };

  /**
   * The person or app code has put focus on an element here since this page
   * last lost the window's focus, which takes the window's focus back: a
   * take-back leaves that focus alone, and says so.
   */
  let appFocusedSinceLoss = false;
  /**
   * The tile element the person or app code last put focus in, until focus
   * leaves it: a take-back leaves that focus alone too.
   */
  let chosenTile: Element | null = null;
  /** The take-back this page last took focus for, until it next loses the window's focus. */
  let tookBackFor: string | null = null;
  // Inside a bracket main may have a hand-back on its way that would land
  // after this, so it is told.
  const ownFocus = (element: Element): void => {
    // A tile's element holds focus for that tile's page, not this one.
    if (
      document.activeElement !== element ||
      element === document.body ||
      browserGuestRegistrationOf(element) !== null
    ) {
      return;
    }
    appFocusedSinceLoss = true;
    if (brackets.size > 0) {
      tell({ kind: "appFocused", reclaimId: tookBackFor });
    }
  };
  // App code focusing a tile's page, a menu or dialog putting focus back
  // included, makes the person's move, as their press there does. Main hears
  // it ahead of the move, on its channel, and the window blur it makes is not
  // the agent's. A page off screen is nobody's choice: focus moved into one
  // is taken back as an agent's move.
  const appFocusing = (element: Focusable): void => {
    const registrationId = browserGuestRegistrationOf(element);
    if (registrationId === null || presentedGuestOf(element) === null) return;
    tell({ kind: "appFocusesTile", registrationId });
    if (bracketOpenFor(registrationId)) personPressed.add(registrationId);
    setIntent(null);
    chosenTile = element;
  };
  const restoreFocusMethods = wrapFocusMethods(
    () => restoring,
    (delta) => {
      scriptDepth += delta;
    },
    appFocusing,
    ownFocus,
  );

  /** A focus move of the guard's own: not classified as anyone's intent. */
  const quietly = (move: () => void): void => {
    restoring = true;
    try {
      move();
    } finally {
      restoring = false;
    }
  };
  const refocus = (element: Focusable): void => {
    quietly(() => {
      element.focus({ preventScroll: true });
    });
    if (document.activeElement === element) expectAnnouncement(element);
  };
  const setIntent = (element: Focusable | null): void => {
    intent = element;
    pendingRestore = null;
  };
  const focusedElement = (): Element | null => {
    const active = document.activeElement;
    return document.hasFocus() && active !== null && !lostFocus(active)
      ? active
      : null;
  };
  // Each step reads focus afresh: a handler of an event an earlier step
  // dispatched may have moved it, and its own events were heard as they fired.
  // Within a pair, as Chromium does: a blur handler that moved focus empties
  // focusout's related target, and a focus handler that did drops focusin.
  const report = (): void => {
    const blurredFor = focusedElement();
    if (heardElement !== null && heardElement !== blurredFor) {
      const was = heardElement;
      heardElement = null;
      dispatchFocusEvent(was, "blur", blurredFor);
      const moved = focusedElement() !== blurredFor;
      dispatchFocusEvent(was, "focusout", moved ? null : blurredFor);
    }
    if (heardWindow && !document.hasFocus()) {
      heardWindow = false;
      dispatchFocusEvent(window, "blur", null);
    }
    if (!heardWindow && document.hasFocus()) {
      heardWindow = true;
      dispatchFocusEvent(window, "focus", null);
    }
    const element = focusedElement();
    if (element !== null && heardElement !== element) {
      heardElement = element;
      dispatchFocusEvent(element, "focus", null);
      if (focusedElement() === element) {
        dispatchFocusEvent(element, "focusin", null);
      }
    }
  };
  const settle = (): void => {
    if (intent === null || !intent.isConnected) return;
    if (!lostFocus(document.activeElement)) return;
    // Page focus came back with the window: put it back now. Otherwise when
    // the window returns, on the same queue as its first key.
    if (document.hasFocus()) refocus(intent);
    else pendingRestore = intent;
  };
  const repair = (): void => {
    if (
      pendingRestore !== null &&
      pendingRestore.isConnected &&
      lostFocus(document.activeElement)
    ) {
      refocus(pendingRestore);
    }
    pendingRestore = null;
    if (brackets.size === 0) report();
  };

  const tell = (report: BrowserViewAgentFocusReport): void => {
    void bridge.reportAgentFocus(report).catch(() => undefined);
  };
  // Focus this page's frame: Chromium moves the window's focus back for that
  // report, sent ahead of the answer on the same channel, whatever the tile
  // holding it has. Blurring the agent's tile does it when no element should
  // get it, or the element can't take it now. Focus the person or app code
  // put here meanwhile, or in a tile, is theirs, and is left alone. Held like
  // a bracket until main ends it, once focus has gone on from here: app code
  // hears only the net change.
  const reclaim = (reclaimId: string): void => {
    brackets.set(reclaimId, null);
    const appFocused =
      appFocusedSinceLoss ||
      (chosenTile !== null && document.activeElement === chosenTile);
    if (appFocused) {
      tell({ kind: "reclaimed", reclaimId, appFocused });
      return;
    }
    // Ahead of the move, on its channel: focus here from now on is the
    // take-back's, and keys that reach it are the owner's.
    tell({ kind: "reclaimStarting", reclaimId });
    if (intent !== null && intent.isConnected) {
      // This frame first, so it reports focus whatever element it holds: one
      // put back inside Chromium's move into a tile reads as active while the
      // frame does not. Blurring that element would commit a composition.
      quietly(() => {
        window.focus();
      });
      if (lostFocus(document.activeElement)) refocus(intent);
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && isAgentTile(active)) {
      quietly(() => {
        active.blur();
      });
    }
    pendingRestore = null;
    tookBackFor = reclaimId;
    tell({ kind: "reclaimed", reclaimId, appFocused });
  };
  // Answered at once: main sends nothing into a held bracket, however long
  // the composition lasts.
  const begin = async (
    signal: Extract<BrowserViewAgentFocusSignal, { kind: "begin" }>,
  ): Promise<void> => {
    const { bracketId } = signal;
    agentTiles = new Set(signal.agentRegistrationIds);
    // A composition the move interrupted would commit into the wrong field.
    if (composing) {
      const cancel = new AbortController();
      held.set(bracketId, cancel);
      tell({ kind: "bracketHeld", bracketId });
      await compositionEnded(cancel.signal);
      held.delete(bracketId);
      // Closed before it opened, or the guard stopped: a guard started after
      // this one does not own the bracket.
      if (cancel.signal.aborted) return;
    }
    brackets.set(bracketId, signal.registrationId);
    if (signal.holdsGuestFocus) fieldBrackets.add(bracketId);
    const guestScale = browserGuestScale(signal.registrationId);
    tell({
      kind: "bracketOpened",
      bracketId,
      ...(guestScale === 1 ? {} : { guestScale }),
    });
  };
  const end = (bracketId: string): void => {
    const registrationId = brackets.get(bracketId);
    if (registrationId === undefined) {
      // Not held here either: its begin went to the page this one replaced.
      held.get(bracketId)?.abort();
      return;
    }
    brackets.delete(bracketId);
    fieldBrackets.delete(bracketId);
    if (registrationId !== null) {
      if (bracketOpenFor(registrationId)) return;
      personPressed.delete(registrationId);
    }
    settle();
    if (brackets.size === 0) report();
  };

  const classifyWindowBlur = (): void => {
    const registrationId = browserGuestRegistrationOf(document.activeElement);
    if (registrationId === null) return;
    // Into the tile of an agent input in flight: that agent took it, unless
    // the person pressed there or app code focused it. Into any other tile:
    // the person or app code.
    if (bracketOpenFor(registrationId) && !personPressed.has(registrationId)) {
      // Main learns here of a move Chromium made after the input's dispatch.
      tell({ kind: "tileTookFocus", registrationId });
      // Put back while Chromium is still moving focus into the tile, so the
      // person's keys meanwhile reach that element: Chromium leaves it
      // focused in a frame it does not read as focused, tells the browser
      // nothing, and announces it again as focus returns to this frame.
      queueMicrotask(settle);
      return;
    }
    personPressed.delete(registrationId);
    setIntent(null);
    chosenTile = document.activeElement;
  };
  const classify = (event: Event): void => {
    const target = event.target;
    if (event.type === "focusin" && target instanceof Element) {
      if (!lostFocus(target) && isFocusable(target)) setIntent(target);
      // The person or app code put focus here since: a press into a tile has
      // made its move.
      if (byPersonOrApp(event) && browserGuestRegistrationOf(target) === null) {
        personPressed.clear();
      }
      // App code's own call was seen where it was made.
      if (scriptDepth === 0 && byPersonOrApp(event)) ownFocus(target);
      return;
    }
    if (event.type !== "blur") return;
    if (target === window) {
      classifyWindowBlur();
      return;
    }
    const related =
      event instanceof FocusEvent && event.relatedTarget instanceof Element
        ? event.relatedTarget
        : null;
    if (byPersonOrApp(event) && (related === null || lostFocus(related))) {
      setIntent(null);
    }
  };

  const repeatsHeardFocus = (event: Event, announced: boolean): boolean => {
    if (event.type === "focusin") return event.target === heldFocusOf;
    if (event.type !== "focus") return false;
    if (event.target === window) return heardWindow;
    return announced && event.target === heardElement;
  };
  /**
   * Inside a bracket the agent's move may have held back the blur of what
   * app code heard last: it hears that blur before `target`'s focus. As
   * Chromium does, a blur handler that moved focus, even away and back to
   * `target`, empties focusout's related target, and one that did, or a
   * focusout handler, drops that focus: where focus went was heard as it
   * moved. True when it is dropped.
   */
  const heldBlurMovedFocus = (target: Element): boolean => {
    const was = heardElement;
    if (brackets.size === 0 || was === null || was === target) return false;
    const before = focusMoves;
    // The element itself: an agent's tile the person focused counts.
    const moved = (): boolean =>
      focusMoves !== before || document.activeElement !== target;
    heardElement = null;
    dispatchFocusEvent(was, "blur", target);
    dispatchFocusEvent(was, "focusout", moved() ? null : target);
    return moved();
  };
  /** App code hears the event, unless it repeats what it has heard. */
  const hear = (event: Event, announced: boolean): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.type === "focus" && target !== null) focusMoves += 1;
    // Chromium announces again the element the guard put back, and the
    // window's focus with it, once focus returns to this frame.
    const repeat = repeatsHeardFocus(event, announced);
    heldFocusOf = repeat && event.type === "focus" ? target : null;
    if (repeat) {
      event.stopImmediatePropagation();
      return;
    }
    if (event.target === window) heardWindow = event.type === "focus";
    else if (event.type === "focus" && target !== null) {
      if (heldBlurMovedFocus(target)) {
        event.stopImmediatePropagation();
        return;
      }
      heardElement = target;
    } else if (event.type === "blur" && heardElement === event.target) {
      heardElement = null;
    }
  };

  const onFocusEvent = (event: Event): void => {
    // Chromium fires the window's own focus and blur as plain events.
    if (!event.isTrusted) return;
    if (event.type === "blur" && event.target === window) {
      appFocusedSinceLoss = false;
      tookBackFor = null;
    }
    if (event.type === "blur" && event.target === chosenTile) chosenTile = null;
    const announced = announcesPutBack(event);
    if (!restoring) classify(event);
    // Put back as page focus returns, and reported. Chromium announces the
    // element put back again when the page itself regained focus; that
    // repeat is held back where app code hears.
    if (
      event.type === "focus" &&
      event.target === window &&
      pendingRestore !== null &&
      !restoring
    ) {
      event.stopImmediatePropagation();
      repair();
      return;
    }
    // The person's and app code's own moves are theirs, bracket or not.
    if (!restoring && (brackets.size === 0 || byPersonOrApp(event))) {
      hear(event, announced);
      return;
    }
    event.stopImmediatePropagation();
  };
  const onCompositionStart = (): void => {
    composing = true;
  };
  const onCompositionEnd = (): void => {
    composing = false;
  };

  for (const type of FOCUS_EVENT_TYPES) {
    window.addEventListener(type, onFocusEvent, true);
  }
  document.addEventListener("compositionstart", onCompositionStart, true);
  document.addEventListener("compositionend", onCompositionEnd, true);
  const signals = bridge.onAgentFocusSignal((signal) => {
    switch (signal.kind) {
      case "begin":
        void begin(signal);
        return;
      case "end":
        end(signal.bracketId);
        return;
      case "personPress":
        personPressed.add(signal.registrationId);
        return;
      case "reclaim":
        reclaim(signal.reclaimId);
        return;
    }
  });
  // Main waits for a bracket to open only in a page that said it runs the guard.
  tell({ kind: "guardStarted" });

  return () => {
    for (const cancel of held.values()) cancel.abort();
    tell({ kind: "guardStopped" });
    signals.dispose();
    for (const type of FOCUS_EVENT_TYPES) {
      window.removeEventListener(type, onFocusEvent, true);
    }
    document.removeEventListener("compositionstart", onCompositionStart, true);
    document.removeEventListener("compositionend", onCompositionEnd, true);
    restoreFocusMethods();
    clearPutBack();
  };
}

function isFocusable(element: Element | null): element is Focusable {
  return element instanceof HTMLElement || element instanceof SVGElement;
}

/** Settled when the composition ends, or the wait is cancelled first. */
function compositionEnded(cancelled: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const ended = (): void => {
      document.removeEventListener("compositionend", ended, true);
      resolve();
    };
    document.addEventListener("compositionend", ended, true);
    cancelled.addEventListener("abort", ended, { once: true });
  });
}

function dispatchFocusEvent(
  target: EventTarget,
  type: (typeof FOCUS_EVENT_TYPES)[number],
  relatedTarget: Element | null,
): void {
  // As Chromium does: the window's own focus and blur are plain events.
  target.dispatchEvent(
    target === window
      ? new Event(type)
      : new FocusEvent(type, {
          bubbles: type === "focusin" || type === "focusout",
          relatedTarget,
        }),
  );
}

/**
 * Counts app code's own `focus()` / `blur()` calls, so a focus change made
 * inside one is read as app code's intent, a blur to nothing included. The
 * guard's own restore is not counted. `appFocusing` runs ahead of each
 * `focus()`, `appFocused` after it.
 */
function wrapFocusMethods(
  isRestoring: () => boolean,
  adjustDepth: (delta: 1 | -1) => void,
  appFocusing: (element: Focusable) => void,
  appFocused: (element: Focusable) => void,
): () => void {
  const restores: Array<() => void> = [];
  const wrap = (prototype: object, name: "focus" | "blur"): void => {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
    const original: unknown = descriptor?.value;
    if (descriptor === undefined || typeof original !== "function") return;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      value: function callAsAppCode(this: unknown, ...args: unknown[]) {
        if (isRestoring()) {
          const restored: unknown = Reflect.apply(original, this, args);
          return restored;
        }
        const element =
          this instanceof HTMLElement || this instanceof SVGElement
            ? this
            : null;
        if (name === "focus" && element !== null) appFocusing(element);
        adjustDepth(1);
        try {
          const result: unknown = Reflect.apply(original, this, args);
          if (name === "focus" && element !== null) appFocused(element);
          return result;
        } finally {
          adjustDepth(-1);
        }
      },
    });
    restores.push(() => {
      Object.defineProperty(prototype, name, descriptor);
    });
  };
  for (const prototype of [HTMLElement.prototype, SVGElement.prototype]) {
    wrap(prototype, "focus");
    wrap(prototype, "blur");
  }
  // Electron's `<webview>` has a `focus()` of its own, which focuses its
  // page's window and reaches neither of those. Electron defines it as the
  // document finishes parsing, under a name the registry refuses: only
  // `customElements.get` finds it, and `whenDefined` rejects.
  const wrapWebview = (): void => {
    const prototype: unknown = customElements.get("webview")?.prototype;
    if (prototype instanceof HTMLElement) wrap(prototype, "focus");
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wrapWebview, { once: true });
  } else {
    wrapWebview();
  }
  return () => {
    document.removeEventListener("DOMContentLoaded", wrapWebview);
    for (const restore of restores) restore();
  };
}
