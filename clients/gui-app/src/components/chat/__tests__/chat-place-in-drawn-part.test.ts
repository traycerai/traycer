import { describe, expect, it } from "vitest";
import { placeInDrawnPart } from "@/components/chat/chat-reader-anchor";
import { courierDocumentChange } from "@/components/courier/__tests__/courier-document-test-support";
import { markCourierDocuments } from "@/components/courier/courier-documents";
import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { makeMessage } from "./chat-message-fixtures";

/** Which part of its turn a view opens at, for a place saved in that turn. */

const OWNER = "message-3";

function text(id: string): MessageSegment {
  return { id, kind: "text", markdown: id, isStreaming: false };
}

function turn(id: string, segments: readonly MessageSegment[]): ChatMessage {
  return { ...makeMessage(3, "assistant"), id, segments: [...segments] };
}

/** The line of a changed document, which starts no part of its own. */
const DOCUMENT_LINE: MessageSegment = markCourierDocuments(
  {
    id: "artifact",
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: "ticket-1",
    title: "Release notes",
    change: null,
    changedAt: 1,
  },
  {
    documents: [
      courierDocumentChange({
        artifactId: "ticket-1",
        artifactKind: "ticket",
        title: "Release notes",
        change: "edited",
        changes: 1,
        changedAt: 1,
        diff: null,
      }),
    ],
  },
);

function savedAt(row: string, block: string): SavedChatTabScrollState {
  const key = `${row}#${block}`;
  return {
    mode: "free-scrolling",
    anchorMessageId: key,
    anchorRowKey: row,
    anchorIndex: 0,
    offset: -24,
    readerAnchorReading: {
      key,
      blockId: block,
      tagName: "P",
      headFingerprint: "fingerprint",
      occurrence: 0,
      offsetInRow: 40,
      rowWidth: 640,
    },
  };
}

const handedOver = (row: string, block: string): SavedChatTabScrollState => ({
  ...savedAt(row, block),
  standIns: [],
});

describe("a place at the part of its turn that draws its block", () => {
  it("moves to the first part when a line that came to lead the turn took the cut", () => {
    const saved = savedAt(OWNER, "send-long");

    expect(
      placeInDrawnPart(saved, [
        turn(OWNER, [DOCUMENT_LINE, text("send-long")]),
      ]),
    ).toEqual({
      ...saved,
      anchorMessageId: OWNER,
      readerAnchorReading: { ...saved.readerAnchorReading, key: OWNER },
    });
  });

  it("is the place itself where the part is unchanged", () => {
    const saved = savedAt(OWNER, "second");

    expect(
      placeInDrawnPart(saved, [turn(OWNER, [text("first"), text("second")])]),
    ).toBe(saved);
  });

  it.each([
    {
      what: "a block the turn no longer has",
      saved: savedAt(OWNER, "missing"),
    },
    {
      what: "a row this view does not have",
      saved: savedAt("message-2", "second"),
    },
    {
      what: "an anchor that names no block",
      saved: { ...savedAt(OWNER, "second"), anchorMessageId: OWNER },
    },
  ])("finds no part for $what", ({ saved }) => {
    const drawn = [turn(OWNER, [text("first"), text("second")])];

    expect(placeInDrawnPart(saved, drawn)).toBeNull();
    expect(placeInDrawnPart({ ...saved, standIns: [] }, drawn)).toBeNull();
  });

  it("finds a handed-over place in the piece of a turn that was split since", () => {
    const pieces = [
      turn("assistant:t-1:part:0", [text("first"), text("second")]),
      turn("assistant:t-1:part:1", [text("third"), text("fourth")]),
    ];

    expect(
      placeInDrawnPart(handedOver("assistant:t-1", "fourth"), pieces),
    ).toMatchObject({
      anchorMessageId: "assistant:t-1:part:1#fourth",
      anchorRowKey: "assistant:t-1:part:1",
      readerAnchorReading: { key: "assistant:t-1:part:1#fourth" },
    });
    expect(
      placeInDrawnPart(handedOver("assistant:t-1:part:0", "third"), pieces),
    ).toMatchObject({ anchorMessageId: "assistant:t-1:part:1" });
  });

  it("leaves a place the view saved itself to the pieces' own rule", () => {
    expect(
      placeInDrawnPart(savedAt("assistant:t-1:part:0", "third"), [
        turn("assistant:t-1:part:0", [text("first"), text("second")]),
        turn("assistant:t-1:part:1", [text("third"), text("fourth")]),
      ]),
    ).toBeNull();
  });
});
