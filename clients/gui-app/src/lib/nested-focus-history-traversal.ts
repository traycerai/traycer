import {
  defaultParseSearch,
  type HistoryLocation,
  type RouterHistory,
} from "@tanstack/react-router";
import { parseEpicTabHref } from "@/lib/history-navigation";
import {
  parseNestedFocusTargetFromHref,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import {
  markExplicitNestedFocusIntent,
  markReturnedToNestedFocusRequest,
  nameExplicitlyChosenTile,
  nestedFocusRequestIdentity,
} from "@/lib/nested-focus-navigation-intent";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";

/**
 * What a committed history destination says about a pending artifact-focus
 * request, which is the one question this module answers.
 *
 * History bypasses navigateNestedFocus and keeps the request key. The route
 * samples the nested target only on first arrival, so the key alone cannot
 * reveal a later move.
 */
type TraversedFocusDecision =
  /** The destination names a tile. Landing on it is choosing it. */
  | { readonly kind: "chose-tile"; readonly target: NestedFocusTarget }
  /**
   * The destination carries the request itself and names no tile - the person
   * has come back TO the request.
   *
   * Restore explicitly. The first Back can retire the request against its
   * original baseline and spend the auto-open key, so a second Back to the
   * request must reverse that choice. Absence could just mean StrictMode replay
   * dropped the stamp and must never revive a request.
   */
  | {
      readonly kind: "returned-to-request";
      /** Which request ({@link nestedFocusRequestIdentity}). */
      readonly request: string;
    }
  /** Nothing about a focus request. */
  | { readonly kind: "nothing" };

interface EpicTabFocusDestination {
  readonly epicId: string;
  readonly tabId: string;
  readonly decision: TraversedFocusDecision;
}

function readFocusDestination(
  location: HistoryLocation,
): EpicTabFocusDestination | null {
  const epicTab = parseEpicTabHref(location.href);
  if (epicTab === null) return null;
  const decision = ((): TraversedFocusDecision => {
    const target = parseNestedFocusTargetFromHref(location.href);
    if (target !== null) return { kind: "chose-tile", target };
    // Read as the router hands the route its search, so the request named
    // here is the one the route carries once it commits.
    const request = nestedFocusRequestIdentity(
      normalizeEpicFocusSearch(defaultParseSearch(location.search)),
    );
    return request === null
      ? { kind: "nothing" }
      : { kind: "returned-to-request", request };
  })();
  return { epicId: epicTab.epicId, tabId: epicTab.tabId, decision };
}

/**
 * Whether this notification is the history MOVING through its own entries,
 * rather than the app writing a new one.
 *
 * Allow only known traversals. PUSH and REPLACE are writes, including the
 * automatic focus that fulfills a pending request. Counting that write as
 * intent would retire the request itself.
 */
function isHistoryTraversalAction(type: string): boolean {
  return type === "BACK" || type === "FORWARD" || type === "GO";
}

/**
 * The identity of the entry a location sits on, for deciding whether the
 * history actually MOVED.
 *
 * Memory history can notify on clamped steps or go(0), and browser history can
 * notify after rolling back a blocked pop. Require a changed entry before
 * retiring a request. Keys distinguish identical hrefs. Fall back to index plus
 * href on older entries without a usable key.
 */
function entryIdentity(location: HistoryLocation): string {
  const state = location.state;
  const key = state.__TSR_key ?? state.key ?? null;
  if (key !== null && key.length > 0) return `key:${key}`;
  return `index:${String(state.__TSR_index)}|${location.href}`;
}

/**
 * Observe every history traversal's committed destination, for the life of the
 * router, and keep a pending artifact-focus request in step with where the
 * person actually is.
 *
 * Observe the committed href. Plain browser history hides its entries and the
 * browser's own controls bypass app commands. Desktop gestures and phone system
 * Back use app commands on the branded stack. Neither needs a prediction or
 * timer in navigateHistory.
 *
 * Subscribe in createAppRouter before RouterProvider registers its loader.
 * History notifies synchronously in insertion order so intent must be decided
 * before the route reacts on both backends. Unsubscribe on teardown.
 */
export function observeNestedFocusTraversals(
  history: RouterHistory,
): () => void {
  let lastIdentity = entryIdentity(history.location);
  return history.subscribe(({ location, action }) => {
    const identity = entryIdentity(location);
    const moved = identity !== lastIdentity;
    // Updated for EVERY notification, writes included: a push is where the
    // next traversal is measured from, so skipping it here would compare a
    // later landing against an entry the person has long since left.
    lastIdentity = identity;
    if (!moved || !isHistoryTraversalAction(action.type)) return;
    const destination = readFocusDestination(location);
    if (destination === null) return;
    const { decision } = destination;
    if (decision.kind === "chose-tile") {
      const { epicId, tabId } = destination;
      markExplicitNestedFocusIntent(epicId, tabId);
      nameExplicitlyChosenTile(epicId, tabId, decision.target);
      return;
    }
    if (decision.kind === "returned-to-request") {
      markReturnedToNestedFocusRequest(
        destination.epicId,
        destination.tabId,
        decision.request,
      );
    }
  });
}
