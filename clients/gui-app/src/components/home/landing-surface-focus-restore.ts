import {
  UNBOUND_LANDING_PAGE_ID,
  activeLandingTerminalInstanceId,
  landingPanelLayoutFor,
  useLandingPanelStore,
} from "@/stores/home/landing-panel-store";
import { focusTerminalInstance } from "@/lib/terminals/terminal-focus-registry";
import { focusRegisteredActiveComposer } from "@/lib/composer/composer-focus-registry";
import {
  browserGuestTileOf,
  sameBrowserGuest,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";

/**
 * Whether focus on `target` is focus in this surface: an element inside it,
 * or the page of a browser tile it shows. That page's `<webview>`, and the key
 * catcher that stands in for it while its input is held, live in the
 * window-level guest host, outside the surface's DOM.
 */
export function landingSurfaceOwnsFocus(
  surface: HTMLElement,
  target: Element,
): boolean {
  if (surface.contains(target)) return true;
  const tile = browserGuestTileOf(target);
  return tile !== null && surface.contains(tile);
}

/**
 * Puts the caret back where this surface last had it, in the order the surface
 * itself ranks its endpoints: a maximized terminal owns the pane outright, then
 * the element that actually held focus, then the active composer.
 *
 * Its own module rather than an inline effect body, so the surface's effect
 * stays a list of GUARDS - who may restore, and when - with the ranking read on
 * its own, and so the ranking can be driven directly: the surface reaches it
 * through a focus-in transition on a fully mounted home page, and through the
 * restore it registers for an overlay's close step, both a long way to come
 * for a decision that is a pure read of the panel store. A `.tsx` cannot
 * export it either - one non-component export there breaks fast refresh for
 * the whole file.
 */
export function restoreLandingSurfaceFocus(
  draftId: string | null,
  surface: HTMLDivElement | null,
  previous: HTMLElement | null,
): void {
  const panelState = useLandingPanelStore.getState();
  const layout = landingPanelLayoutFor(
    panelState,
    draftId ?? UNBOUND_LANDING_PAGE_ID,
  );
  if (layout.panelOpen && layout.maximized) {
    // The maximized panel's active row is not necessarily a terminal - the
    // strip is mixed - and only a terminal claims a terminal focus request, so
    // a browser row or the chooser falls through to the restore below.
    const instanceId = activeLandingTerminalInstanceId(panelState);
    if (instanceId !== null) {
      focusTerminalInstance(instanceId);
      return;
    }
  }

  if (
    surface !== null &&
    previous !== null &&
    previous.isConnected &&
    landingSurfaceOwnsFocus(surface, previous)
  ) {
    previous.focus({ preventScroll: true });
    if (focusLandedOn(previous, document.activeElement)) return;
  }
  // Never fall back to a retained inactive split partner here. A local
  // composer that has not registered yet (its surface is still loading)
  // focuses itself through its own autofocus when it mounts.
  focusRegisteredActiveComposer();
}

/**
 * Focus reached `previous`, or the browser page it stands for: a held page's
 * key catcher hands focus to its `<webview>` once the hold has cleared.
 */
function focusLandedOn(previous: HTMLElement, active: Element | null): boolean {
  if (active === null) return false;
  return (
    active === previous ||
    previous.contains(active) ||
    sameBrowserGuest(previous, active)
  );
}
