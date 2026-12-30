import type {
  EpicIndexContent,
  EpicIndexDeletedArtifact,
  EpicIndexPinGrade,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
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
  | {
      readonly state: "deleted";
      readonly marker: EpicIndexDeletedArtifact | null;
    }
  | { readonly state: "unknownId" };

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
  const pin = indexPinOf(session.store.getState(), artifactId);
  if (session.pages === undefined) return artifactPinView(pin, grade);
  const { scope } = session.pages.store.getState();
  if (scope === null) return artifactPinView(null, grade);
  if (pin !== null && !scope.current())
    return artifactPinView({ ...pin, answer: null }, grade);
  return artifactPinView(pin, grade);
}
