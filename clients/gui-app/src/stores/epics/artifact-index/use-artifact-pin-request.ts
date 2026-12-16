import { useCallback, useEffect, useRef } from "react";
import type {
  ArtifactIndexSession,
  ArtifactPinOutcome,
} from "./artifact-index-session";

/**
 * Asks `session` for one artifact's answer at the row grade, for an action a
 * person started on an artifact nothing on screen may hold (opening a search
 * hit, a chip, a reference): latest wins, so a newer request or the caller
 * unmounting ends the one before as `cancelled`. Otherwise it ends only on an
 * answer or the session closing.
 */
export function useArtifactPinRequest(
  session: ArtifactIndexSession | null,
): (artifactId: string) => Promise<ArtifactPinOutcome> {
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  return useCallback(
    (artifactId: string): Promise<ArtifactPinOutcome> => {
      pending.current?.abort();
      pending.current = null;
      if (session === null) {
        return Promise.resolve<ArtifactPinOutcome>({ state: "cancelled" });
      }
      const controller = new AbortController();
      pending.current = controller;
      return session
        .awaitPinAnswer(artifactId, "row", controller.signal)
        .then((outcome) => {
          if (pending.current === controller) pending.current = null;
          return outcome;
        });
    },
    [session],
  );
}
