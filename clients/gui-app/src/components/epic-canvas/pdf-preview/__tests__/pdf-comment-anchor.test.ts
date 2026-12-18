import { describe, expect, it } from "vitest";
import {
  encodePdfCommentBox,
  pdfCommentBox,
  readPdfCommentAnchor,
  rotatePdfCommentBox,
} from "../pdf-comment-anchor";

describe("PDF comment positions", () => {
  it("keeps a region on the same content when the page zooms and rotates", () => {
    const box = { left: 1000, top: 2000, right: 4000, bottom: 6000 };
    const normal = pdfCommentBox(
      new DOMRect(30, 110, 60, 120),
      new DOMRect(10, 50, 200, 300),
    );
    expect(normal).toEqual(box);
    expect(
      pdfCommentBox(
        new DOMRect(80, 140, 120, 240),
        new DOMRect(40, 20, 400, 600),
      ),
    ).toEqual(box);
    const rotated = rotatePdfCommentBox(box, 90);
    expect(rotated).toEqual({
      left: 4000,
      top: 1000,
      right: 8000,
      bottom: 4000,
    });
    expect(rotatePdfCommentBox(rotated, -90)).toEqual(box);
  });

  it("bounds a drag to one page and only restores it on its saved revision", () => {
    const box = pdfCommentBox(
      new DOMRect(-20, 40, 160, 30),
      new DOMRect(0, 0, 100, 100),
    );
    if (box === null) throw new Error("Expected a region");
    const sha = "a".repeat(64);
    const id = encodePdfCommentBox(sha, box);
    expect(readPdfCommentAnchor("Page 2", id, sha)).toEqual({
      page: 2,
      box: { left: 0, top: 4000, right: 10000, bottom: 7000 },
    });
    expect(readPdfCommentAnchor("Page 2", id, "b".repeat(64))).toBeNull();
  });
});
