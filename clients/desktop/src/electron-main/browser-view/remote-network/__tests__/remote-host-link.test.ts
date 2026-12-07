// @vitest-environment node
import {
  EGRESS_HOST_MAX_CHARS,
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
} from "@traycer/protocol/host/loopback-tunnel";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REMOTE_CONNECT_TIMEOUT_MS,
  RemoteHostLink,
  type RemoteTunnelFailure,
  type RemoteTunnelHandlers,
} from "../remote-host-link";
import { FakeTunnelSessionPort } from "./tunnel-test-helpers";

interface RecordedEvents {
  opened: number;
  readonly data: string[];
  ended: number;
  finished: number;
  readonly failed: RemoteTunnelFailure[];
}

function makeHandlers(): {
  readonly events: RecordedEvents;
  readonly handlers: RemoteTunnelHandlers;
} {
  const events: RecordedEvents = {
    opened: 0,
    data: [],
    ended: 0,
    finished: 0,
    failed: [],
  };
  return {
    events,
    handlers: {
      onOpen: () => {
        events.opened += 1;
      },
      onData: (bytes) => {
        events.data.push(Buffer.from(bytes).toString("utf8"));
      },
      onEnd: () => {
        events.ended += 1;
      },
      onDrain: () => undefined,
      onFinished: () => {
        events.finished += 1;
      },
      onFailed: (failure) => {
        events.failed.push(failure);
      },
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("RemoteHostLink", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens streams only on main's current session and destroys sockets of a replaced session", async () => {
    const session1 = new FakeTunnelSessionPort(true, "supported", "supported");
    const session2 = new FakeTunnelSessionPort(true, "supported", "supported");
    const sessions = [session1, session2];
    let index = 0;
    const onEndedForGood = vi.fn();

    const link = new RemoteHostLink({
      openSession: () => {
        const next = sessions[index] ?? null;
        index += 1;
        return next;
      },
      onEndedForGood,
      onSupportChange: vi.fn(),
    });

    const first = makeHandlers();
    link.connect({ address: "localhost", port: 5173 }, first.handlers);
    expect(session1.openedStreams).toHaveLength(1);
    expect(session2.openedStreams).toHaveLength(0);

    const stream1 = session1.openedStreams[0];
    if (stream1 === undefined) throw new Error("expected stream1");
    stream1.emitAccept();
    await flushMicrotasks();
    expect(first.events.opened).toBe(1);

    link.replaceSession();
    expect(first.events.failed).toEqual(["reset"]);
    expect(stream1.closed).toBe(true);
    expect(session1.closeCalls).toBe(1);
    expect(onEndedForGood).not.toHaveBeenCalled();

    const second = makeHandlers();
    link.connect({ address: "::1", port: 5174 }, second.handlers);
    expect(session1.openedStreams).toHaveLength(1);
    expect(session2.openedStreams).toHaveLength(1);
    session2.openedStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(second.events.opened).toBe(1);
  });

  it("holds connections when the session is down or reconnecting without retrying openSession in a loop, and releases when ready", async () => {
    const session = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const openSession = vi.fn(() => session);
    const link = new RemoteHostLink({
      openSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect({ address: "127.0.0.1", port: 3000 }, handlers);

    await flushMicrotasks();
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(session.openedStreams).toHaveLength(0);
    expect(events.opened).toBe(0);
    expect(events.failed).toHaveLength(0);

    session.setReady(true, "supported", "supported");
    expect(session.openedStreams).toHaveLength(1);
    session.openedStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(events.opened).toBe(1);
    expect(openSession).toHaveBeenCalledTimes(1);
  });

  it("replaces a held connection's session and opens on the replacement when ready", async () => {
    const session1 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const session2 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const openSession = vi
      .fn<() => FakeTunnelSessionPort>()
      .mockReturnValueOnce(session1)
      .mockReturnValueOnce(session2);
    const link = new RemoteHostLink({
      openSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect({ address: "localhost", port: 4000 }, handlers);
    expect(session1.openedStreams).toHaveLength(0);

    link.replaceSession();
    expect(session1.closeCalls).toBe(1);
    expect(openSession).toHaveBeenCalledTimes(2);
    expect(events.failed).toHaveLength(0);

    session2.setReady(true, "supported", "supported");
    expect(session2.openedStreams).toHaveLength(1);
    session2.openedStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(events.opened).toBe(1);
  });

  it("fails held connections at once when the session ends for good, and fails after 30 s fake timeout while still redialling", async () => {
    vi.useFakeTimers();

    const sessionA = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const onEndedForGood = vi.fn();
    const linkA = new RemoteHostLink({
      openSession: () => sessionA,
      onEndedForGood,
      onSupportChange: vi.fn(),
    });
    const heldA = makeHandlers();
    linkA.connect({ address: "localhost", port: 5173 }, heldA.handlers);
    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS - 1);
    expect(heldA.events.failed).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(heldA.events.failed).toEqual(["timeout"]);
    expect(onEndedForGood).not.toHaveBeenCalled();

    const sessionB = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const endedCallback = vi.fn();
    const linkB = new RemoteHostLink({
      openSession: () => sessionB,
      onEndedForGood: endedCallback,
      onSupportChange: vi.fn(),
    });
    const heldB = makeHandlers();
    linkB.connect({ address: "localhost", port: 5173 }, heldB.handlers);
    sessionB.emitClosed(true);
    expect(heldB.events.failed).toEqual(["ended"]);
    expect(endedCallback).toHaveBeenCalledTimes(1);
  });

  it("fails held and new connections immediately without retry when openSession returns null", async () => {
    const openSession = vi.fn(() => null);
    const link = new RemoteHostLink({
      openSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect({ address: "localhost", port: 5173 }, handlers);
    await flushMicrotasks();

    expect(events.failed).toEqual(["ended"]);
    expect(openSession).toHaveBeenCalledTimes(1);
  });

  it("handles LOOPBACK_TARGET_REFUSED on one stream without disturbing sibling streams, and handles LOOPBACK_NOT_ADMITTED without retrying", async () => {
    const session = new FakeTunnelSessionPort(true, "supported", "supported");
    const openSession = vi.fn(() => session);
    const onEndedForGood = vi.fn();
    const link = new RemoteHostLink({
      openSession,
      onEndedForGood,
      onSupportChange: vi.fn(),
    });

    const refusedConn = makeHandlers();
    const siblingConn = makeHandlers();
    link.connect({ address: "localhost", port: 9999 }, refusedConn.handlers);
    link.connect({ address: "localhost", port: 5173 }, siblingConn.handlers);

    const refusedStream = session.openedStreams[0];
    const siblingStream = session.openedStreams[1];
    if (refusedStream === undefined || siblingStream === undefined) {
      throw new Error("expected two streams");
    }
    siblingStream.emitAccept();
    await flushMicrotasks();
    expect(siblingConn.events.opened).toBe(1);

    refusedStream.emitFatal(LOOPBACK_TARGET_REFUSED_CODE, "target refused");
    expect(refusedConn.events.failed).toEqual(["refused"]);
    expect(onEndedForGood).not.toHaveBeenCalled();

    siblingStream.emitData(Buffer.from("still-alive", "utf8"));
    await flushMicrotasks();
    expect(siblingConn.events.data).toEqual(["still-alive"]);
    expect(siblingConn.events.failed).toHaveLength(0);

    const notAdmittedConn = makeHandlers();
    link.connect(
      { address: "localhost", port: 5174 },
      notAdmittedConn.handlers,
    );
    const thirdStream = session.openedStreams[2];
    if (thirdStream === undefined) throw new Error("expected third stream");
    thirdStream.emitFatal(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");

    expect(notAdmittedConn.events.failed).toEqual(["refused"]);
    expect(onEndedForGood).toHaveBeenCalledTimes(1);
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(session.openedStreams).toHaveLength(3);
  });

  it("fails immediately with 'unsupported' without waiting 30 s when the session is ready without tunnel support", async () => {
    vi.useFakeTimers();
    const session = new FakeTunnelSessionPort(
      true,
      "unsupported",
      "unsupported",
    );
    const link = new RemoteHostLink({
      openSession: () => session,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect({ address: "localhost", port: 5173 }, handlers);
    await flushMicrotasks();

    expect(events.failed).toEqual(["unsupported"]);
    expect(session.openedStreams).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
    expect(events.failed).toEqual(["unsupported"]);
  });

  it("opens egress streams with raw hostnames via connectEgress and relays bidirectional bytes without touching loopback streams", async () => {
    const session = new FakeTunnelSessionPort(true, "supported", "supported");
    const link = new RemoteHostLink({
      openSession: () => session,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    const tunnel = link.connectEgress(
      { host: "example.internal", port: 443 },
      handlers,
    );

    expect(session.openedStreams).toHaveLength(0);
    expect(session.openedEgressStreams).toHaveLength(1);
    const stream = session.openedEgressStreams[0];
    if (stream === undefined) throw new Error("expected egress stream");
    expect(stream.target).toEqual({ host: "example.internal", port: 443 });

    stream.emitAccept();
    await flushMicrotasks();
    expect(events.opened).toBe(1);

    expect(tunnel.write(Buffer.from("HELLO", "utf8"))).toBe(true);
    tunnel.end();
    expect(
      stream.sentFrames.map((frame) => ({
        kind: frame.envelope.kind,
        payload:
          frame.binaryPayload === null
            ? null
            : Buffer.from(frame.binaryPayload).toString("utf8"),
      })),
    ).toEqual([
      { kind: "data", payload: "HELLO" },
      { kind: "end", payload: null },
    ]);

    stream.emitData(Buffer.from("WORLD", "utf8"));
    stream.emitEnd();
    stream.emitFinished();
    await flushMicrotasks();
    expect(events.data).toEqual(["WORLD"]);
    expect(events.ended).toBe(1);
    expect(events.finished).toBe(1);
    expect(events.failed).toHaveLength(0);
  });

  it("holds egress connections across unready/replaced sessions, times out at 30 s, and fails immediately on terminal close", async () => {
    vi.useFakeTimers();

    const session1 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const session2 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    let openCount = 0;
    const onEndedForGood = vi.fn();
    const link = new RemoteHostLink({
      openSession: () => {
        openCount += 1;
        return openCount === 1 ? session1 : session2;
      },
      onEndedForGood,
      onSupportChange: vi.fn(),
    });

    const released = makeHandlers();
    link.connectEgress(
      { host: "internal.corp", port: 8080 },
      released.handlers,
    );
    expect(session1.openedEgressStreams).toHaveLength(0);

    link.replaceSession();
    expect(session1.closeCalls).toBe(1);
    expect(openCount).toBe(2);
    expect(released.events.failed).toHaveLength(0);

    session2.setReady(true, "supported", "supported");
    expect(session2.openedEgressStreams).toHaveLength(1);
    expect(session2.openedEgressStreams[0]?.target).toEqual({
      host: "internal.corp",
      port: 8080,
    });
    session2.openedEgressStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(released.events.opened).toBe(1);

    const unready = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const timeoutEnded = vi.fn();
    const timeoutLink = new RemoteHostLink({
      openSession: () => unready,
      onEndedForGood: timeoutEnded,
      onSupportChange: vi.fn(),
    });
    const timedOut = makeHandlers();
    timeoutLink.connectEgress(
      { host: "slow.internal", port: 443 },
      timedOut.handlers,
    );
    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS - 1);
    expect(timedOut.events.failed).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(timedOut.events.failed).toEqual(["timeout"]);
    expect(timeoutEnded).not.toHaveBeenCalled();

    const closing = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const terminalEnded = vi.fn();
    const closeLink = new RemoteHostLink({
      openSession: () => closing,
      onEndedForGood: terminalEnded,
      onSupportChange: vi.fn(),
    });
    const ended = makeHandlers();
    closeLink.connectEgress(
      { host: "dead.internal", port: 443 },
      ended.handlers,
    );
    closing.emitClosed(true);
    expect(ended.events.failed).toEqual(["ended"]);
    expect(terminalEnded).toHaveBeenCalledTimes(1);
  });

  it("fails egress immediately with 'unsupported' when loopback is supported but egress is not, and handles target refusal vs LOOPBACK_NOT_ADMITTED", async () => {
    vi.useFakeTimers();
    const noEgressSession = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const noEgressLink = new RemoteHostLink({
      openSession: () => noEgressSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });
    const unsupported = makeHandlers();
    noEgressLink.connectEgress(
      { host: "example.com", port: 443 },
      unsupported.handlers,
    );
    await flushMicrotasks();
    expect(unsupported.events.failed).toEqual(["unsupported"]);
    expect(noEgressSession.openedEgressStreams).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
    expect(unsupported.events.failed).toEqual(["unsupported"]);

    const session = new FakeTunnelSessionPort(true, "supported", "supported");
    const openSession = vi.fn(() => session);
    const onEndedForGood = vi.fn();
    const link = new RemoteHostLink({
      openSession,
      onEndedForGood,
      onSupportChange: vi.fn(),
    });

    const refusedConn = makeHandlers();
    const siblingConn = makeHandlers();
    const incompatibleConn = makeHandlers();
    link.connectEgress(
      { host: "blocked.internal", port: 80 },
      refusedConn.handlers,
    );
    link.connectEgress(
      { host: "ok.internal", port: 443 },
      siblingConn.handlers,
    );
    link.connectEgress(
      { host: "old-proto.internal", port: 443 },
      incompatibleConn.handlers,
    );

    const refusedStream = session.openedEgressStreams[0];
    const siblingStream = session.openedEgressStreams[1];
    const incompatibleStream = session.openedEgressStreams[2];
    if (
      refusedStream === undefined ||
      siblingStream === undefined ||
      incompatibleStream === undefined
    ) {
      throw new Error("expected three egress streams");
    }
    siblingStream.emitAccept();
    await flushMicrotasks();

    refusedStream.emitFatal(LOOPBACK_TARGET_REFUSED_CODE, "target refused");
    expect(refusedConn.events.failed).toEqual(["refused"]);
    expect(onEndedForGood).not.toHaveBeenCalled();

    incompatibleStream.emitFatal("INCOMPATIBLE", "missing method");
    expect(incompatibleConn.events.failed).toEqual(["unsupported"]);
    expect(onEndedForGood).not.toHaveBeenCalled();

    siblingStream.emitData(Buffer.from("still-open", "utf8"));
    await flushMicrotasks();
    expect(siblingConn.events.data).toEqual(["still-open"]);
    expect(siblingConn.events.failed).toHaveLength(0);

    const notAdmittedConn = makeHandlers();
    link.connectEgress(
      { host: "revoked.internal", port: 443 },
      notAdmittedConn.handlers,
    );
    session.openedEgressStreams[3]?.emitFatal(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );
    expect(notAdmittedConn.events.failed).toEqual(["refused"]);
    expect(onEndedForGood).toHaveBeenCalledTimes(1);
    expect(openSession).toHaveBeenCalledTimes(1);
  });

  it("refuses malformed egress targets locally without opening a session or stream", async () => {
    const openSession = vi.fn(
      () => new FakeTunnelSessionPort(true, "supported", "supported"),
    );
    const link = new RemoteHostLink({
      openSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });

    const invalidTargets = [
      { host: "", port: 443 },
      { host: "a".repeat(EGRESS_HOST_MAX_CHARS + 1), port: 443 },
      { host: "example.com", port: 0 },
      { host: "example.com", port: 65_536 },
      { host: "example.com", port: 80.5 },
    ];
    const recorded = invalidTargets.map((target) => {
      const item = makeHandlers();
      link.connectEgress(target, item.handlers);
      return item.events;
    });
    await flushMicrotasks();

    for (const events of recorded) {
      expect(events.failed).toEqual(["refused"]);
    }
    expect(openSession).not.toHaveBeenCalled();
  });

  it("probeSupport settles both loopback and egress support and reports unavailable on timeout or closed session", async () => {
    vi.useFakeTimers();

    const noSessionLink = new RemoteHostLink({
      openSession: () => null,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });
    await expect(noSessionLink.probeSupport(1_000)).resolves.toEqual({
      kind: "no-session",
    });

    const settlingSession = new FakeTunnelSessionPort(
      false,
      "unknown",
      "unknown",
    );
    const settlingLink = new RemoteHostLink({
      openSession: () => settlingSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });
    const probePromise = settlingLink.probeSupport(5_000);
    settlingSession.setReady(true, "supported", "unsupported");
    await expect(probePromise).resolves.toEqual({
      kind: "settled",
      loopback: "supported",
      egress: "unsupported",
    });

    const stalledSession = new FakeTunnelSessionPort(
      false,
      "unknown",
      "unknown",
    );
    const stalledLink = new RemoteHostLink({
      openSession: () => stalledSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });
    const stalledPromise = stalledLink.probeSupport(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(stalledPromise).resolves.toEqual({ kind: "unavailable" });
  });
});
