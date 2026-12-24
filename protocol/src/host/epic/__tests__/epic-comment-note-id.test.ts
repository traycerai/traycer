import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  epicCreateCommentThreadV13,
  epicCreateCommentThreadV14,
  epicCreateCommentThreadV15,
} from "@traycer/protocol/host/epic/contracts";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";

/**
 * A comment on an item drawn on a canvas carries the item's key, `noteId`, from
 * the minor each method added it in. A peer on an older one stores, or is
 * given, the spot alone.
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
    const response = {
      artifacts: [
        {
          artifactPath: "canvases/study",
          kind: "canvas",
          title: "Study",
          warning: null,
          threads: [
            {
              thread,
              anchorStatus: "present",
              anchorOrder: null,
              anchorWarning: null,
            },
          ],
        },
      ],
    };

    const { versions } = hostRpcRegistry["comments.listThreads"][1];
    const dataAt = (minor: 3 | 4) =>
      versions[minor].contract.responseSchema.parse(response).artifacts[0]
        ?.threads[0]?.thread.data;

    expect(dataAt(4)).toEqual(thread.data);
    expect(dataAt(3)).toEqual(storedSpot);
  });
});
