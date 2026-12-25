import { epicHoldsUnsavedDraft } from "@/lib/epics/epic-draft-guard";
import {
  DESKTOP_RETENTION_PROFILE,
  getRetentionProfile,
} from "@/stores/replica-memory/retention-profile";
import { tabRefKey } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";

/**
 * The global top-level-surface MRU/retention policy, shared by
 * `TopLevelTabHost`'s keep-alive layer and the stable
 * tile-surface-host membership mirror (`tile-surface-membership.ts`).
 *
 * Pure recency + cap algorithm over kind-qualified `TabRef` keys (the
 * `"<kind>:<id>"` format shared with `tabRefKey` in `stores/tabs/layout.ts`),
 * applying ONE global cap across every top-level tab kind (epic, draft,
 * history, settings) - never a per-kind cap. Callers own deriving
 * `availableKeys`/`activeKeys` from their own reactive inputs and persisting
 * `recency` between calls.
 */

/**
 * The DESKTOP cap, kept as a named constant for the suites that count against
 * it. The live value is the active retention profile's, read per recompute
 * (`retainedTopLevelSurfaceKeys`), without a platform branch here.
 */
export const MAX_RETAINED_TOP_LEVEL_SURFACES =
  DESKTOP_RETENTION_PROFILE.retainedTopLevelSurfaces;

/**
 * Advances the recency order: every currently active key moves to the
 * front, preserving the relative order of everything else. Idempotent for
 * repeated calls with the same `activeKeys` against its own prior output -
 * callers may call this unconditionally on every recompute rather than
 * gating on an active-set-changed comparison.
 */
export function advanceTopLevelSurfaceRecency(
  activeKeys: ReadonlyArray<string>,
  previousRecency: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    ...activeKeys,
    ...previousRecency.filter((key) => !activeKeys.includes(key)),
  ];
}

/**
 * The tabs whose surface holds text that only its mounted editor has (a
 * comment being written, a message being edited): unmounting one loses it.
 */
export function draftHoldingSurfaceKeys(
  tabs: ReadonlyArray<HeaderTab>,
): ReadonlyArray<string> {
  return tabs
    .filter((tab) => tab.kind === "epic" && epicHoldsUnsavedDraft(tab.epicId))
    .map(tabRefKey);
}

/** The tabs that hold an unsaved draft, and the tabs mounted right now. */
export interface DraftRetention {
  readonly draftKeys: ReadonlyArray<string>;
  readonly mountedKeys: ReadonlySet<string>;
}

/**
 * The retained subset of `availableKeys`: every active key, plus enough of
 * `recency` (in order) to fill the active profile's cap. Up to
 * `maxDraftRetainedSurfaces` additional mounted keys that hold a draft stay
 * past the cap in MRU order without taking a slot from the base window.
 * Checking `mountedKeys` (not `recency`) ensures a draft never mounts or
 * resurrects an already-evicted surface, and the profile bound preserves
 * headroom for `maxLiveEpics` eviction.
 */
export function retainedTopLevelSurfaceKeys(
  availableKeys: ReadonlyArray<string>,
  activeKeys: ReadonlyArray<string>,
  recency: ReadonlyArray<string>,
  drafts: DraftRetention,
): ReadonlyArray<string> {
  const profile = getRetentionProfile();
  const available = new Set(availableKeys);
  const availableActiveKeys = activeKeys.filter((key) => available.has(key));
  const ordered = [
    ...availableActiveKeys,
    ...recency.filter((key) => available.has(key) && !activeKeys.includes(key)),
  ];
  const baseLimit = Math.max(
    availableActiveKeys.length,
    profile.retainedTopLevelSurfaces,
  );
  const keptDrafts = ordered
    .slice(baseLimit)
    .filter(
      (key) => drafts.draftKeys.includes(key) && drafts.mountedKeys.has(key),
    )
    .slice(0, profile.maxDraftRetainedSurfaces);
  const retained = new Set([...ordered.slice(0, baseLimit), ...keptDrafts]);
  return availableKeys.filter((key) => retained.has(key));
}
