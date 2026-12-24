import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  epicCreateCommentThreadV13,
  epicCreateCommentThreadV14,
} from "@traycer/protocol/host/epic/contracts";
import {
  decodeResponsePayload,
  prepareRequestPayload,
} from "@traycer/protocol/host-transport/remote/rpc-codec";

const method = "epic.createCommentThread";
const registry = hostRpcRegistry[method];
const v13 = epicCreateCommentThreadV13.schemaVersion;
const v14 = epicCreateCommentThreadV14.schemaVersion;

const baseRequest = {
  epicId: "epic-1",
  artifactType: "canvas" as const,
  artifactId: "artifact-1",
  content: { type: "doc" as const, content: [] },
  quotedText: "quoted",
};
const ids = {
  threadId: "11111111-1111-4111-8111-111111111111",
  commentId: "22222222-2222-4222-8222-222222222222",
};
const insert = {
  boardPath: "board.html",
  servedSha256: "a".repeat(64),
  startTagOffset: 12,
  tagName: "div",
};
const elementAnchor = {
  kind: "element" as const,
  artboard: "board-1",
  elementId: "33333333-3333-4333-8333-333333333333",
  label: "Hero heading",
};
const textAnchor = {
  ...elementAnchor,
  kind: "text" as const,
  startOffset: 2,
  endOffset: 9,
};
const anchors = [elementAnchor, textAnchor];

describe("epic.createCommentThread@1.4 request", () => {
  it.each(anchors)(
    "keeps the ids and the insert of a $kind anchor",
    (anchor) => {
      const request = { ...baseRequest, ids, anchor: { ...anchor, insert } };
      expect(epicCreateCommentThreadV14.requestSchema.parse(request)).toEqual(
        request,
      );
    },
  );

  it.each(anchors)(
    "sends a $kind anchor to a 1.3 host without the ids and the insert",
    (anchor) => {
      const prepared = prepareRequestPayload(
        registry,
        v14,
        v13,
        { ...baseRequest, ids, anchor: { ...anchor, insert } },
        "request-1",
        method,
      );
      expect(prepared.onWireVersion).toEqual(v13);
      expect(prepared.onWirePayload).toEqual({ ...baseRequest, anchor });
    },
  );

  it.each([
    {
      field: "ids.threadId",
      request: { ...baseRequest, ids: { ...ids, threadId: "thread-1" } },
      path: ["ids", "threadId"],
    },
    {
      field: "ids.commentId",
      request: { ...baseRequest, ids: { ...ids, commentId: "comment-1" } },
      path: ["ids", "commentId"],
    },
    {
      field: "the element id to insert on an element anchor",
      request: {
        ...baseRequest,
        anchor: { ...elementAnchor, elementId: "tid-1", insert },
      },
      path: ["anchor", "elementId"],
    },
    {
      field: "the element id to insert on a text anchor",
      request: {
        ...baseRequest,
        anchor: { ...textAnchor, elementId: "tid-1", insert },
      },
      path: ["anchor", "elementId"],
    },
  ])("refuses a non-UUID in $field", ({ request, path }) => {
    const parsed = epicCreateCommentThreadV14.requestSchema.safeParse(request);
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([path]);
  });

  it("accepts a non-UUID element id when there is nothing to insert", () => {
    const request = {
      ...baseRequest,
      anchor: { ...elementAnchor, elementId: "tid-1" },
    };
    expect(epicCreateCommentThreadV14.requestSchema.parse(request)).toEqual(
      request,
    );
  });
});

describe("epic.createCommentThread@1.4 response", () => {
  const response = {
    threadId: ids.threadId,
    commentId: ids.commentId,
    board: { sha256After: "a".repeat(64) },
  };

  it("reads a 1.3 host's answer with an empty comment id", () => {
    const decoded = decodeResponsePayload(
      registry,
      v14,
      v13,
      { threadId: ids.threadId },
      "request-1",
      method,
    );
    expect(decoded).toEqual({ threadId: ids.threadId, commentId: "" });
  });

  it("gives a 1.3 reader the thread id alone", () => {
    expect(epicCreateCommentThreadV13.responseSchema.parse(response)).toEqual({
      threadId: ids.threadId,
    });
  });

  it("refuses a 1.4 answer without the comment id", () => {
    const parsed = epicCreateCommentThreadV14.responseSchema.safeParse({
      threadId: response.threadId,
      board: response.board,
    });
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([
      ["commentId"],
    ]);
  });
});
