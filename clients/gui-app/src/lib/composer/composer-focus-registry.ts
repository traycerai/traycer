import {
  cancelPrimaryFocusIntent,
  registerPrimaryFocusEndpoint,
  requestPrimaryFocusIfEligible,
  type PrimaryFocusEndpoint,
  type PrimaryFocusTarget,
} from "@/lib/focus/primary-focus-coordinator";

type ComposerFocusTarget = Extract<
  PrimaryFocusTarget,
  { readonly kind: "composer" }
>;

interface Entry {
  readonly target: ComposerFocusTarget;
  readonly isActive: boolean;
  readonly isSurfaceFocusedNow: () => boolean;
}

const entries = new Set<Entry>();

/**
 * Joins the composer focus registry.
 *
 * `isActive` is a RENDER-TIME claim, and selection can run while it is one
 * commit stale: a surface can restore focus before a background surface has
 * re-rendered and re-registered. `isSurfaceFocusedNow` uses
 * `usePaneFocusProbe()` to verify the claim against the pane's committed
 * `data-pane-focused` attribute. Registering an owner that cannot
 * currently hold focus is not an error; being SELECTED while it cannot is,
 * because focusing it pulls the tab it lives in back to the foreground.
 */
export function registerComposerFocus(
  surfaceId: string,
  endpoint: PrimaryFocusEndpoint,
  isActive: boolean,
  isSurfaceFocusedNow: () => boolean,
): () => void {
  const entry: Entry = {
    target: { kind: "composer", surfaceId },
    isActive,
    isSurfaceFocusedNow,
  };
  // An inactive composer never takes focus from a request parked for it.
  if (!isActive) {
    cancelPrimaryFocusIntent(
      (target) => target.kind === "composer" && target.surfaceId === surfaceId,
    );
  }
  entries.add(entry);
  const unregister = registerPrimaryFocusEndpoint(entry.target, endpoint);
  return () => {
    entries.delete(entry);
    unregister();
  };
}

/**
 * An entry that claims to be active AND whose surface still holds focus right
 * now. A stale claim is skipped outright rather than demoted to the inactive
 * fallback below: it is not a last-resort candidate, it is an owner that has
 * already lost the surface it was speaking for.
 */
function ownsFocusNow(entry: Entry): boolean {
  return entry.isActive && entry.isSurfaceFocusedNow();
}

export function focusActiveComposer(): boolean {
  for (const entry of entries) {
    if (ownsFocusNow(entry) && requestPrimaryFocusIfEligible(entry.target)) {
      return true;
    }
  }
  for (const entry of entries) {
    if (
      !entry.isActive &&
      entry.isSurfaceFocusedNow() &&
      requestPrimaryFocusIfEligible(entry.target)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Focuses a composer only when one has explicitly registered as active.
 *
 * Mount-time autofocus and picker close hand-offs must not use
 * `focusActiveComposer`'s inactive fallback: while the newly active
 * composer's surface is still loading, a retained split partner may be the
 * only endpoint in the registry.
 */
export function focusRegisteredActiveComposer(): boolean {
  for (const entry of entries) {
    if (!ownsFocusNow(entry)) continue;
    if (requestPrimaryFocusIfEligible(entry.target)) return true;
  }
  return false;
}

/**
 * Focuses only the active registered composer matching `surfaceId`.
 *
 * Composer-owned pickers hand focus back to their own editor instead of
 * picking whichever active entry sits earliest in the global registry (such as
 * an open inline message edit in the same pane).
 */
export function focusRegisteredComposerSurface(surfaceId: string): boolean {
  for (const entry of entries) {
    if (entry.target.surfaceId !== surfaceId) continue;
    if (!ownsFocusNow(entry)) continue;
    if (requestPrimaryFocusIfEligible(entry.target)) return true;
  }
  return false;
}
