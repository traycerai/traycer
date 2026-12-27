import { useCallback, useRef, type RefCallback } from "react";
import { holdOverlayAnchor } from "@/components/ui/overlay-anchor-hold";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { cssEscape } from "@/lib/dom/css-escape";
import {
  hasPrimaryFocusIntent,
  pendingPrimaryFocusTarget,
  requestPrimaryFocus,
  type PrimaryFocusTarget,
} from "@/lib/focus/primary-focus-coordinator";
import { restoreFocusedSurfaceFocus } from "@/lib/focus/surface-focus-restore";
import { sameBrowserGuest } from "@/lib/browser-view/guest/persistent-browser-guest-host";

/** A click on an already focused control can leave its previous ring in
 * place. Record how it was activated before focus moves into the dialog. */
export interface OverlayActivation {
  readonly opener: HTMLElement;
  readonly focusVisible: boolean;
}

type Focusable = HTMLElement | SVGElement;

/**
 * Where focus goes back to as an overlay over `opener` closes: the opener,
 * or, while it is disabled, the nearest enclosing focus surface (a dialog's
 * content, which Radix gives `tabindex="-1"`), so Tab resumes from there.
 * `.focus()` on a disabled control is a silent no-op that would drop the
 * keyboard on `document.body`. Null when there is no such surface.
 */
export function focusReturnTarget(opener: HTMLElement): HTMLElement | null {
  return opener.matches(":disabled")
    ? (opener.parentElement?.closest<HTMLElement>("[tabindex]") ?? null)
    : opener;
}

/** Where focus goes back to when an overlay closes, nearest first. */
interface ReturnTargets {
  readonly targets: Focusable[];
  /** Whether the caller named the control that opened the overlay. */
  readonly named: boolean;
  readonly completions: Array<() => void>;
  /** The primary-focus request the overlay's own focus cancelled, if any. */
  interrupted: PrimaryFocusTarget | null;
  /**
   * Whether the focused element showed its focus ring when the overlay
   * opened. The Escape that closes an overlay counts as keyboard use, so the
   * browser would otherwise draw a ring on a button the person had clicked.
   */
  readonly showedFocusRing: boolean;
}

/** The return targets of each open overlay, by every content node it has mounted. */
const overlayReturnTargets = new WeakMap<Element, ReturnTargets>();

interface OverlayFocusReturn<T extends Element> {
  readonly ref: RefCallback<T>;
  readonly onCloseAutoFocus: (event: Event) => void;
}

/**
 * Gives keyboard focus back to where it was when a modal overlay opened, when
 * closing the overlay would otherwise leave it on the body.
 *
 * A modal Radix Dialog (and every surface built on one: sheet, drawer,
 * command palette, the Settings and History frame) cancels its focus scope's
 * own restore on close and focuses the dialog's trigger instead. An overlay
 * opened without a trigger (from a shortcut, a menu item or app code)
 * therefore leaves focus on the body, and the next key reaches neither the
 * field the person was typing in nor the page of a browser tile they were
 * using.
 *
 * `ref` records, as the overlay's first content mounts and before Radix moves
 * focus into it, the focused element and then the tile and pane that hold it.
 * Content Radix remounts while the overlay stays open (a modality change, a
 * close and reopen faster than the close's focus step) keeps that record, and
 * a close step that finds content of this overlay mounted again is not the
 * overlay closing: it is cancelled before the caller's `onCloseAutoFocus` or
 * Radix's trigger focus can act. On a real close the caller's handler runs
 * first: a handler that prevents the default has placed focus itself, or kept
 * it out on purpose, and is left alone. Otherwise Radix focuses the
 * trigger once the handler returns, and only when that leaves focus on the
 * body, or, where the caller named the opener, on the frame of the open dialog
 * around it, with no primary-focus request waiting to place it, does the first
 * recorded place that can still take it get it: the element, or the tile or
 * pane it was in when the element has gone or is hidden, or else the focused
 * surface's active pane. It shows a focus ring only if the element showed one
 * when the overlay opened. The active pane is also where focus goes when the
 * overlay opened with nothing focused and so recorded no place. When none of
 * those can take it (the Start Page has no pane), the focused surface's own
 * restore places it, in the order that surface ranks its endpoints. A
 * primary-focus request still waiting when the overlay opened (a terminal
 * that was starting) was cancelled by the focus the overlay took, so it is
 * made again after: it takes focus when its endpoint can, as it would have
 * had the overlay never opened. When focus has moved on into another open
 * overlay (a dialog one of the palette's commands opened), that overlay takes
 * these places and that request over, after its own, for when it closes in
 * turn.
 */
export function useOverlayFocusReturn<T extends Element>(
  contentRef: RefCallback<T>,
  onCloseAutoFocus: ((event: Event) => void) | undefined,
): OverlayFocusReturn<T> {
  return useOverlayFocusReturnWithCompletion(
    contentRef,
    onCloseAutoFocus,
    undefined,
    null,
  );
}

/**
 * Runs a caller's cleanup after a handoff or a suppressed return finishes.
 *
 * `opener` is the control whose activation opened the overlay, named by the
 * caller that handled the activation. It stands in for the focused element as
 * the place recorded: WebKit does not focus a button a person taps or clicks,
 * so the focused element there is whatever held focus before the press.
 */
export function useOverlayFocusReturnWithCompletion<T extends Element>(
  contentRef: RefCallback<T>,
  onCloseAutoFocus: ((event: Event) => void) | undefined,
  onFocusReturnComplete: (() => void) | undefined,
  activation: Element | OverlayActivation | null,
): OverlayFocusReturn<T> {
  const { opener, focusVisible } =
    activation === null || activation instanceof Element
      ? { opener: activation, focusVisible: undefined }
      : activation;
  const mountedContentRef = useRef<T | null>(null);
  const returnTargetsRef = useRef<ReturnTargets | null>(null);
  const ref = useCallback(
    (node: T | null) => {
      if (node === null) {
        mountedContentRef.current = null;
        return contentRef(null);
      }
      mountedContentRef.current = node;
      let record = returnTargetsRef.current;
      if (record === null) {
        const active = opener?.isConnected ? opener : document.activeElement;
        const hold = node.contains(active) ? null : holdOverlayAnchor(active);
        record = {
          targets: node.contains(active) ? [] : focusReturnTargets(active),
          named: opener !== null && active === opener,
          completions: hold === null ? [] : [hold],
          interrupted: pendingPrimaryFocusTarget(),
          showedFocusRing:
            active === opener && focusVisible !== undefined
              ? focusVisible
              : (active?.matches(":focus-visible") ?? false),
        };
        returnTargetsRef.current = record;
      }
      overlayReturnTargets.set(node, record);
      const release = contentRef(node);
      // With a cleanup returned, React detaches through it and never calls
      // the ref with null.
      return () => {
        if (mountedContentRef.current === node) {
          mountedContentRef.current = null;
        }
        if (typeof release === "function") release();
        else contentRef(null);
      };
    },
    [contentRef, opener, focusVisible],
  );
  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      // Content of this overlay mounted again before this close step ran: the
      // overlay is open, so neither the caller nor Radix's trigger focus may
      // act on a close it no longer has.
      if (mountedContentRef.current !== null) {
        event.preventDefault();
        return;
      }
      onCloseAutoFocus?.(event);
      const record = returnTargetsRef.current;
      returnTargetsRef.current = null;
      if (record === null) {
        onFocusReturnComplete?.();
        return;
      }
      if (onFocusReturnComplete !== undefined)
        record.completions.push(onFocusReturnComplete);
      if (event.defaultPrevented) {
        completeFocusReturn(record);
        return;
      }
      queueMicrotask(() => {
        let forwarded = false;
        try {
          // A pending primary-focus request has somewhere to put focus, and a
          // focus moved here first would cancel it.
          if (!hasPrimaryFocusIntent(() => true)) {
            const active = document.activeElement;
            if (
              active !== null &&
              active !== document.body &&
              !isFrameAroundOpener(active, record)
            ) {
              forwarded = handOver(active, record);
            } else {
              placeFocus(record.targets, record.showedFocusRing);
              if (
                record.interrupted !== null &&
                !hasPrimaryFocusIntent(() => true)
              ) {
                requestPrimaryFocus(record.interrupted);
              }
            }
          }
        } catch (error) {
          completeFocusReturn(record);
          throw error;
        }
        if (!forwarded) completeFocusReturn(record);
      });
    },
    [onCloseAutoFocus, onFocusReturnComplete],
  );
  return { ref, onCloseAutoFocus: handleCloseAutoFocus };
}

/**
 * The focused element, then the containers that take focus themselves around
 * it: a tile's layer and its pane. A browser tile's page is a `<webview>` in
 * the window-level guest host, outside its pane's DOM, so its tile is found
 * by the hosted-tile identity its wrapper carries.
 */
function focusReturnTargets(active: Element | null): Focusable[] {
  if (!isFocusable(active) || active === document.body) return [];
  const targets: Focusable[] = [active];
  const hosted = resolveHostedTileOwnership(active);
  const start =
    hosted === null
      ? active.parentElement
      : (document.querySelector(
          `[data-tab-instance-id="${cssEscape(hosted.instanceId)}"]`,
        ) ??
        document.querySelector(
          `[data-group-id="${cssEscape(hosted.paneId)}"][tabindex]`,
        ));
  for (
    let element: Element | null = start;
    element !== null && element !== document.body;
    element = element.parentElement
  ) {
    if (isFocusable(element) && element.hasAttribute("tabindex")) {
      targets.push(element);
    }
  }
  return targets;
}

/**
 * The first recorded place, then the focused surface's active pane, that can
 * still take focus; failing those, the focused surface's own restore. A
 * composer that mounted under the overlay was refused its autofocus while
 * hidden, and nothing else asks it again.
 */
function placeFocus(
  targets: readonly Focusable[],
  showedFocusRing: boolean,
): void {
  for (const target of [...targets, ...activePaneTargets()]) {
    if (!canTakeFocus(target)) continue;
    target.focus({ preventScroll: true, focusVisible: showedFocusRing });
    const landed = document.activeElement;
    // A browser page's `<webview>` and its key catcher hand focus to each
    // other as the page's input is held and released.
    if (
      landed !== null &&
      (landed === target || sameBrowserGuest(target, landed))
    ) {
      return;
    }
  }
  restoreFocusedSurfaceFocus();
}

/**
 * Whether focus is on the frame of the open overlay around the named opener.
 * Nobody moved it there: Radix focuses an open dialog's frame when a node goes
 * from it (a spinner on the opener) while focus is on the body, as it is
 * between a close and its focus step. An unnamed opener is only where focus
 * happened to be: the dialog may have moved on, and focusing a tab selects it.
 */
function isFrameAroundOpener(active: Element, closing: ReturnTargets): boolean {
  return (
    closing.named &&
    overlayReturnTargets.has(active) &&
    closing.targets.some((target) => target === active)
  );
}

function completeFocusReturn(record: ReturnTargets): void {
  for (const complete of record.completions) complete();
  record.completions.length = 0;
}

/**
 * Adds a closing overlay's places to the open overlay holding `element`,
 * leaving out those inside that overlay and those it already has, and its
 * interrupted request when that overlay has none of its own.
 */
function handOver(element: Element, closing: ReturnTargets): boolean {
  for (
    let node: Element | null = element;
    node !== null;
    node = node.parentElement
  ) {
    const record = overlayReturnTargets.get(node);
    if (record === undefined) continue;
    for (const target of closing.targets) {
      if (!node.contains(target) && !record.targets.includes(target)) {
        record.targets.push(target);
      }
    }
    record.interrupted ??= closing.interrupted;
    record.completions.push(...closing.completions);
    closing.completions.length = 0;
    return true;
  }
  return false;
}

/**
 * The focused workspace surface's active pane: its selected tile, then the
 * pane. A pane is active only within its own surface, and a split shows
 * several surfaces, so the surface is what picks one.
 */
function activePaneTargets(): Focusable[] {
  const pane = document.querySelector(
    '[data-surface-ref][data-focused="true"] [data-testid="tab-group"][data-active="true"]',
  );
  if (pane === null) return [];
  const targets: Focusable[] = [];
  const layer = pane.querySelector(
    '[data-testid="pane-tab-layer"][data-selected="true"]',
  );
  if (isFocusable(layer)) targets.push(layer);
  if (isFocusable(pane)) targets.push(pane);
  return targets;
}

/** Still in the document and not hidden from the person: a parked tile's page is neither seen nor typed into. */
function canTakeFocus(target: Focusable): boolean {
  return (
    target.isConnected &&
    target.closest('[aria-hidden="true"], [inert], [hidden]') === null
  );
}

function isFocusable(element: Element | null): element is Focusable {
  return element instanceof HTMLElement || element instanceof SVGElement;
}
