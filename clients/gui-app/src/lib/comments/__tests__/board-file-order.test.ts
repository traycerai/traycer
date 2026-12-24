import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canvasElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  clearCommentIds,
  followInsertedIds,
  insertedText,
  joinBoardOrder,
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
    });
    recordInsertedId(file, SECOND, {
      at: 20,
      length: 7,
      sha256After: THIRD,
      textAfter: "third",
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

  it.each([
    { served: "that revision", sha256: SECOND },
    { served: "a later one", sha256: THIRD },
  ])(
    "lets a revision's text go once a page was served $served",
    ({ sha256 }) => {
      recordInsertedId(file, SECOND, {
        at: 20,
        length: 7,
        sha256After: THIRD,
        textAfter: "third",
      });
      expect(insertedText(file, SECOND)).toBe("second");

      noteServedRevision(file, sha256);

      expect(insertedText(file, SECOND)).toBeNull();
    },
  );
});
