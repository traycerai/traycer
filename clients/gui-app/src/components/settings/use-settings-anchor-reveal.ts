import { cssEscape } from "@/lib/dom/css-escape";
import { useEffect, useRef } from "react";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";
import type { SettingsSectionId } from "@/lib/settings-sections";

/**
 * How long after the REQUEST to keep looking for the anchor before giving up.
 *
 * The element is not there when the click happens and often is not there a
 * frame later either: panels render content behind host RPCs and behind a
 * scope gate that conceals it while the host connects. Three seconds covers a
 * cold RPC on a slow link without leaving a stale request armed long enough
 * to fire at a user who has since navigated somewhere else on purpose.
 *
 * Measured from `requestedAt`, never from when a watcher started looking: a
 * watcher that mounts later (the surface was closed and reopened) must not
 * grant an old request a fresh three seconds. Only the time a mounted surface
 * could land nothing (`canLandIn`) is left out of it: nobody has had a chance
 * to see the row yet.
 */
const REVEAL_DEADLINE_MS = 3000;

/** The time left out of a request's deadline, for a surface that takes it over. */
const heldMsByRequest = new WeakMap<SettingsRevealRequest, number>();

/**
 * How long the found element stays marked.
 *
 * Long enough to survive the smooth scroll that precedes it and still be lit
 * when the eye arrives; short enough that it reads as an answer to the click
 * rather than as a new permanent state of the row.
 */
const FLASH_MS = 1800;

/** Set on the revealed element while it is lit. See `settings-search.css`. */
const FLASH_ATTRIBUTE = "data-settings-anchor-flash";

/**
 * On the scrolling pane each settings surface wraps its panel in — the page a
 * `null`-anchor request means. Owned by the surfaces, not by the panels, so
 * every section has one however bespoke its panel is.
 *
 * Exported because a page rewinds the same pane when it opens another of its
 * areas (`useSettingsAreaStartsAtTop`).
 */
export const PANEL_PANE_SELECTOR = "[data-settings-panel-pane]";

/**
 * The reveal watchers mounted in this window: one per Settings surface on
 * screen, two only while the phone's page hands over to the modal.
 */
let mountedRevealWatchers = 0;

/**
 * The pane of the surface that took over the last hand-over, while it is
 * mounted. The surface it took over from can still be mounted, and painted,
 * beneath it.
 */
let takenOverPane: Element | null = null;

/**
 * Whether a landing can be spent in `pane`: on screen, and not in a surface on
 * its way out, whose row the person is about to stop looking at.
 */
export function canLandIn(pane: Element): boolean {
  if (useSettingsSearchStore.getState().handoffPending) return false;
  if (takenOverPane !== null && takenOverPane !== pane) return false;
  return isVisible(pane);
}

/** The one row lit in this window, and the timer that puts it out. */
let lit: { readonly row: Element; readonly timer: number } | null = null;

/**
 * Lands on `row`: scrolls its pane to it and lights it, putting out the row
 * the landing before this one lit.
 *
 * The mark outlives the request that caused it, so it is no effect's to own:
 * finding the row ends the request, clearing the request re-runs the effect
 * that found it, and a mark that effect owned would be stripped as it was set.
 *
 * ORDER IS LOAD-BEARING. The previous mark comes off first, the scroll reads
 * layout second, and only then does the new mark go on. Removing and re-adding
 * the attribute back to back would leave the browser no style recalc in
 * between, and a CSS animation that is still running does not restart for a
 * change it never observed — so asking for the same row again while it was lit
 * showed nothing. The scroll's `getBoundingClientRect` reads are the recalc
 * that separates the two.
 */
export function landOnSettingsRow(row: Element): void {
  putOutLitRow();
  scrollPaneToCenter(row);
  row.setAttribute(FLASH_ATTRIBUTE, "true");
  lit = { row, timer: window.setTimeout(putOutLitRow, FLASH_MS) };
  takeLostFocus(row);
}

/**
 * Focuses the row's first control when the landing left focus on nothing: a
 * link on the page can open another section, which hides the link, and the
 * browser then drops its focus to the document. Focus still on screen stays
 * where it is, so a search result keeps the search box's.
 *
 * Not under a touch pointer, where focusing a field opens the keyboard over the
 * row.
 */
function takeLostFocus(row: Element): void {
  const { activeElement, body } = document;
  const kept = activeElement !== null && activeElement !== body;
  if ((kept && isVisible(activeElement)) || isCoarsePointer()) return;
  const controls = row.querySelectorAll<HTMLElement>(
    `:is(button, input, [tabindex]):not(:disabled, [tabindex="-1"])`,
  );
  // Not on one that puts the setting back: the next Enter would press it.
  [...controls]
    .find(
      (control) =>
        isVisible(control) &&
        control.closest("[inert]") === null &&
        control.querySelector(".lucide-rotate-ccw") === null,
    )
    ?.focus({ preventScroll: true });
}

function putOutLitRow(): void {
  if (lit === null) return;
  window.clearTimeout(lit.timer);
  lit.row.removeAttribute(FLASH_ATTRIBUTE);
  lit = null;
}

/**
 * Scrolls to, and briefly marks, the element a search result asked for.
 *
 * Mounted once beside the panel outlet rather than inside each panel: the
 * element belongs to whichever panel is on screen, no panel knows it is being
 * searched, and one watcher cannot race a second copy of itself.
 *
 * `activeSection` is what the surface is CURRENTLY showing, in the pane
 * `paneRef` holds. A request for another section is not dropped — the click
 * that made it also started a navigation, and this hook may well run before
 * that navigation commits — it simply waits until the right panel arrives,
 * which the polling below handles for free.
 *
 * A request with a `null` anchor is a page result: once the requested section
 * is the one on screen, its pane scrolls back to the top and nothing is marked.
 *
 * `pageLoaded` says whether that section's code is here. Until it is, the pane
 * is empty and there is no top to go back to.
 *
 * A request for a `place` is the page's own to land and to spend
 * (`useLayoutRegionLanding`). This only drops it: when the surface closes, as
 * any request, or when the person leaves its page, since it has no deadline.
 */
export function useSettingsAnchorReveal(
  activeSection: SettingsSectionId | null,
  paneRef: { readonly current: HTMLElement | null },
  pageLoaded: () => boolean,
): void {
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const clearReveal = useSettingsSearchStore((state) => state.clearReveal);

  useEffect(() => {
    if (pendingReveal === null || pendingReveal.place !== null) return;
    // Its own count from here: a surface beside this one can be held longer.
    let heldMs = heldMsByRequest.get(pendingReveal) ?? 0;
    let frame = 0;
    let lookedAt = Date.now();

    const attempt = (): void => {
      const now = Date.now();
      const pane = paneRef.current;
      if (pane !== null && !canLandIn(pane)) {
        heldMs += now - lookedAt;
        heldMsByRequest.set(pendingReveal, heldMs);
        lookedAt = now;
        frame = requestAnimationFrame(attempt);
        return;
      }
      lookedAt = now;
      // Checked BEFORE looking, not only on a miss: a request that has
      // outlived its deadline must not fire just because its element happens
      // to be on screen when a watcher finally looks.
      const expired =
        now - pendingReveal.requestedAt - heldMs >= REVEAL_DEADLINE_MS;
      if (
        expired ||
        (pane !== null &&
          activeSection === pendingReveal.section &&
          pageLoaded() &&
          revealIn(pane, pendingReveal.anchor))
      ) {
        clearReveal(pendingReveal);
        return;
      }
      frame = requestAnimationFrame(attempt);
    };

    frame = requestAnimationFrame(attempt);

    return () => cancelAnimationFrame(frame);
  }, [pendingReveal, activeSection, paneRef, pageLoaded, clearReveal]);

  // Leaving the page is as final as picking another area on it: a place that
  // kept waiting would scroll and take the focus on some later visit. Only the
  // place that was waiting on the page as it was left, not one asked for since.
  const shownRef = useRef({ section: activeSection, request: pendingReveal });
  useEffect(() => {
    const left = shownRef.current;
    shownRef.current = { section: activeSection, request: pendingReveal };
    if (left.section === activeSection || left.request === null) return;
    if (left.request.place !== null && left.request.section === left.section) {
      clearReveal(left.request);
    }
  }, [activeSection, pendingReveal, clearReveal]);

  // The mark lives on a DOM node React does not know this hook touched, so a
  // real unmount mid-flash would leave it lit on a node React may reuse. While
  // another watcher is mounted the lit row may be that surface's.
  //
  // The surface closing also abandons the request that was pending as it
  // closed — it must not fire when Settings is next opened. The clear is
  // DEFERRED a tick and cancelled by the next mount of this same watcher:
  // React's development double-mount unmounts and remounts synchronously, so
  // its clear never runs, and a request armed just before the panel existed
  // (the phone's section list navigating into it) survives; a real unmount has
  // no remount to cancel it.
  //
  // One close is not an abandonment: the phone's Settings page becoming the
  // modal on a widened window, where the two surfaces' watchers mount and
  // unmount in either order. That marks a handoff first, and the request
  // stays while the handoff is pending or another watcher is mounted when the
  // closing one's clear comes due: the modal's watcher ends the handoff and
  // takes the request over.
  const deferredClearRef = useRef<number | null>(null);
  useEffect(() => {
    const pane = paneRef.current;
    mountedRevealWatchers += 1;
    if (deferredClearRef.current !== null) {
      window.clearTimeout(deferredClearRef.current);
      deferredClearRef.current = null;
    }
    const store = useSettingsSearchStore.getState();
    takenOverPane = store.handoffPending ? pane : null;
    if (store.handoffPending) store.endRevealHandoff();
    return () => {
      mountedRevealWatchers -= 1;
      if (mountedRevealWatchers === 0) putOutLitRow();
      if (takenOverPane === pane) takenOverPane = null;
      const closing = useSettingsSearchStore.getState();
      const abandoned = closing.pendingReveal;
      if (closing.handoffPending || abandoned === null) return;
      deferredClearRef.current = window.setTimeout(() => {
        deferredClearRef.current = null;
        if (mountedRevealWatchers > 0) return;
        clearReveal(abandoned);
      }, 0);
    };
  }, [paneRef, clearReveal]);
}

/**
 * Lands on the row carrying `anchor` in `pane`, or at its top for `null`.
 * `false` while there is no such row to see.
 */
function revealIn(pane: HTMLElement, anchor: string | null): boolean {
  if (anchor === null) {
    putOutLitRow();
    for (const box of [pane, shownAreaBody(pane)]) {
      box?.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
    return true;
  }
  const row = pane.querySelector(
    `[${ANCHOR_ATTRIBUTE}="${cssEscape(anchor)}"]`,
  );
  // Present is not enough. A scope gate keeps its content MOUNTED but hidden
  // while the host connects, so an element can exist, be found, and scroll
  // nowhere visible — spending the request on nothing.
  if (row === null || !isVisible(row)) return false;
  landOnSettingsRow(row);
  return true;
}

/**
 * The body of the area on screen, on a page that shows one at a time
 * (`SETTINGS_AREA_BODY_PROPS`). Beside the rail it scrolls, not the pane.
 */
export function shownAreaBody(root: Element): Element | null {
  const bodies = root.querySelectorAll("[data-settings-area-body]");
  // An area can sit inside a panel that is itself hidden, so its own panel
  // being open does not make it the one on screen.
  return [...bodies].find((body) => body.closest("[hidden]") === null) ?? null;
}

/** The attribute a panel puts on anything a search result can land on. */
export const ANCHOR_ATTRIBUTE = "data-settings-anchor";

/**
 * Scrolls ONLY the pane the row lives in, so the row lands centered in it.
 *
 * Not `scrollIntoView`. That walks every scrollable ancestor and moves each
 * one until the row is visible in all of them — and in the modal surface that
 * chain runs past the panel's own pane into the overlay's container, so the
 * whole dialog (header, rail and all) lurched upward with the panel. The pane
 * a settings panel scrolls in is the nearest ancestor that actually scrolls,
 * and it is the only one with any business moving.
 *
 * Centered, not flush to the top: a row scrolled to the top of the pane loses
 * the group heading above it, and the heading is half of what tells the user
 * they landed in the right place. A target taller than the pane has its own
 * heading at its top, so that is what lands at the pane's.
 */
function scrollPaneToCenter(target: Element): void {
  const pane = nearestScrollingAncestor(target);
  if (pane === null) return;
  const paneRect = pane.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const targetTopInPane = targetRect.top - paneRect.top + pane.scrollTop;
  const above = Math.max(0, (pane.clientHeight - targetRect.height) / 2);
  pane.scrollTo({
    top: Math.max(0, targetTopInPane - above),
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

/**
 * Scrolls that same pane back up to where `target` starts: a paged list whose
 * pager, at its foot, was just pressed. One whose top is in view stays put.
 */
export function scrollPaneUpTo(target: Element | null): void {
  const pane = target === null ? null : nearestScrollingAncestor(target);
  if (target === null || pane === null) return;
  const above =
    pane.getBoundingClientRect().top - target.getBoundingClientRect().top;
  if (above <= 0) return;
  pane.scrollTo({
    top: pane.scrollTop - above,
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

/**
 * Whether the element is rendered where a user could see it: not inside a
 * `display: none` subtree (an `<Activity mode="hidden">` scope gate, a
 * `hidden` attribute). `checkVisibility` where the engine has it; otherwise
 * `offsetParent`, which is `null` for exactly those subtrees (and for fixed
 * elements, which no settings row is).
 */
export function isVisible(element: Element): boolean {
  if (typeof element.checkVisibility === "function") {
    return element.checkVisibility();
  }
  return element instanceof HTMLElement && element.offsetParent !== null;
}

/**
 * The closest ancestor that can scroll vertically: one whose `overflow-y`
 * allows it AND whose content actually overflows. The second half matters —
 * the panel shell and several groups declare `overflow-hidden`, and a pane
 * that merely permits scrolling but has nothing to scroll would swallow the
 * request and leave the real pane above it untouched.
 */
export function nearestScrollingAncestor(element: Element): HTMLElement | null {
  let current = element.parentElement;
  while (current !== null) {
    const { overflowY } = getComputedStyle(current);
    const canScroll = overflowY === "auto" || overflowY === "scroll";
    if (canScroll && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
