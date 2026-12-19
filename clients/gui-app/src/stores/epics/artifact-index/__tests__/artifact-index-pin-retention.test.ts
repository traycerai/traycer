/**
 * What a pin keeps of an answer's content once a later answer carries none:
 * only for the same incarnation of the id (one kind, one creation time).
 * Another incarnation's content is not its own.
 */
import { describe, expect, it } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type {
  EpicIndexContent,
  EpicIndexPinAnswer,
  EpicIndexPinGrade,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  INITIAL_ARTIFACT_INDEX_STATE,
  applyIndexPinAnswer,
  indexPinOf,
  setIndexPinGrade,
  type ArtifactIndexState,
} from "../artifact-index-store";

const ID = "board";

const WITH_REFERENCES: EpicIndexContent = {
  coverage: "confirmed",
  refs: {
    refs: "head",
    head: {
      files: {
        "index.html": {
          sha256: "a".repeat(64),
          byteLength: 4,
          mediaType: "text/html",
          status: "published",
        },
      },
      capturedAt: 1,
    },
  },
};

const WITHOUT_REFERENCES: EpicIndexContent = { coverage: "unavailable" };

function answerOf(
  fields: { readonly kind: "canvas" | "html"; readonly createdAt: number },
  content: EpicIndexContent | null,
): EpicIndexPinAnswer {
  const { artifact } = entryOf(ID, fields);
  return {
    state: "live",
    row: { artifact, childCount: 0, ancestors: [] },
    ...(content === null ? {} : { content }),
  };
}

function pinned(): ArtifactIndexState {
  return setIndexPinGrade(INITIAL_ARTIFACT_INDEX_STATE, ID, "content", null);
}

function answered(
  state: ArtifactIndexState,
  grade: EpicIndexPinGrade,
  answer: EpicIndexPinAnswer,
): ArtifactIndexState {
  return applyIndexPinAnswer(state, ID, grade, answer);
}

function retainedOf(state: ArtifactIndexState) {
  return indexPinOf(state, ID)?.retainedContent ?? null;
}

describe("a pin's retained content across answers without references", () => {
  const FIRST = { kind: "canvas", createdAt: 1 } as const;

  function withReferences(): ArtifactIndexState {
    return answered(pinned(), "content", answerOf(FIRST, WITH_REFERENCES));
  }

  it("keeps the references through an answer without them for the same incarnation", () => {
    const kept = retainedOf(withReferences());
    expect(kept).not.toBeNull();

    const next = answered(
      withReferences(),
      "content",
      answerOf(FIRST, WITHOUT_REFERENCES),
    );

    expect(retainedOf(next)).toEqual(kept);
  });

  it("keeps them through a row-grade answer for the same incarnation", () => {
    const kept = retainedOf(withReferences());

    const next = answered(withReferences(), "row", answerOf(FIRST, null));

    expect(retainedOf(next)).toEqual(kept);
  });

  it("clears them on an answer without references for a canvas created at another time", () => {
    const next = answered(
      withReferences(),
      "content",
      answerOf({ kind: "canvas", createdAt: 2 }, WITHOUT_REFERENCES),
    );

    expect(retainedOf(next)).toBeNull();
  });

  it("clears them on an answer without references for another kind created at the same time", () => {
    const next = answered(
      withReferences(),
      "content",
      answerOf({ kind: "html", createdAt: 1 }, WITHOUT_REFERENCES),
    );

    expect(retainedOf(next)).toBeNull();
  });

  it("clears them on a row-grade answer for another incarnation", () => {
    const next = answered(
      withReferences(),
      "row",
      answerOf({ kind: "canvas", createdAt: 2 }, null),
    );

    expect(retainedOf(next)).toBeNull();
  });

  it("replaces them with the references of an answer for another incarnation that has them", () => {
    const next = answered(
      withReferences(),
      "content",
      answerOf({ kind: "canvas", createdAt: 2 }, WITH_REFERENCES),
    );

    expect(retainedOf(next)).toEqual(WITH_REFERENCES);
  });
});
