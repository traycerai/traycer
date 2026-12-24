import { describe, expect, it } from "vitest";
import { canvasElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  followInsertedIds,
  noteServedRevision,
  recordInsertedId,
} from "@/lib/comments/board-file-order";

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
    recordInsertedId(file, FIRST, { at: 10, length: 5, sha256After: SECOND });
    recordInsertedId(file, SECOND, { at: 20, length: 7, sha256After: THIRD });

    expect(followInsertedIds(file, THIRD)).toMatchObject({
      servedSha256: THIRD,
      element: { marker: 52 },
    });
  });

  it("is unknown on a revision no id of this app led to", () => {
    const file = picked("boards/unknown.html");
    recordInsertedId(file, FIRST, { at: 10, length: 5, sha256After: SECOND });

    expect(followInsertedIds(file, THIRD)).toBeNull();
  });

  it("forgets an id once the file is put back to before it", () => {
    const file = picked("boards/put-back.html");
    recordInsertedId(file, FIRST, { at: 10, length: 5, sha256After: SECOND });
    noteServedRevision(file, SECOND);

    noteServedRevision(file, FIRST);

    expect(followInsertedIds(file, SECOND)).toBeNull();
  });
});
