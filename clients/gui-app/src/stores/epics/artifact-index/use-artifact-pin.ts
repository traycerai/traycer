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
 *   content references with their coverage: `confirmed`, `local` or
 *   `unavailable`, never read as empty. `local` content is shown as
 *   `confirmed` is, through the same object read, and is never taken for
 *   proof of absence or leave to write.
 * - `deleted` - the marker: the artifact is gone, by statement.
 * - `unknownId` - the serving computer, holding the whole index, knows no
 *   such artifact.
 * - `pending` - not answered yet. Wait; never close or refuse on it.
 *   `previous` is the last answer this device heard for the id, for drawing
 *   while it waits, and is not an answer.
 *
 * A content holder whose answer has no content with references gets
 * `retained`: the content with references it was last answered, to draw in
 * its place until an answer with references comes. It is not this answer's
 * content.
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
import type { ArtifactIndexSession } from "./artifact-index-session";
import {
  indexPinOf,
  withoutAnswerContent,
  type DrawnPinAnswer,
  type IndexPin,
  type IndexPinContentWithRefs,
} from "./artifact-index-store";

export type ArtifactPinView =
  | {
      readonly state: "pending";
      readonly previous: DrawnPinAnswer | null;
      readonly retained: IndexPinContentWithRefs | null;
    }
  | {
      readonly state: "live";
      readonly row: EpicIndexPinnedRow;
      /**
       * This answer's content with its own coverage; present exactly when the
       * pin was asked for at the `content` grade.
       */
      readonly content: EpicIndexContent | null;
      readonly retained: IndexPinContentWithRefs | null;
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
  if (pin === null) return { state: "pending", previous: null, retained: null };
  const answer = pin.answer;
  // A content holder waits through a row-grade answer for its content.
  if (
    answer === null ||
    answer.state === "held" ||
    (grade === "content" &&
      answer.state === "live" &&
      pin.answeredGrade !== "content")
  ) {
    const previous = answer?.state === "live" ? answer : pin.previous;
    // A row holder draws no content, whatever an earlier answer carried.
    const drawn =
      previous === null || grade === "content"
        ? previous
        : withoutAnswerContent(previous);
    return {
      state: "pending",
      previous: drawn,
      retained: retainedFor(pin, grade, drawn),
    };
  }
  if (answer.state === "live") {
    const content = grade === "content" ? answer.content : null;
    return {
      state: "live",
      row: answer.row,
      content,
      retained: retainedFor(pin, grade, answer),
    };
  }
  return answer;
}

/**
 * What a holder at `grade` draws in place of `answer`'s content: for a
 * content holder whose answer has none with references, the last that had.
 */
function retainedFor(
  pin: IndexPin,
  grade: EpicIndexPinGrade,
  answer: DrawnPinAnswer | null,
): IndexPinContentWithRefs | null {
  if (grade !== "content") return null;
  const content = answer?.state === "live" ? answer.content : null;
  if (content !== null && content.coverage !== "unavailable") return null;
  return pin.retainedContent;
}

/**
 * What a holder at `grade` may act on for `artifactId` now, read once: for
 * code that acts at a click or a command rather than drawing. It pins
 * nothing, so an id no holder pins reads `pending`.
 */
export function readArtifactPin(
  session: ArtifactIndexSession,
  artifactId: string,
  grade: EpicIndexPinGrade,
): ArtifactPinView {
  return artifactPinView(
    indexPinOf(session.store.getState(), artifactId),
    grade,
  );
}

/** A pin can lose or regain confirmation without changing its session or id. */
export function usePinAnswerConfirmed(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
): boolean {
  return useSyncExternalStore(
    session === null || artifactId === null
      ? NO_SUBSCRIPTION
      : session.store.subscribe,
    () =>
      session !== null &&
      artifactId !== null &&
      session.pinAnswerConfirmed(artifactId),
  );
}

export function useArtifactPin(
  artifactId: string | null,
  grade: EpicIndexPinGrade,
): ArtifactPinView | null {
  return useArtifactPinOn(useArtifactIndexSession(), artifactId, grade);
}

/**
 * {@link useArtifactPin} on a session the caller names: for a surface outside
 * the task's providers, which reads the session by epic
 * (`useRegisteredArtifactIndexSession`).
 */
export function useArtifactPinOn(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
  grade: EpicIndexPinGrade,
): ArtifactPinView | null {
  const pin = useHeldIndexPin(session, artifactId, grade);
  return useMemo(
    () =>
      session === null || artifactId === null
        ? null
        : artifactPinView(pin, grade),
    [session, artifactId, pin, grade],
  );
}

/**
 * Pins `artifactId` at `grade` while mounted and returns the pin as the store
 * holds it, whatever grade other holders keep it at: for a reader that draws
 * better from content another holder already pulled (a file's glyph from its
 * media type) without asking for content itself.
 */
export function useHeldIndexPin(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
  grade: EpicIndexPinGrade,
): IndexPin | null {
  useEffect(() => {
    if (session === null || artifactId === null) return undefined;
    return session.acquirePin(artifactId, grade);
  }, [session, artifactId, grade]);

  return useSyncExternalStore<IndexPin | null>(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    session === null || artifactId === null
      ? NO_PIN
      : () => indexPinOf(session.store.getState(), artifactId),
  );
}
