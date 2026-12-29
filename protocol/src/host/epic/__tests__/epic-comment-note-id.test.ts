import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  epicCreateCommentThreadV13,
  epicCreateCommentThreadV14,
  epicCreateCommentThreadV15,
} from "@traycer/protocol/host/epic/contracts";
import { commentAnchorSchema } from "@traycer/protocol/host/epic/unary-schemas";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";

/**
 * A comment on an item drawn on a canvas carries the item's key, `noteId`, a
 * comment on quoted page text the words on each side, `before` and `after`, and
 * a comment on a spot of a board the board and the offset in it, each from the
 * minor a method added it in. A peer on an older one stores, or is given, the
 * anchor without them.
 */

const spot = {
  kind: "canvas-point" as const,
  page: "page-1",
  x: 10.5,
  y: -4,
  label: "rectangle",
};
const storedSpot = {
  createdByUserId: "user-1",
  anchorKind: "canvas-point" as const,
  page: spot.page,
  x: spot.x,
  y: spot.y,
  label: spot.label,
};
const thread = {
  threadId: "thread-1",
  resolved: false,
  createdAt: 1,
  comments: [],
  data: { ...storedSpot, noteId: "note-7" },
};

/** A `comments.listThreads` answer holding the one thread. */
function listing(listed: object) {
  return {
    artifacts: [
      {
        artifactPath: "canvases/study",
        kind: "canvas",
        title: "Study",
        warning: null,
        threads: [
          {
            thread: listed,
            anchorStatus: "present",
            anchorOrder: null,
            anchorWarning: null,
          },
        ],
      },
    ],
  };
}

describe("epic.createCommentThread@1.5", () => {
  const method = "epic.createCommentThread";
  const request = {
    epicId: "epic-1",
    artifactType: "canvas" as const,
    artifactId: "artifact-1",
    content: { type: "doc" as const, content: [] },
    quotedText: "rectangle",
    anchor: { ...spot, noteId: "note-7" },
  };

  it("keeps the item a comment is on", () => {
    expect(epicCreateCommentThreadV15.requestSchema.parse(request)).toEqual(
      request,
    );
  });

  it.each([epicCreateCommentThreadV14, epicCreateCommentThreadV13])(
    "sends a 1.$schemaVersion.minor host the spot without the item",
    ({ schemaVersion }) => {
      const prepared = prepareRequestPayload(
        hostRpcRegistry[method],
        epicCreateCommentThreadV15.schemaVersion,
        schemaVersion,
        request,
        "request-1",
        method,
      );
      expect(prepared.onWireVersion).toEqual(schemaVersion);
      expect(prepared.onWirePayload).toEqual({ ...request, anchor: spot });
    },
  );
});

describe("listing a comment on a drawn item", () => {
  it("epic.listCommentThreads gives the item from 1.4, and 1.3 drops it", () => {
    const { versions } = hostRpcRegistry["epic.listCommentThreads"][1];
    const response = { threads: [thread] };
    const dataAt = (minor: 3 | 4) =>
      versions[minor].contract.responseSchema.parse(response).threads[0]?.data;

    expect(dataAt(4)).toEqual(thread.data);
    expect(dataAt(3)).toEqual(storedSpot);
  });

  it("comments.listThreads gives the item from 1.4, and 1.3 drops it", () => {
    const response = listing(thread);

    const { versions } = hostRpcRegistry["comments.listThreads"][1];
    const dataAt = (minor: 3 | 4) =>
      versions[minor].contract.responseSchema.parse(response).artifacts[0]
        ?.threads[0]?.thread.data;

    expect(dataAt(4)).toEqual(thread.data);
    expect(dataAt(3)).toEqual(storedSpot);
  });
});

const pageQuote = { kind: "artifact" as const, artboard: "pricing.html" };
const besideQuote = { before: "Plans start at ", after: " a month" };
const storedPageQuote = {
  createdByUserId: "user-1",
  anchorKind: pageQuote.kind,
  artboard: pageQuote.artboard,
};
const quoteThread = {
  ...thread,
  data: { ...storedPageQuote, ...besideQuote },
};

describe("a comment on quoted page text", () => {
  it("is stored with its page and the words beside the quote", () => {
    const anchor = { ...pageQuote, ...besideQuote };

    expect(commentAnchorSchema.parse(anchor)).toEqual(anchor);
  });

  it("epic.listCommentThreads gives the words from 1.5, and 1.4 drops them", () => {
    const { versions } = hostRpcRegistry["epic.listCommentThreads"][1];
    const response = { threads: [quoteThread] };
    const dataAt = (minor: 4 | 5) =>
      versions[minor].contract.responseSchema.parse(response).threads[0]?.data;

    expect(dataAt(5)).toEqual(quoteThread.data);
    expect(dataAt(4)).toEqual(storedPageQuote);
  });

  it("comments.listThreads gives the words from 1.5, and 1.4 drops them", () => {
    const { versions } = hostRpcRegistry["comments.listThreads"][1];
    const response = listing(quoteThread);
    const dataAt = (minor: 4 | 5) =>
      versions[minor].contract.responseSchema.parse(response).artifacts[0]
        ?.threads[0]?.thread.data;

    expect(dataAt(5)).toEqual(quoteThread.data);
    expect(dataAt(4)).toEqual(storedPageQuote);
  });
});

const onBoard = { board: "boards/home.html", boardX: 12, boardY: 30 };
const storedBoardSpot = { ...storedSpot, ...onBoard };
const boardThread = { ...thread, data: storedBoardSpot };

describe("a comment on a spot of a board", () => {
  it("is stored with its board and the offset in it", () => {
    const anchor = { ...spot, ...onBoard };

    expect(commentAnchorSchema.parse(anchor)).toEqual(anchor);
  });

  it("is not something an app's create request can say", () => {
    const request = {
      epicId: "epic-1",
      artifactType: "canvas" as const,
      artifactId: "artifact-1",
      content: { type: "doc" as const, content: [] },
      quotedText: "board",
      anchor: { ...spot, ...onBoard },
    };

    expect(
      epicCreateCommentThreadV15.requestSchema.parse(request).anchor,
    ).toEqual(spot);
  });

  it("epic.listCommentThreads gives the board from 1.6, and 1.5 drops it", () => {
    const { versions } = hostRpcRegistry["epic.listCommentThreads"][1];
    const response = { threads: [boardThread] };
    const dataAt = (minor: 5 | 6) =>
      versions[minor].contract.responseSchema.parse(response).threads[0]?.data;

    expect(dataAt(6)).toEqual(storedBoardSpot);
    expect(dataAt(5)).toEqual(storedSpot);
  });

  it("comments.listThreads gives the board from 1.6, and 1.5 drops it", () => {
    const { versions } = hostRpcRegistry["comments.listThreads"][1];
    const response = listing(boardThread);
    const dataAt = (minor: 5 | 6) =>
      versions[minor].contract.responseSchema.parse(response).artifacts[0]
        ?.threads[0]?.thread.data;

    expect(dataAt(6)).toEqual(storedBoardSpot);
    expect(dataAt(5)).toEqual(storedSpot);
  });
});
