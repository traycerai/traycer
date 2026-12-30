import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { HtmlSource } from "@traycer/html-source";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { orderFrameThreads } from "@/components/comments/use-ordered-frame-threads";
import { ThreadAnchor } from "@/editor-core/extensions/thread-anchor";
import {
  countOpenThreads,
  filterThreadsByStatus,
  scanThreadAnchorsFromDoc,
  sortThreadsByDocumentOrder,
  type AnchorPositionMap,
} from "@/lib/comments/comment-filter-utils";
import { deriveFrameCommentPositions } from "@/lib/comments/frame-comment-positions";

function makeThread(
  id: string,
  resolved: boolean,
  createdAt: number,
): CommentThreadWire {
  return {
    threadId: id,
    resolved,
    createdAt,
    comments: [],
    data: {
      quotedText: "snippet",
      createdByUserId: "user-1",
      createdByHandle: "user1",
    },
  };
}

function threadAnchoredAt(
  threadId: string,
  createdAt: number,
  data: Partial<CommentThreadWire["data"]>,
): CommentThreadWire {
  return {
    ...makeThread(threadId, false, createdAt),
    data: { createdByUserId: "user-1", ...data },
  };
}

function makeAnchors(
  entries: ReadonlyArray<readonly [string, number]>,
): AnchorPositionMap {
  return { positions: new Map(entries) };
}

describe("filterThreadsByStatus", () => {
  const open = makeThread("t-open", false, 100);
  const resolved = makeThread("t-resolved", true, 200);

  it("'open' tab keeps only unresolved threads", () => {
    expect(filterThreadsByStatus([open, resolved], "open")).toEqual([open]);
  });

  it("'resolved' tab keeps only resolved threads", () => {
    expect(filterThreadsByStatus([open, resolved], "resolved")).toEqual([
      resolved,
    ]);
  });

  it("'all' tab keeps everything", () => {
    expect(filterThreadsByStatus([open, resolved], "all")).toEqual([
      open,
      resolved,
    ]);
  });
});

describe("sortThreadsByDocumentOrder", () => {
  it("sorts threads by their anchor position ascending", () => {
    const threads = [
      makeThread("t-late", false, 1),
      makeThread("t-early", false, 2),
      makeThread("t-mid", false, 3),
    ];
    const anchors = makeAnchors([
      ["t-early", 5],
      ["t-mid", 20],
      ["t-late", 99],
    ]);
    const sorted = sortThreadsByDocumentOrder(threads, anchors).map(
      (t) => t.thread.threadId,
    );
    expect(sorted).toEqual(["t-early", "t-mid", "t-late"]);
  });

  it("sinks orphans (anchor missing) below anchored threads", () => {
    const threads = [
      makeThread("t-orphan-old", false, 100),
      makeThread("t-anchored", false, 200),
      makeThread("t-orphan-new", false, 300),
    ];
    const anchors = makeAnchors([["t-anchored", 50]]);
    const sorted = sortThreadsByDocumentOrder(threads, anchors);
    expect(sorted.map((t) => t.thread.threadId)).toEqual([
      "t-anchored",
      "t-orphan-old",
      "t-orphan-new",
    ]);
    expect(sorted[0].anchorPosition).toBe(50);
    expect(sorted[1].anchorPosition).toBeNull();
  });

  it("breaks ties between two orphans by createdAt", () => {
    const threads = [
      makeThread("t-newer", false, 200),
      makeThread("t-older", false, 50),
    ];
    const anchors = makeAnchors([]);
    const sorted = sortThreadsByDocumentOrder(threads, anchors).map(
      (t) => t.thread.threadId,
    );
    expect(sorted).toEqual(["t-older", "t-newer"]);
  });

  // Threads at one place are told apart by age. In each of these the ids sort
  // the other way round.
  it("lists a canvas's comments outside its boards in the order of their pin numbers", () => {
    const spot = { anchorKind: "canvas-point" as const, page: "p", x: 0, y: 0 };
    const threads = [
      threadAnchoredAt("c-spot", 3, spot),
      threadAnchoredAt("d-on-an-item", 2, { ...spot, x: 90, noteId: "box" }),
      threadAnchoredAt("e-on-the-canvas", 1, { anchorKind: "artifact" }),
    ];
    const pins = new Map(
      orderFrameThreads(threads).map(({ thread, number }) => [
        thread.threadId,
        number,
      ]),
    );

    const listed = sortThreadsByDocumentOrder(
      threads,
      deriveFrameCommentPositions(threads, [], new Set(["box"]), new Map()),
    );

    expect(listed.map(({ thread }) => pins.get(thread.threadId))).toEqual([
      1, 2, 3,
    ]);
  });

  it("lists two comments that start on the same character of a document oldest first", () => {
    const schema = getSchema([StarterKit, ThreadAnchor]);
    const words = schema.text(
      "Ship it",
      ["a-newer", "b-older"].map((threadId) =>
        schema.mark("threadAnchor", { threadId }),
      ),
    );
    const threads = [
      makeThread("a-newer", false, 2),
      makeThread("b-older", false, 1),
    ];

    const listed = sortThreadsByDocumentOrder(
      threads,
      scanThreadAnchorsFromDoc(
        schema.node("doc", null, schema.node("paragraph", null, words)),
      ),
    );

    expect(
      listed.map(({ thread, anchorPosition }) => [
        thread.threadId,
        anchorPosition,
      ]),
    ).toEqual([
      ["b-older", 1],
      ["a-newer", 1],
    ]);
  });

  it("lists two comments on one board element oldest first", () => {
    const board = "boards/a.html";
    const onTitle = {
      anchorKind: "element" as const,
      artboard: board,
      elementId: "title",
    };
    const threads = [
      threadAnchoredAt("a-newer", 2, onTitle),
      threadAnchoredAt("b-older", 1, onTitle),
    ];
    const source = new HtmlSource('<h1 data-tid="title">Launch plan</h1>');

    const listed = sortThreadsByDocumentOrder(
      threads,
      deriveFrameCommentPositions(
        threads,
        [{ path: board, source, reading: false }],
        new Set(),
        new Map(),
      ),
    );

    expect(listed.map(({ thread }) => thread.threadId)).toEqual([
      "b-older",
      "a-newer",
    ]);
    // Both have their place on the board, and it is the same one.
    expect(new Set(listed.map(({ anchorPosition }) => anchorPosition))).toEqual(
      new Set([0]),
    );
  });
});

describe("countOpenThreads", () => {
  it("counts only unresolved threads", () => {
    const threads = [
      makeThread("a", false, 1),
      makeThread("b", true, 2),
      makeThread("c", false, 3),
      makeThread("d", true, 4),
    ];
    expect(countOpenThreads(threads)).toBe(2);
  });

  it("returns zero for an empty thread list", () => {
    expect(countOpenThreads([])).toBe(0);
  });
});
