import { describe, expect, it } from "vitest";
import {
  commentAnchorStatus,
  HtmlSource,
  locateElement,
  type CommentAnchorQuery,
} from "@traycer/html-source";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import {
  deriveFrameCommentPositions,
  frameCommentStatus,
} from "@/lib/comments/frame-comment-positions";

const BOARD = `<main data-tid="root"><h1 data-tid="title">Launch plan</h1><p data-tid="body">Ship it</p></main>`;

function frameThread(
  threadId: string,
  data: Partial<CommentThreadWire["data"]>,
): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [],
    data: { createdByUserId: "user-1", ...data },
  };
}

describe("frameCommentStatus", () => {
  it("is present for an element that exists once", () => {
    const thread = frameThread("t", {
      anchorKind: "element",
      elementId: "title",
    });
    expect(frameCommentStatus(new HtmlSource(BOARD), thread)).toBe("present");
  });

  it("is missing for an element that was removed", () => {
    const thread = frameThread("t", {
      anchorKind: "element",
      elementId: "gone",
    });
    expect(frameCommentStatus(new HtmlSource(BOARD), thread)).toBe("missing");
  });

  it("is missing when the tid is duplicated", () => {
    const source = `<p data-tid="dup">a</p><p data-tid="dup">b</p>`;
    const thread = frameThread("t", {
      anchorKind: "element",
      elementId: "dup",
    });
    expect(frameCommentStatus(new HtmlSource(source), thread)).toBe("missing");
  });

  it("is missing for a text thread whose quote was removed", () => {
    const thread = frameThread("t", {
      anchorKind: "text",
      elementId: "title",
      quotedText: "Retire plan",
    });
    expect(frameCommentStatus(new HtmlSource(BOARD), thread)).toBe("missing");
  });

  it("is present for a text thread whose quote is still in the element", () => {
    const thread = frameThread("t", {
      anchorKind: "text",
      elementId: "title",
      quotedText: "Launch",
    });
    expect(frameCommentStatus(new HtmlSource(BOARD), thread)).toBe("present");
  });

  it("is unavailable for a reader's quote on a page too large to read", () => {
    const thread = frameThread("t", {
      anchorKind: "artifact",
      quotedText: "Ship it",
      before: "Launch plan ",
      after: "",
    });
    const source = new HtmlSource(`${BOARD}${"<br>".repeat(100_001)}`);
    expect(frameCommentStatus(source, thread)).toBe("unavailable");
  });
});

describe("deriveFrameCommentPositions", () => {
  const boards = [
    { path: "index.html", source: new HtmlSource(BOARD), reading: false },
    { path: "about.html", source: new HtmlSource(BOARD), reading: false },
  ];

  it("pins an artifact thread at position 0", () => {
    const { positions } = deriveFrameCommentPositions(
      [frameThread("whole", { anchorKind: "artifact" })],
      boards,
      new Set(),
      new Map(),
    );
    expect(positions.get("whole")).toBe(0);
  });

  it("positions an element thread at its start tag in the board source", () => {
    const { positions } = deriveFrameCommentPositions(
      [
        frameThread("title", {
          anchorKind: "element",
          artboard: "index.html",
          elementId: "title",
        }),
      ],
      boards,
      new Set(),
      new Map(),
    );
    expect(positions.get("title")).toBe(BOARD.indexOf("<h1"));
  });

  it("orders a later board after every thread of an earlier one", () => {
    const { positions } = deriveFrameCommentPositions(
      [
        frameThread("late-board", {
          anchorKind: "element",
          artboard: "about.html",
          elementId: "root",
        }),
        frameThread("early-board", {
          anchorKind: "element",
          artboard: "index.html",
          elementId: "body",
        }),
      ],
      boards,
      new Set(),
      new Map(),
    );
    expect(positions.get("late-board")).toBeGreaterThan(
      positions.get("early-board") ?? Number.POSITIVE_INFINITY,
    );
  });

  it("leaves out threads whose element is missing or whose board is unknown", () => {
    const { positions } = deriveFrameCommentPositions(
      [
        frameThread("removed", {
          anchorKind: "element",
          artboard: "index.html",
          elementId: "gone",
        }),
        frameThread("no-board", {
          anchorKind: "element",
          artboard: "elsewhere.html",
          elementId: "title",
        }),
      ],
      boards,
      new Set(),
      new Map(),
    );
    expect(positions.size).toBe(0);
  });

  it("names as unread a thread on a board being read, and not one whose element a read board lacks", () => {
    const element = (artboard: string, elementId: string) => ({
      anchorKind: "element" as const,
      artboard,
      elementId,
    });
    const { positions, unread } = deriveFrameCommentPositions(
      [
        frameThread("waiting", element("reading.html", "title")),
        frameThread("removed", element("index.html", "gone")),
      ],
      [
        { path: "reading.html", source: null, reading: true },
        { path: "index.html", source: new HtmlSource(BOARD), reading: false },
      ],
      new Set(),
      new Map(),
    );

    expect([...(unread ?? [])]).toEqual(["waiting"]);
    expect(positions.size).toBe(0);
  });

  it("names as unread, without a position, a thread on a board too large to read", () => {
    const element = (artboard: string) =>
      ({ anchorKind: "element", artboard, elementId: "title" }) as const;
    const { positions, unread } = deriveFrameCommentPositions(
      [
        frameThread("large", element("large.html")),
        frameThread("ordinary", element("index.html")),
      ],
      [
        {
          path: "large.html",
          source: new HtmlSource(`${BOARD}${"<br>".repeat(100_001)}`),
          reading: false,
        },
        { path: "index.html", source: new HtmlSource(BOARD), reading: false },
      ],
      new Set(),
      new Map(),
    );

    expect([...(unread ?? [])]).toEqual(["large"]);
    expect([...positions.keys()]).toEqual(["ordinary"]);
  });

  it("positions a reader's quote where its text starts in the file", () => {
    const { positions } = deriveFrameCommentPositions(
      [
        frameThread("quote", {
          anchorKind: "artifact",
          artboard: "about.html",
          quotedText: "Ship it",
          before: "Launch plan ",
          after: "",
        }),
      ],
      boards,
      new Set(),
      new Map(),
    );
    expect(positions.get("quote")).toBe(10_000_000 + BOARD.indexOf("Ship it"));
  });

  const onBoardSpot = frameThread("spot", {
    anchorKind: "canvas-point",
    board: "about.html",
    boardX: 150,
    boardY: 40,
  });
  const placed = (w: number) =>
    new Map([["about.html", { page: "", frame: { x: 0, y: 0, w, h: 100 } }]]);

  it("sorts a spot of a board with that board", () => {
    const { positions } = deriveFrameCommentPositions(
      [onBoardSpot],
      boards,
      new Set(),
      placed(200),
    );
    expect(positions.get("spot")).toBe(10_000_000);
  });

  it.each([
    { why: "too narrow for it now", placedBoards: placed(100) },
    { why: "that is gone", placedBoards: new Map() },
  ])("gives no position to a spot of a board $why", ({ placedBoards }) => {
    const { positions } = deriveFrameCommentPositions(
      [onBoardSpot],
      boards,
      new Set(),
      placedBoards,
    );
    expect(positions.size).toBe(0);
  });

  it.each([
    { text: "Everyone is on line today.", positioned: true },
    { text: "Everyone is online today.", positioned: false },
  ])(
    "positions a quoted word only while it stands alone: $text",
    ({ text, positioned }) => {
      const { positions } = deriveFrameCommentPositions(
        [
          frameThread("quote", {
            anchorKind: "artifact",
            artboard: "index.html",
            quotedText: "line",
            before: "Everyone is on ",
            after: " today.",
          }),
        ],
        [
          {
            path: "index.html",
            source: new HtmlSource(`<p>${text}</p>`),
            reading: false,
          },
        ],
        new Set(),
        new Map(),
      );

      expect(positions.has("quote")).toBe(positioned);
    },
  );

  it.each([
    {
      why: "whose words the page no longer has",
      data: {
        artboard: "index.html",
        quotedText: "Retire plan",
        before: "",
        after: "",
      },
    },
    {
      why: "on a page that is gone",
      data: {
        artboard: "elsewhere.html",
        quotedText: "Ship it",
        before: "",
        after: "",
      },
    },
    {
      why: "that names only its page",
      data: { artboard: "index.html", quotedText: "Ship it" },
    },
  ])("gives no position to a reader's quote $why", ({ data }) => {
    const { positions } = deriveFrameCommentPositions(
      [frameThread("quote", { anchorKind: "artifact", ...data })],
      boards,
      new Set(),
      new Map(),
    );
    expect(positions.size).toBe(0);
  });
});

interface BoardText {
  readonly path: string;
  readonly text: string | null;
}

function queryOf(data: CommentThreadWire["data"]): CommentAnchorQuery | null {
  const { anchorKind, elementId } = data;
  if (elementId === undefined) return null;
  if (anchorKind === "element") return { kind: "element", elementId };
  if (anchorKind === "text")
    return { kind: "text", elementId, quotedText: data.quotedText ?? "" };
  return null;
}

/** The reference: every look-up reads the board's plain string for itself. */
function positionsFromFreshParses(
  threads: readonly CommentThreadWire[],
  boards: readonly BoardText[],
): [string, number][] {
  return threads.flatMap(({ threadId, data }): [string, number][] => {
    if (data.anchorKind === "artifact") return [[threadId, 0]];
    const index = boards.findIndex((board) => board.path === data.artboard);
    const text = index < 0 ? null : boards[index].text;
    const query = queryOf(data);
    if (text === null || query === null || query.kind === "artifact") return [];
    if (commentAnchorStatus(text, query) !== "present") return [];
    const located = locateElement(text, { kind: "tid", tid: query.elementId });
    if (!located.ok || located.element.startTag === null) return [];
    return [[threadId, index * 10_000_000 + located.element.startTag.start]];
  });
}

function onBoard(
  threadId: string,
  artboard: string,
  elementId: string | undefined,
  quotedText: string | undefined,
): CommentThreadWire {
  return frameThread(threadId, {
    anchorKind: quotedText === undefined ? "element" : "text",
    artboard,
    elementId,
    quotedText,
  });
}

describe("deriveFrameCommentPositions over one shared parse of each board", () => {
  const texts: readonly BoardText[] = [
    {
      path: "index.html",
      text: `<main data-tid="root"><h1 data-tid="title">Launch plan</h1><p>No id</p><p data-tid="body">Ship it</p><p data-tid="dup">a</p><p data-tid="dup">b</p></main>`,
    },
    {
      // Unclosed, wrongly nested, and a <b> the parser copies into the <p>.
      path: "broken.html",
      text: `<div><p data-tid="unclosed">open</div><b data-tid="copied">x<p>y</b>z</p><i data-tid="after">kept`,
    },
    { path: "unread.html", text: null },
  ];
  // Not in source order, so the answer's order is the threads' own.
  const threads = [
    onBoard("after-broken", "broken.html", "after", undefined),
    onBoard("body", "index.html", "body", undefined),
    onBoard("quote-there", "index.html", "title", "Launch"),
    onBoard("quote-gone", "index.html", "title", "Retire plan"),
    onBoard("no-id", "index.html", undefined, undefined),
    onBoard("removed", "index.html", "gone", undefined),
    onBoard("duplicated", "index.html", "dup", undefined),
    onBoard("unclosed", "broken.html", "unclosed", "open"),
    onBoard("copied", "broken.html", "copied", undefined),
    onBoard("unread", "unread.html", "title", undefined),
    onBoard("root", "index.html", "root", undefined),
    frameThread("whole", { anchorKind: "artifact" }),
  ];

  it("gives the positions, in the order, that a parse per thread gives", () => {
    const boards = texts.map(({ path, text }) => ({
      path,
      source: text === null ? null : new HtmlSource(text),
      reading: false,
    }));
    const expected = positionsFromFreshParses(threads, texts);
    expect(expected.map(([threadId]) => threadId)).toEqual([
      "after-broken",
      "body",
      "quote-there",
      "unclosed",
      "root",
      "whole",
    ]);

    expect([
      ...deriveFrameCommentPositions(threads, boards, new Set(), new Map())
        .positions,
    ]).toEqual(expected);
    // Again, over trees that have now been read and looked through.
    expect([
      ...deriveFrameCommentPositions(threads, boards, new Set(), new Map())
        .positions,
    ]).toEqual(expected);
  });
});
