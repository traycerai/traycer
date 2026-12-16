/**
 * The pin primitive: show one artifact outside any level.
 *
 * While the calling component is mounted, the id is pinned on the open
 * task's index lane at `grade` (`row` for a title, a card or a chip;
 * `content` for what renders content: a tile, a viewer, an inline page).
 * Holders share one pin by reference count, held at the highest grade any of
 * them wants, and it is released as soon as the last one unmounts.
 *
 * It answers one of four states, and only these may be acted on:
 *
 * - `live` - the row, its ancestor chain and, at the `content` grade, its
 *   content references (`confirmed` or `unavailable`; never read
 *   `unavailable` as empty). `readToken` is what to pass to `markRead` once
 *   this answer is shown: the activity drawn, in the history it belongs to.
 * - `deleted` - the marker: the artifact is gone, by statement.
 * - `unknownId` - the serving computer, holding the whole index, knows no
 *   such artifact.
 * - `pending` - not answered yet. Wait; never close or refuse on it.
 *   `previous` is the last answer this device heard for the id, for drawing
 *   while it waits, and is not an answer.
 *
 * `null` when there is no id or the task is not read through the index lane.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  EpicIndexContent,
  EpicIndexDeletedArtifact,
  EpicIndexPinGrade,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import { useArtifactIndexSession } from "./artifact-index-session-context";
import {
  indexPinOf,
  type ArtifactPinAnswer,
  type ArtifactReadToken,
  type IndexPin,
} from "./artifact-index-store";

export type ArtifactPinView =
  | { readonly state: "pending"; readonly previous: ArtifactPinAnswer | null }
  | {
      readonly state: "live";
      readonly row: EpicIndexPinnedRow;
      /** Present exactly when the pin was asked for at the `content` grade. */
      readonly content: EpicIndexContent | null;
      /** `null` when the row has no activity or no read state was in force. */
      readonly readToken: ArtifactReadToken | null;
    }
  | { readonly state: "deleted"; readonly marker: EpicIndexDeletedArtifact }
  | { readonly state: "unknownId" };

const NO_PIN = (): null => null;
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/** What a holder at `grade` may act on, from the pin the store holds. */
export function artifactPinView(
  pin: IndexPin | null,
  grade: EpicIndexPinGrade,
): ArtifactPinView {
  if (pin === null) return { state: "pending", previous: null };
  const answer = pin.answer;
  // A content holder waits through a row-grade answer for its content.
  if (
    answer === null ||
    (grade === "content" &&
      answer.state === "live" &&
      pin.answeredGrade !== "content")
  ) {
    return { state: "pending", previous: answer ?? pin.previous };
  }
  if (answer.state === "live") {
    const { activity } = answer.row;
    return {
      state: "live",
      row: answer.row,
      content: grade === "content" ? answer.content : null,
      readToken:
        pin.answeredUnder === null || activity === null
          ? null
          : { history: pin.answeredUnder, activity },
    };
  }
  return answer;
}

export function useArtifactPin(
  artifactId: string | null,
  grade: EpicIndexPinGrade,
): ArtifactPinView | null {
  const session = useArtifactIndexSession();

  useEffect(() => {
    if (session === null || artifactId === null) return undefined;
    return session.acquirePin(artifactId, grade);
  }, [session, artifactId, grade]);

  const pin = useSyncExternalStore<IndexPin | null>(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    session === null || artifactId === null
      ? NO_PIN
      : () => indexPinOf(session.store.getState(), artifactId),
  );

  return useMemo(
    () =>
      session === null || artifactId === null
        ? null
        : artifactPinView(pin, grade),
    [session, artifactId, pin, grade],
  );
}
