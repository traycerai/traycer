import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type {
  HostPageConnectionTarget,
  HostPageViewHandle,
} from "@traycer-clients/shared/platform/host-page-view";
import type {
  HostTunnel,
  HostTunnelHandlers,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import type {
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";
import { TUNNEL_STREAM_WINDOW_FRAMES } from "@traycer/protocol/host-transport/remote/tunnel-stream";
import {
  LOOPBACK_GRANT_GONE_CODE,
  LOOPBACK_NO_EDIT_ACCESS_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  type LoopbackGrantCreateResponse,
  type LoopbackGrantReleaseResponse,
  type LoopbackTunnelOpenRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import { LOOPBACK_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import { describe, expect, it, vi } from "vitest";
import {
  HostPageConnection,
  type HostPageConnectorDeps,
} from "../host-page-connector";

const LOCALHOST: HostPageConnectionTarget = { host: "localhost", port: 5173 };
const IPV6: HostPageConnectionTarget = { host: "[::1]", port: 4173 };
const CALLER_CLOSED: StreamCloseReason = { kind: "caller" };

class DebtReportingStreamClient extends FakeStreamClient {
  override subscribe(method: string, params: unknown): FakeStreamSession {
    return Object.assign(super.subscribe(method, params), {
      outboundDebtBytes(): number {
        return 0;
      },
      onOutboundProgress(): void {
        return;
      },
    });
  }
}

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

function framesSentWhen(
  session: FakeStreamSession,
  reached: (frames: readonly StreamFrameEnvelope[]) => boolean,
): Promise<void> {
  if (reached(session.sentFrames)) return Promise.resolve();
  const sent = new Deferred<void>();
  const sendClientFrame = session.sendClientFrame.bind(session);
  session.sendClientFrame = (frame, binaryPayload) => {
    sendClientFrame(frame, binaryPayload);
    if (reached(session.sentFrames)) sent.resolve(undefined);
  };
  return sent.promise;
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

function granted(
  created: string[],
): () => Promise<LoopbackGrantCreateResponse> {
  return () => {
    const grantId = `grant-fixture-${created.length + 1}`;
    created.push(grantId);
    const response: LoopbackGrantCreateResponse = { ok: true, grantId };
    return Promise.resolve(response);
  };
}

function harness(options: {
  readonly createGrant: HostPageConnectorDeps["createGrant"];
  readonly releaseGrant?: HostPageConnectorDeps["releaseGrant"];
}): {
  readonly connection: HostPageConnection;
  readonly client: DebtReportingStreamClient;
  readonly created: string[];
  readonly releases: string[];
  readonly view: RecordingView;
} {
  const created: string[] = [];
  const releases: string[] = [];
  const view = new RecordingView();
  const client = new DebtReportingStreamClient(true);
  const deps: HostPageConnectorDeps = {
    epicId: "epic-1",
    createGrant: options.createGrant,
    releaseGrant: (grantId) => {
      releases.push(grantId);
      if (options.releaseGrant !== undefined) {
        return options.releaseGrant(grantId);
      }
      const response: LoopbackGrantReleaseResponse = { released: true };
      return Promise.resolve(response);
    },
    openStream: (request) =>
      client.subscribe(LOOPBACK_TUNNEL_OPEN_METHOD, request),
  };
  return {
    connection: new HostPageConnection(deps),
    client,
    created,
    releases,
    view,
  };
}

function latestSession(client: DebtReportingStreamClient): FakeStreamSession {
  const session = client.sessions.at(-1);
  if (session === undefined) throw new Error("openStream was not called");
  return session;
}

describe("HostPageConnection", () => {
  it("creates the grant on the first connect and reuses it", async () => {
    const created: string[] = [];
    const { connection, client, view } = harness({
      createGrant: granted(created),
    });
    const firstRequest: LoopbackTunnelOpenRequest = {
      epicId: "epic-1",
      grantId: "grant-fixture-1",
      port: 5173,
      address: "localhost",
    };
    const secondRequest: LoopbackTunnelOpenRequest = {
      epicId: "epic-1",
      grantId: "grant-fixture-1",
      port: 4173,
      address: "::1",
    };

    await dial(connection, view);
    await dialAt(connection, view, IPV6);

    expect(created).toEqual(["grant-fixture-1"]);
    expect(client.subscribes).toEqual([
      { method: LOOPBACK_TUNNEL_OPEN_METHOD, params: firstRequest },
      { method: LOOPBACK_TUNNEL_OPEN_METHOD, params: secondRequest },
    ]);
  });

  it("asks again after a create fails", async () => {
    let calls = 0;
    const { connection, view } = harness({
      createGrant: () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error("transport down"));
        const response: LoopbackGrantCreateResponse = {
          ok: true,
          grantId: "grant-fixture-2",
        };
        return Promise.resolve(response);
      },
    });

    await expect(dial(connection, view)).rejects.toThrow("transport down");
    await dial(connection, view);

    expect(calls).toBe(2);
  });

  it("closes the view when the host forbids the grant", async () => {
    const { connection, view, client } = harness({
      createGrant: () => {
        const response: LoopbackGrantCreateResponse = {
          ok: false,
          reason: "forbidden",
        };
        return Promise.resolve(response);
      },
    });

    await expect(dial(connection, view)).rejects.toThrow(
      "The host issued no grant: forbidden",
    );

    expect(view.closes).toEqual([1]);
    expect(connection.refusedByHost).toBe(true);
    expect(client.subscribes).toEqual([]);
  });

  it("does not mark the view refused when its close lost", async () => {
    const response: LoopbackGrantCreateResponse = {
      ok: false,
      reason: "forbidden",
    };
    const { connection, view } = harness({
      createGrant: () => Promise.resolve(response),
    });
    view.accepted = false;

    await expect(dial(connection, view)).rejects.toThrow(
      "The host issued no grant: forbidden",
    );

    expect(view.closes).toEqual([1]);
    expect(connection.refusedByHost).toBe(false);
  });

  it("does not close the view when a forbidden grant arrives after release", async () => {
    const gate = new Deferred<LoopbackGrantCreateResponse>();
    let creates = 0;
    const { connection, view } = harness({
      createGrant: () => {
        creates += 1;
        return gate.promise;
      },
    });
    const response: LoopbackGrantCreateResponse = {
      ok: false,
      reason: "forbidden",
    };

    const connecting = dial(connection, view);
    expect(creates).toBe(1);
    const releasing = connection.release();
    gate.resolve(response);

    await expect(connecting).rejects.toThrow(
      "The host issued no grant: forbidden",
    );
    await expect(releasing).resolves.toBeUndefined();
    expect(view.closes).toEqual([]);
    expect(connection.refusedByHost).toBe(false);
  });

  it("refuses a non-loopback target before creating a grant", async () => {
    let creates = 0;
    const target: HostPageConnectionTarget = { host: "example.com", port: 80 };
    const { connection, view } = harness({
      createGrant: () => {
        creates += 1;
        const response: LoopbackGrantCreateResponse = {
          ok: true,
          grantId: "grant-fixture-1",
        };
        return Promise.resolve(response);
      },
    });

    await expect(dialAt(connection, view, target)).rejects.toThrow(
      "Only a loopback address can be reached",
    );
    expect(creates).toBe(0);
  });

  it("drops the grant when the link or the grant ends, and closes the view only when edit access is gone", async () => {
    const created: string[] = [];
    const { connection, client, view } = harness({
      createGrant: granted(created),
    });

    await dial(connection, view);
    latestSession(client).emitStatus("reconnecting");
    expect(connection.refusedByHost).toBe(false);
    await dial(connection, view);
    latestSession(client).emitFatalWithCode(LOOPBACK_GRANT_GONE_CODE, "gone");
    expect(connection.refusedByHost).toBe(false);
    await dial(connection, view);
    latestSession(client).emitFatalWithCode(
      LOOPBACK_NO_EDIT_ACCESS_CODE,
      "edit access ended",
    );

    expect(view.closes).toEqual([1]);
    expect(connection.refusedByHost).toBe(true);
    expect(created).toEqual([
      "grant-fixture-1",
      "grant-fixture-2",
      "grant-fixture-3",
    ]);
    await dial(connection, view);
    expect(created).toEqual([
      "grant-fixture-1",
      "grant-fixture-2",
      "grant-fixture-3",
      "grant-fixture-4",
    ]);
  });

  it("does not close the view when edit access ends after release", async () => {
    const created: string[] = [];
    const { connection, client, view } = harness({
      createGrant: granted(created),
    });

    await dial(connection, view);
    const releasing = connection.release();
    latestSession(client).emitFatalWithCode(
      LOOPBACK_NO_EDIT_ACCESS_CODE,
      "edit access ended",
    );
    await releasing;

    expect(view.closes).toEqual([]);
    expect(connection.refusedByHost).toBe(false);
  });

  it("keeps the grant when one connection is refused or the peer closes it", async () => {
    const created: string[] = [];
    const { connection, client, view } = harness({
      createGrant: granted(created),
    });

    await dial(connection, view);
    latestSession(client).emitFatalWithCode(
      LOOPBACK_TARGET_REFUSED_CODE,
      "port refused",
    );
    await dial(connection, view);
    latestSession(client).emitClosed(CALLER_CLOSED);
    await dial(connection, view);

    expect(view.closes).toEqual([]);
    expect(connection.refusedByHost).toBe(false);
    expect(created).toEqual(["grant-fixture-1"]);
  });

  it("keeps a backpressured tunnel through dismissal, then resets and releases at the drain deadline", async () => {
    vi.useFakeTimers();
    try {
      const created: string[] = [];
      const { connection, client, releases, view } = harness({
        createGrant: granted(created),
      });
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
      expect(releases).toEqual([]);

      const framesDelivered = framesSentWhen(
        session,
        (frames) =>
          frames.filter((frame) => frame.kind === "data").length ===
            TUNNEL_STREAM_WINDOW_FRAMES + 1 && frames.at(-1)?.kind === "end",
      );
      session.emit(
        { kind: "credit", hasBinaryPayload: false, credits: 1 },
        null,
      );
      await framesDelivered;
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
      expect(releases).toEqual([]);
      expect(releaseSettled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await releasing;
      expect(session.closed).toBe(true);
      expect(releases).toEqual(["grant-fixture-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a held grant and swallows a release error", async () => {
    const created: string[] = [];
    const { connection, client, releases, view } = harness({
      createGrant: granted(created),
      releaseGrant: () =>
        Promise.reject(new Error("the host dropped the release")),
    });

    await dial(connection, view);
    latestSession(client).emitClosed(CALLER_CLOSED);
    await expect(connection.release()).resolves.toBeUndefined();
    expect(releases).toEqual(["grant-fixture-1"]);
  });

  it("does not release when the view never held a grant", async () => {
    const created: string[] = [];
    const { connection, releases } = harness({ createGrant: granted(created) });

    await expect(connection.release()).resolves.toBeUndefined();
    expect(releases).toEqual([]);
    expect(created).toEqual([]);
  });
});
