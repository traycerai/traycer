import { useEffect, useSyncExternalStore } from "react";
import type { EpicIndexLevelKey } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
} from "@/stores/epics/artifact-index/artifact-index-store";

/** The task's root level, held for its total alone. */
const ROOT_LEVEL_KEY: EpicIndexLevelKey = {
  position: { kind: "root" },
  sort: { field: "updated", direction: "desc" },
  filter: { statuses: [], kinds: [] },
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
