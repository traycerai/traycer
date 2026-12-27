import { useMemo, useState, useSyncExternalStore } from "react";
import type { ArtifactIndexSession } from "./artifact-index-session";

/**
 * The task's deletions as the index lane has stated them, for keying a read
 * of the Deleted list or the kept files: a read made under one generation is
 * current until the generation moves.
 */
export interface IndexDeletionsGeneration {
  /** Cache scope for one display session, across deletions in that session. */
  readonly sessionKey: string;
  /**
   * The generation's cache identity: one session's deletions cue, named
   * apart from every other session's, since each counts from 0.
   */
  readonly key: string;
  readonly cue: number;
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
 * The generation used to draw the Deleted list. A held display session keeps
 * its last confirmed generation so it can draw the same cached pages.
 */
export function useDisplayedIndexDeletionsGeneration(
  displaySession: ArtifactIndexSession | null,
  activeSession: ArtifactIndexSession | null,
): IndexDeletionsGeneration | null {
  const cue = useSyncExternalStore(
    displaySession === null ? NO_SUBSCRIPTION : displaySession.store.subscribe,
    displaySession === null
      ? NO_CUE
      : () => displaySession.store.getState().deletionsCue,
  );
  const serial = displaySession === null ? null : sessionSerial(displaySession);
  const [lastConfirmed, setLastConfirmed] = useState<{
    readonly serial: number;
    readonly cue: number;
  } | null>(null);
  const confirmed = serial !== null && displaySession === activeSession;
  if (
    confirmed &&
    cue !== null &&
    (lastConfirmed?.serial !== serial || lastConfirmed.cue !== cue)
  )
    setLastConfirmed({ serial, cue });
  const heldCue = lastConfirmed?.serial === serial ? lastConfirmed.cue : null;
  const drawnCue = confirmed ? cue : heldCue;
  return useMemo(
    () =>
      serial === null || drawnCue === null
        ? null
        : {
            sessionKey: `deletions:${serial}`,
            key: `deletions:${serial}:${drawnCue}`,
            cue: drawnCue,
            stated: drawnCue > 0,
          },
    [serial, drawnCue],
  );
}
