import { describe, expect, it, vi } from "vitest";
import {
  chatLoadRangeRequestSchema,
  type ChatLoadRangeRequest,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { projectChatServerFrameForVersion } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  HELD_LINE,
  OLD_TURN_ROWS,
  OVER_ONE_FRAME,
  SAVED_ROW,
  answerOldTurnAsks,
  deliverHeld,
  hostHeldAnswer,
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
 * registry's production factory wraps it. Only a deliberately broken host
 * bypasses projection for the negotiated line.
 */
function createStreamHarness(minor: number): HeldRecordsPort & {
  readonly deliverBrokenRange: HeldRecordsPort["deliverRange"];
} {
  const fake = new FakeStreamClient(false);
  let parsedOmissionFor: string | undefined;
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
        callbacks: {
          ...callbacks,
          onRange: (frame) => {
            if (frame.range.omitted?.length)
              parsedOmissionFor = frame.range.requestId;
            callbacks.onRange(frame);
          },
        },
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
    deliverBrokenRange: (frame) => {
      const { recordTags, ...range } = frame.range;
      // Leave the turn whole so accepting this answer would seat it.
      // Projection below 1.59 would strip the undeclared omission.
      session.emit(
        {
          ...frame,
          range: {
            ...range,
            ...(minor === HELD_LINE ? { recordTags } : {}),
            omitted: [
              { kind: "event", id: "missing", tag: "unknown", index: 0 },
            ],
          },
        },
        null,
      );
      expect(parsedOmissionFor).toBe(range.requestId);
    },
  };
}

interface Sequence {
  readonly name: string;
  readonly singleDownload: boolean;
  /** Runs the sequence, answers what it asks, and returns the host's final copy. */
  readonly run: (
    harness: HeldRecordsPort,
    deliveries: OldTurnDelivery[],
  ) => HostTranscript;
}

const SEQUENCES: readonly Sequence[] = [
  {
    name: "three reindexes and rebuilds before the first answer lands",
    singleDownload: false,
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
    singleDownload: false,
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
    singleDownload: true,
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
    singleDownload: true,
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
    singleDownload: false,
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

function wholeDownloads(minor: number, run: Sequence["run"]): number {
  const harness = createStreamHarness(minor);
  try {
    const deliveries: OldTurnDelivery[] = [];
    const host = run(harness, deliveries);
    expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    return deliveries.filter(({ carried }) => carried).length;
  } finally {
    harness.handle.dispose();
  }
}

const BELOW_HELD_LINE = HELD_LINE - 1;

describe("chat session store over a real chat stream", () => {
  it.each(SEQUENCES)("$name", ({ run, singleDownload }) => {
    const below = wholeDownloads(BELOW_HELD_LINE, run);
    const on = wholeDownloads(HELD_LINE, run);
    if (singleDownload) expect(on).toBe(1);
    else expect(on).toBeLessThanOrEqual(below);
  });

  it.each([BELOW_HELD_LINE, HELD_LINE])(
    "bounds retries and never seats a broken host's answers on 1.%i",
    (minor) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createStreamHarness(minor);
      try {
        const host = hostTranscript("none", OVER_ONE_FRAME);
        openAtSavedRow(harness, host);
        let answered = 0;
        for (let period = 0; period <= 5; period += 1) {
          if (period > 0) vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
          for (const request of harness.requests().slice(answered)) {
            harness.deliverBrokenRange(hostHeldAnswer(host, request));
            answered += 1;
            expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
            expect(harness.requests().length).toBeLessThanOrEqual(period + 1);
          }
        }
        expect(answered).toBeGreaterThan(1);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );
});
