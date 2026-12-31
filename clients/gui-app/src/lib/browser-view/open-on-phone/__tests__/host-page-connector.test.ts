import { FakeTunnelStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type {
  HostPageConnectionTarget,
  HostPageViewHandle,
} from "@traycer-clients/shared/platform/host-page-view";
import type {
  HostTunnel,
  HostTunnelHandlers,
  HostTunnelResetReason,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import { TUNNEL_STREAM_WINDOW_FRAMES } from "@traycer/protocol/host-transport/remote/tunnel-stream";
import {
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  type LoopbackTunnelOpenForSessionRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import { LOOPBACK_SESSION_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import { describe, expect, it, vi } from "vitest";
import { HostPageConnection } from "../host-page-connector";

const LOCALHOST: HostPageConnectionTarget = { host: "localhost", port: 5173 };
const IPV6: HostPageConnectionTarget = { host: "[::1]", port: 4173 };
const CALLER_CLOSED: StreamCloseReason = { kind: "caller" };

function idleHandlers(): HostTunnelHandlers {
  return {
    onOpen: () => undefined,
    onData: () => undefined,
    onEnd: () => undefined,
    onDrain: () => undefined,
    onFinished: () => undefined,
    onReset: () => undefined,
  };
}

class RecordingView implements HostPageViewHandle {
  readonly closes: number[] = [];
  /** What `close` answers. A test sets this false when the close lost. */
  accepted = true;

  close(): boolean {
    this.closes.push(this.closes.length + 1);
    return this.accepted;
  }
}

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolveWith: ((value: T) => void) | null = null;

  constructor() {
    this.promise = new Promise<T>((resolve) => {
      this.resolveWith = resolve;
    });
  }

  resolve(value: T): void {
    const settle = this.resolveWith;
    if (settle === null) throw new Error("deferred resolve is not installed");
    this.resolveWith = null;
    settle(value);
  }
}

function dial(
  connection: HostPageConnection,
  view: HostPageViewHandle,
): Promise<HostTunnel> {
  return dialAt(connection, view, LOCALHOST);
}

function dialAt(
  connection: HostPageConnection,
  view: HostPageViewHandle,
  target: HostPageConnectionTarget,
): Promise<HostTunnel> {
  return connection.connect(target, idleHandlers(), view);
}

function harness(): {
  readonly connection: HostPageConnection;
  readonly client: FakeTunnelStreamClient;
  readonly view: RecordingView;
} {
  const view = new RecordingView();
  const client = new FakeTunnelStreamClient(true);
  const connection = new HostPageConnection({
    openStream: (request: LoopbackTunnelOpenForSessionRequest) =>
      client.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, request),
  });
  return { connection, client, view };
}

function latestSession(client: FakeTunnelStreamClient): FakeStreamSession {
  return sessionAt(client, -1);
}

function sessionAt(
  client: FakeTunnelStreamClient,
  index: number,
): FakeStreamSession {
  const session = client.sessions.at(index);
  if (session === undefined) throw new Error("openStream was not called");
  return session;
}

describe("HostPageConnection", () => {
  it("opens loopbackTunnel.openForSession for every connection with exactly its port and address", async () => {
    const { connection, client, view } = harness();

    await dial(connection, view);
    await dialAt(connection, view, IPV6);

    expect(client.subscribes).toEqual([
      {
        method: LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        params: { port: 5173, address: "localhost" },
      },
      {
        method: LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        params: { port: 4173, address: "::1" },
      },
    ]);
  });

  it("opens an unspecified page host on its own family's loopback", async () => {
    const { connection, client, view } = harness();

    await dialAt(connection, view, { host: "0.0.0.0", port: 8000 });
    await dialAt(connection, view, { host: "[::]", port: 8001 });

    expect(client.subscribes).toEqual([
      {
        method: LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        params: { port: 8000, address: "127.0.0.1" },
      },
      {
        method: LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        params: { port: 8001, address: "::1" },
      },
    ]);
  });

  it("closes the view when the host does not admit the session", async () => {
    const { connection, client, view } = harness();
    const resets: HostTunnelResetReason[] = [];

    await connection.connect(
      LOCALHOST,
      { ...idleHandlers(), onReset: (reason) => resets.push(reason) },
      view,
    );
    latestSession(client).emitFatalWithCode(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );

    expect(view.closes).toEqual([1]);
    expect(connection.refusedByHost).toBe(true);
    expect(resets).toHaveLength(1);
  });

  it("does not mark the view refused when its close lost", async () => {
    const { connection, client, view } = harness();
    view.accepted = false;

    await dial(connection, view);
    latestSession(client).emitFatalWithCode(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );

    expect(view.closes).toEqual([1]);
    expect(connection.refusedByHost).toBe(false);
  });

  it("fails only the refused connection when the host refuses its target", async () => {
    const { connection, client, view } = harness();
    const resets: HostTunnelResetReason[] = [];

    await connection.connect(
      LOCALHOST,
      { ...idleHandlers(), onReset: (reason) => resets.push(reason) },
      view,
    );
    latestSession(client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "port refused",
    );

    expect(resets).toHaveLength(1);
    expect(view.closes).toEqual([]);
    expect(connection.refusedByHost).toBe(false);
    expect(connection.refusedOpeningPort("http://localhost:5173/")).toBe(5173);
    expect(connection.refusedOpeningPort("http://localhost:4173/")).toBeNull();
  });

  it("does not identify a port when retries have mixed refusal or response data", async () => {
    const { connection, client, view } = harness();
    await dial(connection, view);
    latestSession(client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "refused",
    );
    const received = new Deferred<void>();
    await connection.connect(
      LOCALHOST,
      {
        ...idleHandlers(),
        onData: () => received.resolve(undefined),
      },
      view,
    );
    const session = latestSession(client);
    session.emit({ kind: "accept", hasBinaryPayload: false }, null);
    session.emit({ kind: "data", hasBinaryPayload: true }, Uint8Array.of(1));
    await received.promise;
    session.emitFatalWithCode(LOOPBACK_TARGET_REFUSED_CODE, "late refusal");

    expect(connection.refusedOpeningPort("http://localhost:5173/")).toBeNull();
  });

  it("requires every attempt to refuse the same host and port", async () => {
    const dropped = harness();
    await dial(dropped.connection, dropped.view);
    latestSession(dropped.client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "refused",
    );
    await dial(dropped.connection, dropped.view);
    expect(
      dropped.connection.refusedOpeningPort("http://localhost:5173/"),
    ).toBeNull();
    latestSession(dropped.client).emitClosed(CALLER_CLOSED);
    expect(
      dropped.connection.refusedOpeningPort("http://localhost:5173/"),
    ).toBeNull();

    const changedTarget = harness();
    await dial(changedTarget.connection, changedTarget.view);
    latestSession(changedTarget.client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "refused",
    );
    await dialAt(changedTarget.connection, changedTarget.view, {
      ...IPV6,
      port: 5173,
    });
    latestSession(changedTarget.client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "refused",
    );
    expect(
      changedTarget.connection.refusedOpeningPort("http://localhost:5173/"),
    ).toBeNull();
  });

  it("identifies the port when both matching opening attempts refuse", async () => {
    const { connection, client, view } = harness();
    await dial(connection, view);
    latestSession(client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "refused",
    );
    await dial(connection, view);
    latestSession(client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "refused",
    );

    expect(connection.refusedOpeningPort("http://localhost:5173/")).toBe(5173);
  });

  it("opens a new stream for the next connection after the link drops", async () => {
    const { connection, client, view } = harness();

    await dial(connection, view);
    latestSession(client).emitStatus("reconnecting");
    await dial(connection, view);

    expect(client.subscribes).toHaveLength(2);
    expect(sessionAt(client, 1)).not.toBe(sessionAt(client, 0));
    expect(view.closes).toEqual([]);
    expect(connection.refusedByHost).toBe(false);
  });

  it("does not close the view when the host's refusal arrives after release", async () => {
    const { connection, client, view } = harness();

    await dial(connection, view);
    const releasing = connection.release();
    latestSession(client).emitFatalWithCode(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );
    await releasing;

    expect(view.closes).toEqual([]);
    expect(connection.refusedByHost).toBe(false);
  });

  it("releases at once with no tunnel open, and when the last open tunnel finishes", async () => {
    const idle = harness();
    await expect(idle.connection.release()).resolves.toBeUndefined();

    vi.useFakeTimers();
    try {
      const { connection, client, view } = harness();
      await dial(connection, view);
      await dial(connection, view);
      let settled = false;
      const releasing = connection.release().then(() => {
        settled = true;
      });

      sessionAt(client, 0).emitClosed(CALLER_CLOSED);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      sessionAt(client, 1).emitClosed(CALLER_CLOSED);
      await releasing;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws on a connect after release and opens no stream", async () => {
    const { connection, client, view } = harness();

    await connection.release();

    await expect(dial(connection, view)).rejects.toThrow("The page has closed");
    expect(client.subscribes).toEqual([]);
  });

  it("refuses a non-loopback target and opens no stream", async () => {
    const { connection, client, view } = harness();
    const target: HostPageConnectionTarget = { host: "example.com", port: 80 };

    await expect(dialAt(connection, view, target)).rejects.toThrow(
      "Only a loopback address can be reached",
    );
    expect(client.subscribes).toEqual([]);
  });

  it("keeps a backpressured tunnel through dismissal, then resets it at the drain deadline", async () => {
    vi.useFakeTimers();
    try {
      const { connection, client, view } = harness();
      const accepted = new Deferred<void>();
      const tunnel = await connection.connect(
        LOCALHOST,
        {
          ...idleHandlers(),
          onOpen: () => accepted.resolve(undefined),
        },
        view,
      );
      const session = latestSession(client);
      session.emit({ kind: "accept", hasBinaryPayload: false }, null);
      await accepted.promise;

      const body = Uint8Array.of(1);
      for (let frame = 0; frame < TUNNEL_STREAM_WINDOW_FRAMES; frame += 1) {
        tunnel.write(body);
      }
      expect(tunnel.write(Uint8Array.of(2))).toBe(false);
      tunnel.end();
      expect(session.framesOfKind("data")).toHaveLength(
        TUNNEL_STREAM_WINDOW_FRAMES,
      );
      expect(session.framesOfKind("end")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(session.closed).toBe(false);

      session.emit(
        { kind: "credit", hasBinaryPayload: false, credits: 1 },
        null,
      );
      await Promise.resolve();
      expect(session.framesOfKind("data")).toHaveLength(
        TUNNEL_STREAM_WINDOW_FRAMES + 1,
      );
      expect(session.sentFrames.slice(-2).map((frame) => frame.kind)).toEqual([
        "data",
        "end",
      ]);
      expect(session.closed).toBe(false);

      let releaseSettled = false;
      const releasing = connection.release().then(() => {
        releaseSettled = true;
      });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(session.closed).toBe(false);
      expect(releaseSettled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await releasing;
      expect(session.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
