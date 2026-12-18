import { useEffect, useLayoutEffect, useRef } from "react";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";

/**
 * Calls `onChange` each time the index lane says the task's deletions
 * changed, while the task is read through the lane: each bump of its
 * session's deletions cue after mount. A new session counts again from its
 * own cue, so its first change after it opens is a change too. Off the lane
 * it calls nothing; the projection's deleted set says it there.
 */
export function useIndexDeletionsChanged(onChange: () => void): void {
  const session = useArtifactIndexSession();
  const latest = useRef(onChange);
  useLayoutEffect(() => {
    latest.current = onChange;
  }, [onChange]);
  useEffect(() => {
    if (session === null) return undefined;
    let seen = session.store.getState().deletionsCue;
    return session.store.subscribe((state) => {
      if (state.deletionsCue === seen) return;
      seen = state.deletionsCue;
      latest.current();
    });
  }, [session]);
}
