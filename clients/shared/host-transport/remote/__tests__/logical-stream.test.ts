import { describe, expect, it } from "vitest";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamDialCapture,
  StreamFrameEnvelope,
} from "../../i-stream-session";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import { LogicalStream, type LogicalStreamPort } from "../logical-stream";

interface SentFrame {
  readonly streamId: number;
  readonly envelope: StreamFrameEnvelope;
  readonly binaryPayload: Uint8Array | null;
}

function createStream(
  sent: SentFrame[],
  reconnectReasons: string[],
): LogicalStream {
  const port: LogicalStreamPort = {
    sendStreamFrame(
      streamId: number,
      envelope: StreamFrameEnvelope,
      binaryPayload: Uint8Array | null,
    ): void {
      sent.push({ streamId, envelope, binaryPayload });
    },
    closeStream(): void {
      return;
    },
    requestSessionReconnect(reason: string): void {
      reconnectReasons.push(reason);
    },
    streamOutboundDebtBytes(): number {
      return 0;
    },
  };
  return new LogicalStream({
    streamId: 17,
    method: "terminal.subscribe",
    paramsProvider: () => ({}),
    schemaVersion: { major: 1, minor: 0 },
    requiredSchemaVersion: null,
    qos: QosClass.INTERACTIVE,
    port,
  });
}

describe("LogicalStream", () => {
  // On this computer's host the question leaves inside the call that asks it,
  // so whoever wants to know its connection comes after it.
  it("tells which connection its question first left on, asked before or after it left", () => {
    const stream = createStream([], []);
    const first = { enqueuedAt: 1, grantedAt: 1, openedAt: 2 };
    const later = { enqueuedAt: 5, grantedAt: 5, openedAt: 6 };
    const before: StreamDialCapture = { dial: undefined };
    const after: StreamDialCapture = { dial: undefined };

    stream.captureFirstSubscribeDial(before);
    stream.noteOpenRequestSent({ dialTiming: first });
    stream.noteOpenRequestSent({ dialTiming: later });
    stream.captureFirstSubscribeDial(after);

    expect(before.dial).toBe(first);
    expect(after.dial).toBe(first);
  });

  // This transport has no subscribe ack, so the first inbound frame is what
  // opens the stream. The ORDER is the contract the local session already
  // keeps: `open` is reported before the frame is handed on. A consumer that
  // starts a cycle on `open` (the epic control replica clears its
  // fresh-snapshot latch there) would otherwise wipe what that same frame had
  // just established, and nothing re-sends it.
  it("opens on the first inbound frame, before handing it to the consumer", () => {
    const sent: SentFrame[] = [];
    const events: string[] = [];
    const stream = createStream(sent, []);
    const clientFrame = { kind: "input", hasBinaryPayload: false };
    const serverFrame = { kind: "snapshot", hasBinaryPayload: false };

    stream.onServerFrame((envelope) => {
      events.push(`frame:${envelope.kind}`);
    });
    stream.onStatusChange(
      (status: StreamConnectionStatus, _reason: StreamCloseReason | null) => {
        events.push(`status:${status}`);
      },
    );

    stream.sendClientFrame(clientFrame, null);
    expect(sent).toEqual([]);

    expect(stream.deliverServerFrame(serverFrame, null)).toBe(true);
    expect(events).toEqual(["status:open", "frame:snapshot"]);

    stream.sendClientFrame(clientFrame, null);
    expect(sent).toEqual([
      { streamId: 17, envelope: clientFrame, binaryPayload: null },
    ]);

    // Every connection cycle, not only the first: a resume re-opens the same
    // way, and its first frame is the one a consumer re-seeds from.
    stream.notifyStatus("reconnecting", null, null);
    expect(stream.deliverServerFrame(serverFrame, null)).toBe(true);
    expect(events).toEqual([
      "status:open",
      "frame:snapshot",
      "status:reconnecting",
      "status:open",
      "frame:snapshot",
    ]);
  });

  // The stream drops client frames until it is open, so a consumer answering
  // its first frame inline needs the stream open by then.
  it("sends a client frame written from inside the first frame's handler", () => {
    const sent: SentFrame[] = [];
    const stream = createStream(sent, []);
    const reply = { kind: "ack", hasBinaryPayload: false };

    stream.onServerFrame(() => {
      stream.sendClientFrame(reply, null);
    });

    expect(
      stream.deliverServerFrame(
        { kind: "snapshot", hasBinaryPayload: false },
        null,
      ),
    ).toBe(true);
    expect(sent).toEqual([
      { streamId: 17, envelope: reply, binaryPayload: null },
    ]);
  });

  it("drops the frame when the open handler closes the stream", () => {
    const events: string[] = [];
    const stream = createStream([], []);

    stream.onServerFrame((envelope) => {
      events.push(`frame:${envelope.kind}`);
    });
    stream.onStatusChange((status: StreamConnectionStatus) => {
      events.push(`status:${status}`);
      if (status === "open") {
        stream.close();
      }
    });

    expect(
      stream.deliverServerFrame(
        { kind: "snapshot", hasBinaryPayload: false },
        null,
      ),
    ).toBe(false);
    expect(events).toEqual(["status:open", "status:closed"]);
  });

  // A logical stream owns no socket - `requestReconnect` (the post-sleep/wake
  // liveness nudge on `IStreamSession`) is only meaningful if it reaches the
  // shared session that DOES own one. A silent no-op here would leave a woken
  // remote host wedged with no reconnect ever scheduled.
  it("forwards requestReconnect to the shared session, and stops once closed", () => {
    const reconnectReasons: string[] = [];
    const stream = createStream([], reconnectReasons);

    stream.requestReconnect();
    expect(reconnectReasons).toHaveLength(1);

    stream.close();
    stream.requestReconnect();
    expect(reconnectReasons).toHaveLength(1);
  });
  it("replays a terminal failure to a handler installed after subscription setup", () => {
    const stream = createStream([], []);
    const details: FatalErrorDetails = {
      code: "INCOMPATIBLE_METHOD",
      reason: "host does not advertise the method",
      incompatibleMethods: null,
      upgradeGuidance: null,
    };
    stream.goFatal(details);

    const statuses: Array<{
      readonly status: StreamConnectionStatus;
      readonly reason: StreamCloseReason | null;
    }> = [];
    stream.onStatusChange((status, reason) => {
      statuses.push({ status, reason });
    });

    expect(statuses).toEqual([
      {
        status: "closed",
        reason: { kind: "fatalError", signInVerdict: null, details },
      },
    ]);
  });

  // The constructor is seeded with a PROVISIONAL client-canonical version
  // (`RemoteSession.subscribe` opens the stream before the host manifest can be
  // consulted). Reporting that as negotiated would tell consumers the host
  // agreed to a version it has never seen - and they parse frames against it.
  it("reports no negotiated version until the session has opened it", () => {
    const stream = createStream([], []);
    expect(stream.getNegotiatedSchemaVersion()).toBeNull();
    // ...even though a provisional version is already in hand.
    expect(stream.currentSchemaVersion()).toEqual({ major: 1, minor: 0 });

    stream.updateSchemaVersion({ major: 1, minor: 4 });
    expect(stream.getNegotiatedSchemaVersion()).toEqual({
      major: 1,
      minor: 4,
    });
  });

  // A negotiated version belongs to the connection that negotiated it. Holding
  // it across a drop would let a consumer parse the first post-resume frame at
  // the OLD host incarnation's minor, before the resume has re-established one.
  it("drops the negotiated version when the connection goes away", () => {
    const stream = createStream([], []);
    stream.updateSchemaVersion({ major: 1, minor: 4 });
    stream.recordHostInstanceId("initial");
    expect(stream.getHostInstanceId()).toBe("initial");

    stream.notifyStatus("reconnecting", null, null);
    expect(stream.getHostInstanceId()).toBeNull();
    expect(stream.getNegotiatedSchemaVersion()).toBeNull();

    // The resume re-establishes it; nothing else does.
    stream.updateSchemaVersion({ major: 1, minor: 2 });
    expect(stream.getHostInstanceId()).toBeNull();
    stream.recordHostInstanceId("restarted");
    expect(stream.getHostInstanceId()).toBe("restarted");
    expect(stream.getNegotiatedSchemaVersion()).toEqual({
      major: 1,
      minor: 2,
    });
  });
});
