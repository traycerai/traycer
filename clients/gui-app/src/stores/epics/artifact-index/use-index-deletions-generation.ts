import { useMemo, useSyncExternalStore } from "react";
import type { ArtifactIndexSession } from "./artifact-index-session";
import { useArtifactIndexSession } from "./artifact-index-session-context";

/**
 * The task's deletions as the index lane has stated them, for keying a read
 * of the Deleted list or the kept files: a read made under one generation is
 * current until the generation moves.
 */
export interface IndexDeletionsGeneration {
  /**
   * The generation's cache identity: one session's deletions cue, named
   * apart from every other session's, since each counts from 0.
   */
  readonly key: string;
  /**
   * Whether the lane has stated the task's deletions yet. It always does
   * once its first `standing` arrives; until then no read is current.
   */
  readonly stated: boolean;
}

const sessionSerials = new WeakMap<ArtifactIndexSession, number>();
let lastSessionSerial = 0;

function sessionSerial(session: ArtifactIndexSession): number {
  const known = sessionSerials.get(session);
  if (known !== undefined) return known;
  lastSessionSerial += 1;
  sessionSerials.set(session, lastSessionSerial);
  return lastSessionSerial;
}

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const NO_CUE = (): null => null;

/**
 * The generation of the task's deletions while the task is read through
 * the index lane: its session's deletions cue, which moves each time the
 * lane says the deleted set changed (a deletion, a restore, a purge, a
 * marker), and on a reconnect or a new authority epoch. `null` off the lane,
 * where the projection's deleted set says when the lists change.
 */
export function useIndexDeletionsGeneration(): IndexDeletionsGeneration | null {
  const session = useArtifactIndexSession();
  const cue = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    session === null ? NO_CUE : () => session.store.getState().deletionsCue,
  );
  return useMemo(
    () =>
      session === null || cue === null
        ? null
        : {
            key: `deletions:${sessionSerial(session)}:${cue}`,
            stated: cue > 0,
          },
    [session, cue],
  );
}
