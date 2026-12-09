import { describe, expect, it } from "vitest";
import type {
  ImageResolutionEntry,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  createImageWitnessStore,
  type ImageWitnessStore,
} from "@/stores/chats/image-witness-store";
import {
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * A snapshot or range that re-serves a record equal to the held one keeps the
 * held object, so identity-keyed render caches survive a re-serve.
 */

const EPOCH = 3;

function userMessage(messageId: string, text: string): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

const IMAGE_ENTRY: ImageResolutionEntry = {
  source: "img-1",
  canonicalSource: "img-1",
  width: 10,
  height: 10,
  state: "resolved",
  attachmentHash: "a".repeat(64),
  mediaType: "image/png",
};

function assistantMessage(messageId: string): Message {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: `${messageId}-text`,
        status: "completed",
        timestamp: 1,
        text: "answer",
        providerNotice: null,
      },
    ],
    startedAt: 1,
    timestamp: 2,
    turnId: `turn-${messageId}`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [IMAGE_ENTRY],
  };
}

function snapshot(
  window: TranscriptWindow,
  messages: readonly Message[],
  witnesses: ImageWitnessStore | null,
): TranscriptWindow {
  return applyWindowedSnapshot(
    window,
    {
      epoch: EPOCH,
      rowCount: messages.length,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [...messages], events: [] },
    },
    null,
    witnesses,
  );
}

function messagesOf(window: TranscriptWindow): readonly OpenMessage[] {
  return hydratedRecords(window).messages;
}

function byId(window: TranscriptWindow, messageId: string): OpenMessage {
  const found = messagesOf(window).find((m) => m.messageId === messageId);
  if (found === undefined) throw new Error(`no record ${messageId}`);
  return found;
}

describe("a re-served transcript record keeps the held object", () => {
  it("keeps the held object for each content-equal record in a same-epoch snapshot", () => {
    const first = [
      userMessage("u-1", "one"),
      assistantMessage("a-1"),
      userMessage("u-2", "two"),
    ];
    const seated = snapshot(emptyTranscriptWindow(), first, null);
    const heldUser = byId(seated, "u-1");
    const heldAssistant = byId(seated, "a-1");

    const changed = userMessage("u-2", "two, edited");
    const reserved = snapshot(
      seated,
      [structuredClone(first[0]), structuredClone(first[1]), changed],
      null,
    );

    expect(byId(reserved, "u-1")).toBe(heldUser);
    expect(byId(reserved, "a-1")).toBe(heldAssistant);
    expect(byId(reserved, "u-2")).toBe(changed);
  });

  it("keeps the held object for each content-equal record in a range response", () => {
    const rows = [userMessage("u-1", "one"), userMessage("u-2", "two")];
    const skeleton: RowSkeletonEntry[] = rows.map((row, index) => ({
      rowId: row.messageId,
      createdAt: 1000 + index,
      role: "user",
      byteLength: 128,
      bodyDigest: `d-${row.messageId}`,
    }));
    const unhydrated = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        epoch: EPOCH,
        rowCount: rows.length,
        indexRevision: null,
        tail: { fromOrdinal: rows.length, messages: [], events: [] },
      },
      null,
      null,
    );
    const base = applySkeletonChunk(unhydrated, {
      epoch: EPOCH,
      fromOrdinal: 0,
      entries: skeleton,
      isFinal: true,
    });
    expect({ rowCount: base.rowCount, invalidated: base.invalidated }).toEqual({
      rowCount: rows.length,
      invalidated: false,
    });
    const range = (messages: readonly Message[]): ChatRangeResponse => ({
      requestId: "req-0",
      epoch: EPOCH,
      fromOrdinal: 0,
      rowIds: rows.map((row) => row.messageId),
      incompleteRowIds: [],
      messages: [...messages],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: false,
    });
    const hydrated = applyRangeResponse(base, range(rows), null, null);
    const heldFirst = byId(hydrated, "u-1");

    const changed = userMessage("u-2", "two, edited");
    const reserved = applyRangeResponse(
      hydrated,
      range([structuredClone(rows[0]), changed]),
      null,
      null,
    );

    expect(byId(reserved, "u-1")).toBe(heldFirst);
    expect(byId(reserved, "u-2")).toBe(changed);
  });

  it("gives a kept copy the image evidence a fresh serve of it would have", () => {
    const assistant = assistantMessage("a-1");

    const keptWitnesses = createImageWitnessStore();
    const seated = snapshot(
      emptyTranscriptWindow(),
      [assistant],
      keptWitnesses,
    );
    const heldCopy = byId(seated, "a-1");
    keptWitnesses.stampRewrittenCopies(
      seated,
      "a-1",
      "img-1",
      keptWitnesses.record("a-1", IMAGE_ENTRY),
    );
    const reserved = snapshot(
      seated,
      [structuredClone(assistant)],
      keptWitnesses,
    );
    const keptCopy = byId(reserved, "a-1");
    expect(keptCopy).toBe(heldCopy);

    // The control seats a fresh object after the same witnessed write; the snapshot's
    // reset leaves it no stamp.
    const controlWitnesses = createImageWitnessStore();
    controlWitnesses.record("a-1", IMAGE_ENTRY);
    const controlCopy = byId(
      snapshot(emptyTranscriptWindow(), [assistant], controlWitnesses),
      "a-1",
    );

    expect(keptWitnesses.capturedAt(keptCopy)).toBeGreaterThan(
      keptWitnesses.lineageFloor("a-1"),
    );
    expect(keptWitnesses.heldStamp(keptCopy, "img-1")).toBe(
      controlWitnesses.heldStamp(controlCopy, "img-1"),
    );
  });
});
