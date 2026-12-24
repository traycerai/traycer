import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canvasElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  clearCommentIds,
  followInsertedIds,
  forgetInsertedId,
  insertedText,
  joinBoardOrder,
  noteMissedRevision,
  noteServedRevision,
  noteStampedTid,
  recordInsertedId,
  savedTid,
  showBoardFiles,
} from "@/lib/comments/board-file-order";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useAuthStore } from "@/stores/auth/auth-store";

const FIRST = "a".repeat(64);
const SECOND = "b".repeat(64);
const THIRD = "c".repeat(64);

/** An element picked at offset 40 of the first revision of a file. */
function picked(boardPath: string) {
  return {
    artifactId: "canvas-order",
    boardPath,
    page: null,
    servedSha256: FIRST,
    element: canvasElement({ marker: 40 }),
    textRange: null,
  };
}

describe("an offset followed through the ids written since it was read", () => {
  it("moves by every id written before it", () => {
    const file = picked("boards/two.html");
    recordInsertedId(file, FIRST, {
      at: 10,
      length: 5,
      sha256After: SECOND,
      textAfter: "second",
      authority: null,
    });
    recordInsertedId(file, SECOND, {
      at: 20,
      length: 7,
      sha256After: THIRD,
      textAfter: "third",
      authority: null,
    });

    expect(followInsertedIds(file, THIRD)).toMatchObject({
      servedSha256: THIRD,
      element: { marker: 52 },
    });
  });

  it("is unknown on a revision no id of this app led to", () => {
    const file = picked("boards/unknown.html");
    recordInsertedId(file, FIRST, {
      at: 10,
      length: 5,
      sha256After: SECOND,
      textAfter: "second",
      authority: null,
    });

    expect(followInsertedIds(file, THIRD)).toBeNull();
  });

  it("forgets an id once the file is put back to before it", () => {
    const file = picked("boards/put-back.html");
    recordInsertedId(file, FIRST, {
      at: 10,
      length: 5,
      sha256After: SECOND,
      textAfter: "second",
      authority: null,
    });
    noteServedRevision(file, SECOND);

    noteServedRevision(file, FIRST);

    expect(followInsertedIds(file, SECOND)).toBeNull();
  });
});

describe("how long the ids written to a file are kept", () => {
  const file = picked("boards/kept.html");
  const known = () => followInsertedIds(file, SECOND) !== null;

  beforeEach(() => {
    recordInsertedId(file, FIRST, {
      at: 10,
      length: 5,
      sha256After: SECOND,
      textAfter: "second",
      authority: null,
    });
  });

  afterEach(() => clearCommentIds());

  it("lets them go when the last surface closes, and not before", () => {
    const closeFirst = showBoardFiles(file.artifactId);
    const closeSecond = showBoardFiles(file.artifactId);

    closeFirst();
    expect(known()).toBe(true);
    closeSecond();
    expect(known()).toBe(false);
  });

  it("keeps them past the last surface while a save waits", () => {
    const close = showBoardFiles(file.artifactId);
    const leave = joinBoardOrder(file, "save", () => undefined);

    close();
    expect(known()).toBe(true);
    leave(true);
    expect(known()).toBe(false);
  });

  it("lets them go at sign-out, with the ids no file has", () => {
    showBoardFiles(file.artifactId);
    noteStampedTid("stamped");
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
        { userId: "viewer", username: "viewer" },
        [],
      );
    // Sign-out reaches the ids through the session controller.
    getEpicSessionController();

    useAuthStore.getState().setSignedOut();

    expect(known()).toBe(false);
    expect(savedTid("stamped")).toBe("stamped");
  });

  const recordSecondId = () =>
    recordInsertedId(file, SECOND, {
      at: 20,
      length: 7,
      sha256After: THIRD,
      textAfter: "third",
      authority: null,
    });

  it.each([
    { served: "that very revision", sha256: SECOND, text: "second" },
    { served: "a later one", sha256: THIRD, text: null },
  ])(
    "keeps a revision's text only until a page is served a later one: $served",
    ({ sha256, text }) => {
      recordSecondId();

      noteServedRevision(file, sha256);

      expect(insertedText(file, SECOND, null)).toBe(text);
    },
  );

  it("still has the text of the revision before an id that was taken back", () => {
    recordSecondId();
    noteServedRevision(file, SECOND);

    forgetInsertedId(file, SECOND);

    expect(insertedText(file, SECOND, null)).toBe("second");
  });

  /** Whether any id is still known, from the first revision or the second. */
  const knownFrom = () => [
    followInsertedIds(file, SECOND) !== null,
    followInsertedIds({ ...file, servedSha256: SECOND }, THIRD) !== null,
  ];

  it.each([
    {
      when: "the first revision is served again after the last",
      take: () => {
        noteServedRevision(file, THIRD);
        noteServedRevision(file, FIRST);
      },
      kept: false,
    },
    {
      when: "a revision no id led to is served",
      take: () => noteServedRevision(file, "d".repeat(64)),
      kept: false,
    },
    {
      when: "the first revision is served again before any later one",
      take: () => {
        noteServedRevision(file, FIRST);
        noteServedRevision(file, FIRST);
      },
      kept: true,
    },
    {
      when: "the file is not at the newest revision",
      take: () => noteMissedRevision(file, THIRD),
      kept: false,
    },
    {
      when: "the file is not at a revision a later id was written on",
      take: () => noteMissedRevision(file, SECOND),
      kept: true,
    },
    {
      when: "the file is not at a revision nobody knows",
      take: () => noteMissedRevision(file, "d".repeat(64)),
      kept: true,
    },
  ])("keeps the ids: $kept, when $when", ({ take, kept }) => {
    recordSecondId();

    take();

    expect(knownFrom()).toEqual([kept, kept]);
  });
});
