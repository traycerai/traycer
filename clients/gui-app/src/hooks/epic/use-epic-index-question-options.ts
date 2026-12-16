import { useCallback, useSyncExternalStore } from "react";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

/** How long an answer serves repeat asks before it is asked again. */
const EPIC_INDEX_ANSWER_STALE_MS = 5_000;

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * The query options every `epic.index.*` question shares.
 *
 * A question is answered from the serving computer's whole index or not at
 * all: `unavailable` (`notOpen`, `loading`) is never "not found". So a
 * question is asked only while the task's index lane says its serving
 * computer holds the index as confirmed (`indexConfirmed`), and only when the
 * task reads its artifacts through the lane at all: with no index session the
 * caller reads the task's own artifacts, and asks nothing.
 *
 * An `unavailable` answer is stale at once and is asked again when the lane
 * next turns confirmed: the question is disabled while the lane is not, and
 * TanStack fetches a stale query when it is enabled again. Nothing asks again
 * on a timer, so a serving computer that keeps answering `unavailable`
 * cannot make the app loop: each new ask needs the lane to stop and resume
 * holding the index as confirmed, or a new reader to mount.
 */
export function useEpicIndexQuestionOptions(
  session: ArtifactIndexSession | null,
  enabled: boolean,
): {
  readonly enabled: boolean;
  readonly staleTime: (query: {
    readonly state: { readonly data: { readonly kind: string } | undefined };
  }) => number;
} {
  const indexConfirmed = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () => session?.store.getState().indexConfirmed ?? false,
  );
  const staleTime = useCallback(
    (query: {
      readonly state: { readonly data: { readonly kind: string } | undefined };
    }): number =>
      query.state.data?.kind === "unavailable" ? 0 : EPIC_INDEX_ANSWER_STALE_MS,
    [],
  );
  return {
    enabled: enabled && session !== null && indexConfirmed,
    staleTime,
  };
}
