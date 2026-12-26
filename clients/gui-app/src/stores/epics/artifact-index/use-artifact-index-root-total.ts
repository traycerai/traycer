import { useEffect, useSyncExternalStore } from "react";
import type { EpicIndexLevelKey } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
  indexPinOf,
  type ArtifactIndexState,
} from "@/stores/epics/artifact-index/artifact-index-store";

/** The task's root level, held for its total alone. */
const ROOT_LEVEL_KEY: EpicIndexLevelKey = {
  position: { kind: "root" },
  sort: { field: "updated", direction: "desc" },
};
const ROOT_LEVEL_CANONICAL_KEY = canonicalIndexLevelKey(ROOT_LEVEL_KEY);

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * The rows in the task's root level as the lane last stated them, holding the
 * level while mounted; `null` with no session and until the lane states one.
 * The lane lists at the root every live artifact it reaches no live parent
 * for, so the total is above zero exactly when the task holds an artifact.
 *
 * A total outlives a subscription that ended, so a reconnect keeps it; a new
 * authority epoch voids it until the level is answered again.
 */
export function useArtifactIndexRootTotal(
  session: ArtifactIndexSession | null,
): number | null {
  useEffect(() => {
    if (session === null) return undefined;
    // A new hold draws no rows: the level is read for its total alone.
    const hold = session.holdLevel(ROOT_LEVEL_KEY);
    return () => hold.release();
  }, [session]);
  return useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () =>
      session === null
        ? null
        : (indexLevelOf(session.store.getState(), ROOT_LEVEL_CANONICAL_KEY)
            ?.total ?? null),
  );
}

// A total and a pin may both be unknown after the lane refuses coverage.
// Only the first acquisition or a covered request can still answer now.
export function awaitingLandingIndex(
  state: ArtifactIndexState,
  pendingPin: string | null,
) {
  if (state.connection !== "open" && state.connection !== "connecting")
    return false;
  const root = indexLevelOf(state, ROOT_LEVEL_CANONICAL_KEY);
  if (
    !root ||
    (root.total === null &&
      (root.coverage.state === "covered" || root.coverage.acquiring))
  )
    return true;
  if (pendingPin === null) return false;
  const pin = indexPinOf(state, pendingPin);
  return !pin || pin.grade !== null || pin.acquiring === true;
}
