// @vitest-environment node
import {
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
} from "@traycer/protocol/host/loopback-tunnel";
import {
  EGRESS_DENIED_CODE,
  EGRESS_NOT_ADMITTED_CODE,
  EGRESS_NOT_READY_CODE,
  EGRESS_UNREACHABLE_CODE,
} from "@traycer/protocol/host/page-egress";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REMOTE_CONNECT_TIMEOUT_MS,
  RemoteHostLink,
  type RemoteTunnel,
  type RemoteTunnelFailure,
  type RemoteTunnelHandlers,
} from "../remote-host-link";
import {
  FakeTunnelSessionPort,
  type FakeTunnelStream,
} from "./tunnel-test-helpers";

interface RecordedEvents {
  opened: number;
  readonly data: string[];
  readonly failed: RemoteTunnelFailure[];
}

function makeHandlers(): {
  readonly events: RecordedEvents;
  readonly handlers: RemoteTunnelHandlers;
} {
  const events: RecordedEvents = {
    opened: 0,
    data: [],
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
      onEnd: () => undefined,
      onDrain: () => undefined,
      onFinished: () => undefined,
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
    const session1 = new FakeTunnelSessionPort(true, "supported");
    const session2 = new FakeTunnelSessionPort(true, "supported");
    const sessions = [session1, session2];
    let index = 0;
    const onEndedForGood = vi.fn();

    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession: () => {
        const next = sessions[index] ?? null;
        index += 1;
        return next;
      },
      onEndedForGood,
    });

    const first = makeHandlers();
    link.connect(
      { kind: "loopback", address: "localhost", port: 5173 },
      first.handlers,
    );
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
    link.connect(
      { kind: "loopback", address: "::1", port: 5174 },
      second.handlers,
    );
    expect(session1.openedStreams).toHaveLength(1);
    expect(session2.openedStreams).toHaveLength(1);
    session2.openedStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(second.events.opened).toBe(1);
  });

  it("lets connections that need a fresh row wait for one shared read", async () => {
    const session = new FakeTunnelSessionPort(true, "supported");
    const read = Promise.withResolvers<null>();
    const reread = vi.fn(() => read.promise);
    let listed = false;
    const openSession = vi.fn(() => (listed ? session : null));
    const link = new RemoteHostLink({
      state: () => "current",
      reread,
      openSession,
      onEndedForGood: vi.fn(),
    });
    const [first, second] = [makeHandlers(), makeHandlers()];
    for (const { handlers } of [first, second])
      link.connect(
        { kind: "loopback", address: "localhost", port: 5173 },
        handlers,
      );
    expect(reread).toHaveBeenCalledTimes(1);
    expect(first.events.failed).toEqual([]);

    listed = true;
    read.resolve(null);
    await vi.waitFor(() => expect(session.openedStreams).toHaveLength(2));
    expect(reread).toHaveBeenCalledTimes(1);
    link.end();
  });

  it("holds connections when the session is down or reconnecting without retrying openSession in a loop, and releases when ready", async () => {
    const session = new FakeTunnelSessionPort(false, "unknown");
    const openSession = vi.fn(() => session);
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession,
      onEndedForGood: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect(
      { kind: "loopback", address: "127.0.0.1", port: 3000 },
      handlers,
    );

    await flushMicrotasks();
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(session.openedStreams).toHaveLength(0);
    expect(events.opened).toBe(0);
    expect(events.failed).toHaveLength(0);

    session.setReady(true, "supported");
    expect(session.openedStreams).toHaveLength(1);
    session.openedStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(events.opened).toBe(1);
    expect(openSession).toHaveBeenCalledTimes(1);
  });

  it("does not release held page bytes on a different registration or close a reentrant winner", () => {
    const old = new FakeTunnelSessionPort(false, "unknown");
    const winner = new FakeTunnelSessionPort(true, "supported");
    const openSession = vi
      .fn()
      .mockReturnValueOnce(old)
      .mockReturnValue(winner);
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession,
      onEndedForGood: vi.fn(),
    });
    const held = makeHandlers();
    link.connect(
      { kind: "egress", host: "example.com", port: 443 },
      {
        ...held.handlers,
        onFailed: (reason) => {
          held.handlers.onFailed(reason);
          link.connect(
            { kind: "loopback", address: "localhost", port: 3001 },
            makeHandlers().handlers,
          );
        },
      },
    );
    link.replaceSession();
    old.setReady(true, "supported");
    expect(held.events.failed).toEqual(["reset"]);
    expect(winner.openedStreams).toHaveLength(1);
    expect(winner.openedEgressStreams).toHaveLength(0);
    expect(winner.closeCalls).toBe(0);
    link.end();
  });

  it("discards the held loopback connection and opens only a fresh one on the replacement", async () => {
    const session1 = new FakeTunnelSessionPort(false, "unknown");
    const session2 = new FakeTunnelSessionPort(false, "unknown");
    const openSession = vi
      .fn<() => FakeTunnelSessionPort>()
      .mockReturnValueOnce(session1)
      .mockReturnValueOnce(session2);
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession,
      onEndedForGood: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect(
      { kind: "loopback", address: "localhost", port: 4000 },
      handlers,
    );
    expect(session1.openedStreams).toHaveLength(0);

    link.replaceSession();
    expect(session1.closeCalls).toBe(1);
    expect(events.failed).toEqual(["reset"]);
    expect(openSession).toHaveBeenCalledTimes(1);
    link.connect(
      { kind: "loopback", address: "localhost", port: 4000 },
      handlers,
    );
    expect(openSession).toHaveBeenCalledTimes(2);

    session2.setReady(true, "supported");
    expect(session2.openedStreams).toHaveLength(1);
    session2.openedStreams[0]?.emitAccept();
    await flushMicrotasks();
    expect(events.opened).toBe(1);
  });

  it("fails held connections at once when the session ends for good, and fails after 30 s fake timeout while still redialling", async () => {
    vi.useFakeTimers();

    const sessionA = new FakeTunnelSessionPort(false, "unknown");
    const onEndedForGood = vi.fn();
    const linkA = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession: () => sessionA,
      onEndedForGood,
    });
    const heldA = makeHandlers();
    linkA.connect(
      { kind: "loopback", address: "localhost", port: 5173 },
      heldA.handlers,
    );
    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS - 1);
    expect(heldA.events.failed).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(heldA.events.failed).toEqual(["timeout"]);
    expect(onEndedForGood).not.toHaveBeenCalled();

    const sessionB = new FakeTunnelSessionPort(false, "unknown");
    const endedCallback = vi.fn();
    const linkB = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession: () => sessionB,
      onEndedForGood: endedCallback,
    });
    const heldB = makeHandlers();
    linkB.connect(
      { kind: "loopback", address: "localhost", port: 5173 },
      heldB.handlers,
    );
    sessionB.emitClosed(true);
    expect(heldB.events.failed).toEqual(["ended"]);
    expect(endedCallback).toHaveBeenCalledTimes(1);
  });

  it("fails held and new connections immediately without retry when openSession returns null", async () => {
    const openSession = vi.fn(() => null);
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession,
      onEndedForGood: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect(
      { kind: "loopback", address: "localhost", port: 5173 },
      handlers,
    );
    await flushMicrotasks();

    expect(events.failed).toEqual(["ended"]);
    expect(openSession).toHaveBeenCalledTimes(1);
  });

  it("handles LOOPBACK_TARGET_REFUSED on one stream without disturbing sibling streams, and handles LOOPBACK_NOT_ADMITTED without retrying", async () => {
    const session = new FakeTunnelSessionPort(true, "supported");
    const openSession = vi.fn(() => session);
    const onEndedForGood = vi.fn();
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession,
      onEndedForGood,
    });

    const refusedConn = makeHandlers();
    const siblingConn = makeHandlers();
    link.connect(
      { kind: "loopback", address: "localhost", port: 9999 },
      refusedConn.handlers,
    );
    link.connect(
      { kind: "loopback", address: "localhost", port: 5173 },
      siblingConn.handlers,
    );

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
      { kind: "loopback", address: "localhost", port: 5174 },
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

  it.each<[string, boolean, boolean]>([
    ["loopback alone", true, false],
    ["page egress alone", false, true],
  ])(
    "reads support for each stream on its own: %s",
    async (_label, loopback, egress) => {
      const session = new FakeTunnelSessionPort(
        true,
        loopback ? "supported" : "unsupported",
      );
      session.egress = egress ? "supported" : "unsupported";
      const link = new RemoteHostLink({
        state: () => "current",
        reread: () => null,
        openSession: () => session,
        onEndedForGood: vi.fn(),
      });

      await expect(
        link.probeSupport(REMOTE_CONNECT_TIMEOUT_MS),
      ).resolves.toEqual({ loopback, egress });
    },
  );

  it("opens a page egress stream for a site, with its host and port alone", async () => {
    const session = new FakeTunnelSessionPort(true, "supported");
    session.egress = "supported";
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession: () => session,
      onEndedForGood: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect({ kind: "egress", host: "example.com", port: 443 }, handlers);
    session.openedEgressStreams[0]?.emitAccept();
    await flushMicrotasks();

    expect(session.openedEgressStreams.map((stream) => stream.target)).toEqual([
      { host: "example.com", port: 443 },
    ]);
    expect(session.openedStreams).toHaveLength(0);
    expect(events.opened).toBe(1);
  });

  it("ends the network on EGRESS_NOT_ADMITTED, without retrying", async () => {
    const session = new FakeTunnelSessionPort(true, "supported");
    session.egress = "supported";
    const onEndedForGood = vi.fn();
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession: () => session,
      onEndedForGood,
    });

    const { events, handlers } = makeHandlers();
    link.connect({ kind: "egress", host: "example.com", port: 443 }, handlers);
    session.openedEgressStreams[0]?.emitFatal(
      EGRESS_NOT_ADMITTED_CODE,
      "not admitted",
    );

    expect(events.failed).toEqual(["refused"]);
    expect(onEndedForGood).toHaveBeenCalledTimes(1);
    expect(session.openedEgressStreams).toHaveLength(1);
  });

  it.each([EGRESS_DENIED_CODE, EGRESS_UNREACHABLE_CODE, EGRESS_NOT_READY_CODE])(
    "fails the one connection on %s and leaves the other open",
    async (code) => {
      const session = new FakeTunnelSessionPort(true, "supported");
      session.egress = "supported";
      const onEndedForGood = vi.fn();
      const link = new RemoteHostLink({
        state: () => "current",
        reread: () => null,
        openSession: () => session,
        onEndedForGood,
      });

      const failed = makeHandlers();
      const sibling = makeHandlers();
      link.connect(
        { kind: "egress", host: "blocked.example", port: 443 },
        failed.handlers,
      );
      link.connect(
        { kind: "egress", host: "example.com", port: 443 },
        sibling.handlers,
      );
      const [failedStream, siblingStream] = session.openedEgressStreams;
      if (failedStream === undefined || siblingStream === undefined) {
        throw new Error("expected two streams");
      }
      siblingStream.emitAccept();

      failedStream.emitFatal(code, "no");
      siblingStream.emitData(Buffer.from("still-alive", "utf8"));
      await flushMicrotasks();

      expect(failed.events.failed).toEqual(["refused"]);
      expect(sibling.events.data).toEqual(["still-alive"]);
      expect(sibling.events.failed).toEqual([]);
      expect(onEndedForGood).not.toHaveBeenCalled();
    },
  );

  it("fails immediately with 'unsupported' without waiting 30 s when the session is ready without tunnel support", async () => {
    vi.useFakeTimers();
    const session = new FakeTunnelSessionPort(true, "unsupported");
    const link = new RemoteHostLink({
      state: () => "current",
      reread: () => null,
      openSession: () => session,
      onEndedForGood: vi.fn(),
    });

    const { events, handlers } = makeHandlers();
    link.connect(
      { kind: "loopback", address: "localhost", port: 5173 },
      handlers,
    );
    await flushMicrotasks();

    expect(events.failed).toEqual(["unsupported"]);
    expect(session.openedStreams).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
    expect(events.failed).toEqual(["unsupported"]);
  });

  describe("a connection made while the host is away inside the resume mask", () => {
    function maskedLink(): {
      readonly session: FakeTunnelSessionPort;
      readonly link: RemoteHostLink;
      readonly onEndedForGood: () => void;
    } {
      const session = new FakeTunnelSessionPort(true, "supported");
      const onEndedForGood = vi.fn();
      const link = new RemoteHostLink({
        state: () => "current",
        reread: () => null,
        openSession: () => session,
        onEndedForGood,
      });
      // The relay dropped the host on a session that can resume: the session
      // still answers ready, but the host is away.
      session.detachHost();
      expect(session.isReady()).toBe(true);
      return { session, link, onEndedForGood };
    }

    it("is held through the mask's end and opens when the host resumes after it", async () => {
      vi.useFakeTimers();
      const { session, link, onEndedForGood } = maskedLink();

      const { events, handlers } = makeHandlers();
      link.connect(
        { kind: "loopback", address: "localhost", port: 5173 },
        handlers,
      );
      await flushMicrotasks();
      expect(session.openedStreams).toHaveLength(0);

      // The mask ends with the host still away. Nothing was opened, so
      // nothing resets.
      await vi.advanceTimersByTimeAsync(5_000);
      session.expireMask();
      expect(events.failed).toEqual([]);

      await vi.advanceTimersByTimeAsync(10_000);
      session.resumeHost();
      expect(session.openedStreams).toHaveLength(1);
      session.openedStreams[0]?.emitAccept();
      await flushMicrotasks();
      expect(events.opened).toBe(1);
      expect(events.failed).toEqual([]);

      // The connect timeout ended with the hold.
      await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
      expect(events.failed).toEqual([]);
      expect(onEndedForGood).not.toHaveBeenCalled();
    });

    it("is held and opens when the host resumes inside the mask", async () => {
      const { session, link } = maskedLink();

      const { events, handlers } = makeHandlers();
      link.connect(
        { kind: "loopback", address: "localhost", port: 5173 },
        handlers,
      );
      await flushMicrotasks();
      expect(session.openedStreams).toHaveLength(0);

      session.resumeHost();
      expect(session.openedStreams).toHaveLength(1);
      session.openedStreams[0]?.emitAccept();
      await flushMicrotasks();
      expect(events.opened).toBe(1);
      expect(events.failed).toEqual([]);
    });

    it("fails with 'ended' at once when the session ends for good while it is held", async () => {
      const { session, link, onEndedForGood } = maskedLink();

      const { events, handlers } = makeHandlers();
      link.connect(
        { kind: "loopback", address: "localhost", port: 5173 },
        handlers,
      );
      await flushMicrotasks();
      expect(session.openedStreams).toHaveLength(0);
      expect(events.failed).toEqual([]);

      session.emitClosed(true);
      expect(events.failed).toEqual(["ended"]);
      expect(onEndedForGood).toHaveBeenCalledTimes(1);
      expect(session.openedStreams).toHaveLength(0);
    });

    it("fails with 'timeout' at the connect timeout while the session is still redialling", async () => {
      vi.useFakeTimers();
      const { session, link } = maskedLink();

      const { events, handlers } = makeHandlers();
      link.connect(
        { kind: "loopback", address: "localhost", port: 5173 },
        handlers,
      );
      await vi.advanceTimersByTimeAsync(5_000);
      session.expireMask();
      expect(events.failed).toEqual([]);

      await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS - 5_001);
      expect(events.failed).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(events.failed).toEqual(["timeout"]);
      expect(session.openedStreams).toHaveLength(0);
    });
  });

  describe("a connection open when the host goes away", () => {
    async function openConnection(): Promise<{
      readonly session: FakeTunnelSessionPort;
      readonly onEndedForGood: () => void;
      readonly events: RecordedEvents;
      readonly tunnel: RemoteTunnel;
      readonly stream: FakeTunnelStream;
    }> {
      vi.useFakeTimers();
      const session = new FakeTunnelSessionPort(true, "supported");
      const onEndedForGood = vi.fn();
      const link = new RemoteHostLink({
        state: () => "current",
        reread: () => null,
        openSession: () => session,
        onEndedForGood,
      });
      const { events, handlers } = makeHandlers();
      const tunnel = link.connect(
        { kind: "loopback", address: "localhost", port: 5173 },
        handlers,
      );
      const stream = session.openedStreams[0];
      if (stream === undefined) throw new Error("expected a stream");
      stream.emitAccept();
      stream.emitData(Buffer.from("before", "utf8"));
      await flushMicrotasks();
      expect(events.opened).toBe(1);
      expect(events.data).toEqual(["before"]);

      // The relay drops; the mask runs out with the host still away.
      session.detachHost();
      await vi.advanceTimersByTimeAsync(5_000);
      session.expireMask();
      return { session, onEndedForGood, events, tunnel, stream };
    }

    it("is held past the mask's end and carries on, both ways, when the session resumes", async () => {
      const { session, onEndedForGood, events, tunnel, stream } =
        await openConnection();
      expect(events.failed).toEqual([]);
      expect(stream.closed).toBe(false);

      // Written while held: the stream queues it for the resume.
      const sentBefore = stream.sentFrames.length;
      tunnel.write(Buffer.from("while-held", "utf8"));
      expect(stream.sentFrames.slice(sentBefore)).toEqual([
        {
          envelope: { kind: "data", hasBinaryPayload: true },
          binaryPayload: Buffer.from("while-held", "utf8"),
        },
      ]);
      await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
      expect(events.failed).toEqual([]);

      session.resumeHost();
      stream.emitData(Buffer.from("after", "utf8"));
      await flushMicrotasks();

      expect(events.data).toEqual(["before", "after"]);
      expect(events.failed).toEqual([]);
      expect(stream.closed).toBe(false);
      expect(session.openedStreams).toHaveLength(1);
      expect(onEndedForGood).not.toHaveBeenCalled();
    });

    it("fails with 'ended' when the session ends for good while it is held, not at the mask's end", async () => {
      const { session, onEndedForGood, events, stream } =
        await openConnection();
      expect(events.failed).toEqual([]);

      session.emitClosed(true);

      expect(events.failed).toEqual(["ended"]);
      expect(stream.closed).toBe(true);
      expect(onEndedForGood).toHaveBeenCalledTimes(1);
    });

    it("fails with 'reset' when the session rebuilds instead of resuming, not at the mask's end", async () => {
      const { session, onEndedForGood, events, stream } =
        await openConnection();
      expect(events.failed).toEqual([]);

      session.rebuild();

      expect(events.failed).toEqual(["reset"]);
      expect(stream.closed).toBe(true);
      expect(onEndedForGood).not.toHaveBeenCalled();
    });
  });
});
