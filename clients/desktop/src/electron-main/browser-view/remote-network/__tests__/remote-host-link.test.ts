// @vitest-environment node
import {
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
});
