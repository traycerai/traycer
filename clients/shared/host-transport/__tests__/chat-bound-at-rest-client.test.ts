import { describe, expect, it } from "vitest";
import type {
  OpenViewConfirmation,
  OpenViewRequest,
} from "@traycer/protocol/host/open-view";
import { chatSubscribeV158 } from "@traycer/protocol/host/agent/gui/subscribe";
import { chatBoundAtRestV10 } from "@traycer/protocol/host/chat/bound-at-rest";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import {
  IDS,
  noopCallbacks,
  snapshotEnvelope,
} from "./chat-stream-client-test-support";
import { ChatBoundAtRestClient } from "../chat-bound-at-rest-client";
import { OpenViewClient, type OpenViewEvent } from "../open-view-client";

const OWNER = "owner-1";
const EPOCH = 7;

function openRequest(): OpenViewRequest {
  return {
    epicId: IDS.epicId,
    environmentId: null,
    hostId: null,
    home: { kind: "cloud" },
    windowId: "window-1",
    paneId: "pane-1",
    generation: 1,
    resource: {
      kind: "chat",
      chatId: IDS.chatId,
      ownerUserId: OWNER,
      publicId: null,
      target: { kind: "message", messageId: "jump-target" },
    },
    preview: null,
  };
}

function snapshotFrame(revision: string, rowCount: number) {
  const base = chatSubscribeV158.serverFrameSchema.parse(
    snapshotEnvelope([], []),
  );
  if (base.kind !== "snapshot") throw new Error("snapshot fixture is invalid");
  return {
    ...base,
    epicId: IDS.epicId,
    chatId: IDS.chatId,
    revision,
    snapshot: {
      ...base.snapshot,
      chat: { ...base.snapshot.chat, userId: OWNER },
      access: {
        role: "viewer" as const,
        ownerUserId: OWNER,
        canAct: false as const,
      },
      turnInProgress: false,
      transcriptEpoch: EPOCH,
      rowCount,
      indexRevision: null,
      tail: {
        ...base.snapshot.tail,
        fromOrdinal: 0,
        rowIds: Array.from(
          { length: rowCount },
          (_, ordinal) => `row-${ordinal}`,
        ),
        incompleteRowIds: [],
        messages: [],
        events: [],
      },
    },
  };
}

function skeletonFrame(rowCount: number) {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    ...IDS,
    chunk: {
      epoch: EPOCH,
      fromOrdinal: 0,
      entries: Array.from({ length: rowCount }, (_, ordinal) => ({
        rowId: `row-${ordinal}`,
        createdAt: ordinal + 1,
        role: "user" as const,
        byteLength: 4,
        bodyDigest: `digest-${ordinal}`,
        preview: `row ${ordinal}`,
      })),
      isFinal: true,
    },
  };
}

function accumulatedFrame(generation: number) {
  return {
    kind: "accumulatedChanges",
    hasBinaryPayload: false,
    ...IDS,
    chunk: {
      epoch: EPOCH,
      generation,
      fromIndex: 0,
      summaries: [],
      isFinal: true,
    },
  };
}

describe("ChatBoundAtRestClient locate refresh", () => {
  it("retries a painted jump once after a same-epoch revision and ignores the late response", async () => {
    const transport = new FakeStreamClient(true);
    const openingEvents: OpenViewEvent[] = [];
    const opening = new OpenViewClient({
      client: transport,
      request: openRequest(),
      onEvent: (event) => openingEvents.push(event),
      onClose: () => undefined,
    });
    const openingSession = transport.sessions[0];
    if (!openingSession) throw new Error("open view session did not open");
    openingSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const binding = { attemptId: "attempt-1", viewId: "view-1" };
    openingSession.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding,
        subscriberId: "subscriber-1",
        readId: null,
        preview: null,
      },
      null,
    );
    openingSession.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "cloud" },
        environmentId: null,
      },
      null,
    );

    const client = new ChatBoundAtRestClient({
      client: transport,
      opening,
      epicId: IDS.epicId,
      chatId: IDS.chatId,
      ownerUserId: OWNER,
      subscriberId: "subscriber-1",
      callbacks: noopCallbacks({}),
      isApplied: () => true,
    });
    const streamSession = transport.sessions[1];
    if (!streamSession) throw new Error("bound chat session did not open");
    streamSession.negotiatedSchemaVersion = { major: 1, minor: 0 };

    const initialSnapshot = snapshotFrame("revision-1", 1);
    const initialAccumulated = accumulatedFrame(1);
    const initialSkeleton = skeletonFrame(1);
    const parsedSnapshot =
      chatBoundAtRestV10.serverFrameSchema.safeParse(initialSnapshot);
    expect(
      parsedSnapshot.success,
      JSON.stringify(
        parsedSnapshot.success ? undefined : parsedSnapshot.error.issues,
      ),
    ).toBe(true);
    expect(
      chatBoundAtRestV10.serverFrameSchema.safeParse(initialAccumulated)
        .success,
    ).toBe(true);
    expect(
      chatBoundAtRestV10.serverFrameSchema.safeParse(initialSkeleton).success,
    ).toBe(true);
    streamSession.emit(initialSnapshot, null);
    streamSession.emit(initialAccumulated, null);
    streamSession.emit(initialSkeleton, null);
    client.requestTranscriptRange({
      requestId: "before-confirmation",
      epoch: EPOCH,
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 65536,
    });
    expect(streamSession.framesOfKind("loadRange")).toHaveLength(1);
    const cut = {
      revision: "revision-1",
      anchor: "row-0",
      window: 0,
      empty: false,
      anchorOrdinal: 0,
    };
    const confirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding,
      subscriberId: "subscriber-1",
      cut,
      confirmationId: "paint-1",
      readId: null,
    };
    streamSession.emit(confirmation, null);
    const accepted = openingEvents.find((event) => event.kind === "confirmed");
    if (!accepted || accepted.kind !== "confirmed")
      throw new Error("initial chat view was not confirmed");
    opening.painted(accepted.confirmation);
    expect(opening.hasPainted()).toBe(true);

    const jump = client.locate({ kind: "message", messageId: "jump-target" });
    expect(streamSession.framesOfKind("locate")).toHaveLength(1);
    const original = streamSession.framesOfKind("locate")[0];
    if (!original || original.kind !== "locate")
      throw new Error("initial locate request was not sent");

    streamSession.emit(snapshotFrame("revision-2", 2), null);
    streamSession.emit(accumulatedFrame(2), null);
    streamSession.emit(skeletonFrame(2), null);
    const afterFirstAdvance = streamSession.framesOfKind("locate");
    expect(afterFirstAdvance).toHaveLength(2);
    const retry = afterFirstAdvance[1];
    if (!retry || retry.kind !== "locate")
      throw new Error("refreshed locate request was not sent");
    expect(retry.requestId).not.toBe(original.requestId);

    streamSession.emit(
      {
        kind: "located",
        hasBinaryPayload: false,
        ...IDS,
        requestId: original.requestId,
        answer: { found: true, ordinal: 0, epoch: EPOCH },
      },
      null,
    );
    streamSession.emit(
      {
        kind: "located",
        hasBinaryPayload: false,
        ...IDS,
        requestId: retry.requestId,
        answer: { found: true, ordinal: 1, epoch: EPOCH },
      },
      null,
    );
    await expect(jump).resolves.toEqual({
      found: true,
      ordinal: 1,
      epoch: EPOCH,
    });

    const boundedJump = client.locate({
      kind: "message",
      messageId: "jump-target",
    });
    expect(streamSession.framesOfKind("locate")).toHaveLength(3);
    streamSession.emit(snapshotFrame("revision-3", 3), null);
    streamSession.emit(accumulatedFrame(3), null);
    streamSession.emit(skeletonFrame(3), null);
    expect(streamSession.framesOfKind("locate")).toHaveLength(4);
    streamSession.emit(snapshotFrame("revision-4", 4), null);
    streamSession.emit(accumulatedFrame(4), null);
    streamSession.emit(skeletonFrame(4), null);
    expect(streamSession.framesOfKind("locate")).toHaveLength(4);
    await expect(boundedJump).resolves.toEqual({ found: false });
    client.close();
  });
});
