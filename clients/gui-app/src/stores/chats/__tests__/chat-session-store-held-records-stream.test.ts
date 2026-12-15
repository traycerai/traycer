import { describe, expect, it } from "vitest";
import {
  chatLoadRangeRequestSchema,
  type ChatLoadRangeRequest,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { projectChatServerFrameForVersion } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  OLD_TURN_ROWS,
  OVER_ONE_FRAME,
  SAVED_ROW,
  answerOldTurnAsks,
  deliverHeld,
  hostSkeleton,
  hostSnapshot,
  hostTranscript,
  oldTurnOf,
  oldTurnRequests,
  openAtSavedRow,
  rebuildAt,
  reindexTo,
  seatedOldTurn,
  type HeldRecordsPort,
  type HostTranscript,
  type OldTurnDelivery,
} from "./held-records-host-fixture";

/**
 * The store over a real `ChatStreamClient` on a fake session, wrapped as the
 * registry's production factory wraps it. A frame the fake host sends is
 * projected for the negotiated line first, as the host does.
 */
function createStreamHarness(minor: number): HeldRecordsPort {
  const fake = new FakeStreamClient(false);
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-viewport",
    epicId: "epic-viewport",
    chatId: "chat-viewport",
    userId: "owner-viewport",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (epicId, chatId, callbacks) => {
      const client = new ChatStreamClient({
        wsStreamClient: fake,
        epicId,
        chatId,
        expected: null,
        expectationChecked: true,
        onExpectationChecked: () => undefined,
        callbacks,
      });
      return {
        sendAction: (frame) => client.sendAction(frame),
        close: () => client.close(),
        sameTurnSteeringProtocolSupported: () =>
          client.sameTurnSteeringProtocolSupported(),
        draftBlobBridgeSupported: () => client.draftBlobBridgeSupported(),
        heldRecordsLine: () => client.heldRecordsLine(),
        requestTranscriptRange: (request) =>
          client.requestTranscriptRange(request),
        requestResnapshot: () => client.requestResnapshot(),
      };
    },
  });
  const session = fake.sessions[0];
  session.negotiatedSchemaVersion = { major: 1, minor };
  session.emitStatus("open");
  const negotiated = { major: 1, minor };
  const emit = (
    frame: Parameters<typeof projectChatServerFrameForVersion>[0],
  ) => session.emit(projectChatServerFrameForVersion(frame, negotiated), null);
  return {
    handle,
    requests: (): readonly ChatLoadRangeRequest[] =>
      session
        .framesOfKind("loadRange")
        .map((frame) => chatLoadRangeRequestSchema.parse(frame.request)),
    deliverSnapshot: emit,
    deliverSkeleton: emit,
    deliverIndexChanged: emit,
    deliverRange: emit,
  };
}

interface Sequence {
  readonly name: string;
  readonly counts: { readonly below: number; readonly on: number };
  /** Runs the sequence, answers what it asks, and returns the host's final copy. */
  readonly run: (
    harness: HeldRecordsPort,
    deliveries: OldTurnDelivery[],
  ) => HostTranscript;
}

const SEQUENCES: readonly Sequence[] = [
  {
    name: "three reindexes and rebuilds before the first answer lands",
    counts: { below: 8, on: 7 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const first = openAtSavedRow(harness, host);
      for (const epoch of [2, 3, 4]) {
        reindexTo(harness, host, epoch);
        rebuildAt(harness, host, epoch, SAVED_ROW + 1);
      }
      deliveries.push(deliverHeld(harness, host, first));
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "a cold open whose index lands before the saved row's answer",
    counts: { below: 2, on: 2 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      harness.deliverSnapshot(hostSnapshot(host, 1));
      harness.handle.store.getState().holdTranscriptOrdinal(SAVED_ROW);
      const [first] = oldTurnRequests(harness);
      harness.deliverSkeleton(
        hostSkeleton(host, 1, {
          fromOrdinal: 0,
          toOrdinal: host.rows.length,
        }),
      );
      deliveries.push(deliverHeld(harness, host, first));
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "an answer a reindex discards, then a rebuild at the turn's edge",
    counts: { below: 3, on: 1 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const first = openAtSavedRow(harness, host);
      reindexTo(harness, host, 2);
      deliveries.push(deliverHeld(harness, host, first));
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "a seated answer, then a reindex and a rebuild at the turn's edge",
    counts: { below: 5, on: 1 },
    run: (harness, deliveries) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      deliveries.push(
        deliverHeld(harness, host, openAtSavedRow(harness, host)),
      );
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, host, deliveries);
      return host;
    },
  },
  {
    name: "a seated answer, then a reindex and a rebuild after the host changed a slice",
    counts: { below: 5, on: 3 },
    run: (harness, deliveries) => {
      const before = hostTranscript("none", OVER_ONE_FRAME);
      deliveries.push(
        deliverHeld(harness, before, openAtSavedRow(harness, before)),
      );
      const after = hostTranscript("slice", OVER_ONE_FRAME);
      reindexTo(harness, after, 2);
      rebuildAt(harness, after, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, after, deliveries);
      return after;
    },
  },
];

describe("chat session store over a real chat stream: whole downloads of a held turn", () => {
  describe.each([
    {
      line: "below 1.59",
      minor: CHAT_SUBSCRIBE_HELD_RECORDS_MINOR - 1,
      line59: false,
    },
    { line: "on 1.59", minor: CHAT_SUBSCRIBE_HELD_RECORDS_MINOR, line59: true },
  ])("$line", ({ minor, line59 }) => {
    it.each(
      SEQUENCES.map(({ name, counts, run }) => ({
        name,
        run,
        whole: line59 ? counts.on : counts.below,
      })),
    )("downloads the turn whole $whole times after $name", ({ run, whole }) => {
      const harness = createStreamHarness(minor);
      try {
        const deliveries: OldTurnDelivery[] = [];
        const host = run(harness, deliveries);

        expect(deliveries.filter(({ carried }) => carried)).toHaveLength(whole);
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      } finally {
        harness.handle.dispose();
      }
    });
  });
});
