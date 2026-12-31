/**
 * The channel between `RootDndProvider` (which ends the tear-off drag) and the
 * route-tree component that owns the "open in new window" flow.
 *
 * Keep the detach hook under the route outlet. Without a router,
 * useRouterState throws where useNavigate only warns. RootDndProvider
 * must still work outside a router.
 *
 * WHY `null` IS NOT `{ isAvailable: false }`. The two states mean different
 * things and collapsing them would hide a production failure:
 *
 *   null                              nobody is listening - the owner never
 *                                     mounted. Under a router this is a DEFECT.
 *   { isAvailable: false }            the owner is listening and says no
 *                                     (no desktop bridge, or the epic flow is
 *                                     unavailable). Entirely normal.
 *
 * Treating a missing owner as unavailable would silently turn tear-offs
 * into ordinary drops that can reorder the tab.
 */
import type { HeaderTab } from "@/stores/tabs/types";

export interface TabDetachHandler {
  readonly isAvailable: boolean;
  readonly requestOpen: (tab: HeaderTab) => void;
}

let handler: TabDetachHandler | null = null;

/**
 * Publish the handler. Called by the route-tree owner on mount and whenever the
 * flow identity changes; returns the unsubscribe so the owner can withdraw it.
 */
export function publishTabDetachHandler(next: TabDetachHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

/** Distinguish a missing owner from an unavailable action. */
export function readTabDetachHandler(): TabDetachHandler | null {
  return handler;
}

/** Test seam: drop any published handler between cases. */
export function resetTabDetachHandler(): void {
  handler = null;
}
