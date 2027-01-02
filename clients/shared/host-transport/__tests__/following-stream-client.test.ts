import { describe, expect, it } from "vitest";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  FollowingStreamClient,
  type ConnectionStanding,
} from "../following-stream-client";
import type { IHostStreamClient } from "../host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "../i-stream-session";

const CALLER: StreamCloseReason = { kind: "caller" };
const frame = (kind: string): StreamFrameEnvelope => ({
  kind,
  hasBinaryPayload: false,
});

class FakeSession implements IStreamSession {
  readonly sent: string[] = [];
  closed = false;
  frames: ServerFrameHandler | null = null;
  status: StatusChangeHandler | null = null;
  constructor(readonly params: unknown) {}
  sendClientFrame(envelope: StreamFrameEnvelope): void {
    this.sent.push(envelope.kind);
  }
  onServerFrame(handler: ServerFrameHandler): void {
    this.frames = handler;
  }
  onStatusChange(handler: StatusChangeHandler): void {
    this.status = handler;
  }
  requestReconnect(): void {}
  hasSentOpenRequest(): boolean {
    return true;
  }
  getNegotiatedSchemaVersion(): null {
    return null;
  }
  close(): void {
    this.end(CALLER);
  }
  end(reason: StreamCloseReason): void {
    if (this.closed) return;
    this.closed = true;
    this.status?.("closed", reason, null, null);
  }
}

class FakeConnection implements IHostStreamClient<HostStreamRpcRegistry> {
  readonly sessions: FakeSession[] = [];
  closed = false;
  private readonly listeners = new Set<() => void>();
  constructor(readonly instanceId: string) {}
  private add(params: unknown): FakeSession {
    const session = new FakeSession(params);
    this.sessions.push(session);
    return session;
  }
  subscribe(_method: string, params: unknown): IStreamSession {
    return this.add(params);
  }
  subscribeWithParamsProvider(
    _method: string,
    provider: (version: null) => unknown,
  ): IStreamSession {
    return this.add(provider(null));
  }
  /** As the shared session ends when its admission does: streams first. */
  retire(): void {
    this.closed = true;
    for (const session of this.sessions) session.end(CALLER);
    for (const listener of [...this.listeners]) listener();
  }
  close(): void {
    if (!this.closed) this.retire();
  }
  isClosed(): boolean {
    return this.closed;
  }
  getClosedReason(): null {
    return null;
  }
  onClosed(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  notifyBearerRotated(): void {}
  notifyCloudVerdictChanged(): void {}
  reconnectAll(): void {}
  isReady(): boolean {
    return !this.closed;
  }
  getMethodSupport(): "supported" {
    return "supported";
  }
  subscribeMethodSupport(): () => void {
    return () => undefined;
  }
  getMethodSchemaVersion(): null {
    return null;
  }
  subscribeAvailabilityRecovered(): () => void {
    return () => undefined;
  }
}

function follow() {
  const opened: FakeConnection[] = [];
  const open = (): FakeConnection => {
    const connection = new FakeConnection(`connection-${opened.length}`);
    opened.push(connection);
    return connection;
  };
  let standing: ConnectionStanding = "current";
  let mayOpen = true;
  let changed: () => void = () => undefined;
  const client = new FollowingStreamClient<HostStreamRpcRegistry>(
    {
      open: () => {
        if (!mayOpen) return null;
        standing = "current";
        return open();
      },
      standing: () => standing,
      subscribe: (listener) => {
        changed = listener;
        return () => {
          changed = () => undefined;
        };
      },
    },
    open(),
  );
  const params = { epicId: "epic-1" };
  const stream = client.subscribe("epic.subscribe", params);
  const statuses: string[] = [];
  const frames: string[] = [];
  stream.onStatusChange((status) => statuses.push(status));
  stream.onServerFrame((envelope) => frames.push(envelope.kind));
  return {
    client,
    stream,
    opened,
    statuses,
    frames,
    /** The directory reports `next`. */
    list: (next: ConnectionStanding) => {
      standing = next;
      mayOpen = true;
      changed();
    },
    /** It reports `next`, and lets nothing open yet. */
    listUnopened: (next: ConnectionStanding) => {
      standing = next;
      mayOpen = false;
      changed();
    },
    /** What the directory would answer now, before it says so. */
    know: (next: ConnectionStanding) => {
      standing = next;
    },
  };
}

describe("FollowingStreamClient", () => {
  it("opens an open stream again on the new connection and hears only that one", () => {
    const { stream, opened, statuses, frames, list } = follow();
    const old = opened[0].sessions[0];
    old.status?.("open", null, null, null);

    list("moved");

    expect(opened).toHaveLength(2);
    expect(opened[0].closed).toBe(true);
    const next = opened[1].sessions[0];
    expect(next.params).toEqual({ epicId: "epic-1" });
    next.status?.("open", null, null, null);
    old.frames?.(frame("late answer"), null);
    next.frames?.(frame("snapshot"), null);
    stream.sendClientFrame(frame("edit"), null);
    expect(statuses).toEqual(["open", "reconnecting", "open"]);
    expect(frames).toEqual(["snapshot"]);
    expect([old.sent, next.sent]).toEqual([[], ["edit"]]);
  });

  it("waits when the connection ends before the list shows why", async () => {
    const { client, opened, statuses, know, list } = follow();
    know("waiting");
    opened[0].retire();
    await Promise.resolve();
    expect(opened).toHaveLength(1);
    expect(statuses).toEqual(["reconnecting"]);

    list("moved");
    expect(opened).toHaveLength(2);
    expect(opened[1].sessions).toHaveLength(1);
    expect(client.isClosed()).toBe(false);
  });

  it("opens again when the list had changed before the connection ended", async () => {
    const { opened, statuses, know } = follow();
    know("moved");
    opened[0].retire();
    await Promise.resolve();
    expect(opened).toHaveLength(2);
    expect(opened[1].sessions).toHaveLength(1);
    expect(statuses).toEqual(["reconnecting"]);
  });

  it("leaves a computer that left the list, sends it nothing, and returns with it", () => {
    const { stream, opened, statuses, list } = follow();
    list("left");
    expect(opened[0].closed).toBe(true);
    stream.sendClientFrame(frame("edit"), null);
    expect(opened[0].sessions[0].sent).toEqual([]);
    expect(opened).toHaveLength(1);
    expect(statuses).toEqual(["reconnecting"]);

    list("moved");
    expect(opened).toHaveLength(2);
    expect(opened[1].sessions).toHaveLength(1);
  });

  it("gives up the old connection while the new one may not open yet", () => {
    const { opened, list, listUnopened } = follow();
    listUnopened("moved");
    expect(opened[0].closed).toBe(true);
    expect(opened).toHaveLength(1);
    list("moved");
    expect(opened).toHaveLength(2);
  });

  it("keeps an open connection while the directory cannot say", () => {
    const { opened, statuses, list } = follow();
    list("waiting");
    list("current");
    expect(opened).toHaveLength(1);
    expect(opened[0].closed).toBe(false);
    expect(statuses).toEqual([]);
  });

  it.each(["current", "gone"] as const)(
    "ends with a connection that closed while it was %s",
    (standing) => {
      const { client, opened, statuses, know } = follow();
      let closes = 0;
      client.onClosed(() => (closes += 1));
      know(standing);
      opened[0].retire();
      expect(client.isClosed()).toBe(true);
      expect(statuses).toEqual(["closed"]);
      expect(closes).toBe(1);
    },
  );

  it("leaves an open connection to its holder, who ends it, once it is to be replaced", () => {
    const { client, opened, statuses, list } = follow();
    list("gone");
    expect(opened[0].closed).toBe(false);
    expect(statuses).toEqual([]);
    client.close("replaced-by-its-holder");
    expect(opened.map(({ closed }) => closed)).toEqual([true]);
    expect(statuses).toEqual(["closed"]);
  });

  it("is told apart from every other client, also before its first connection", () => {
    const waiting = () =>
      new FollowingStreamClient<HostStreamRpcRegistry>(
        {
          open: () => null,
          standing: () => "waiting",
          subscribe: () => () => undefined,
        },
        null,
      );
    expect(waiting().instanceId).not.toBe(waiting().instanceId);
  });

  it("ends a waiting stream once its holder has to replace the client", () => {
    const { client, opened, statuses, know, list } = follow();
    know("waiting");
    opened[0].retire();
    list("gone");
    expect(client.isClosed()).toBe(true);
    expect(statuses).toEqual(["reconnecting", "closed"]);
    const late = client.subscribe("epic.subscribe", { epicId: "late" });
    const seen: string[] = [];
    late.onStatusChange((status) => seen.push(status));
    expect(seen).toEqual(["closed"]);
  });

  it("passes on a stream the computer ended, and does not open it again", () => {
    const { opened, statuses, list } = follow();
    opened[0].sessions[0].end({
      kind: "fatalError",
      details: {
        code: "NOT_FOUND",
        reason: "gone",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
      signInVerdict: null,
    });
    list("moved");
    expect(statuses).toEqual(["closed"]);
    expect(opened[1].sessions).toHaveLength(0);
  });

  it("does not open a stream again that was closed while it waited", () => {
    const { stream, opened, statuses, list } = follow();
    list("left");
    stream.close();
    list("moved");
    expect(statuses).toEqual(["reconnecting", "closed"]);
    expect(opened[1].sessions).toHaveLength(0);
  });

  it("opens a stream asked for while it waits on the next connection", () => {
    const { client, opened, list } = follow();
    list("left");
    let reads = 0;
    client.subscribeWithParamsProvider("epic.subscribe", () => {
      reads += 1;
      return { epicId: "epic-2" };
    });
    expect(reads).toBe(0);
    list("moved");
    expect(opened[1].sessions.map((session) => session.params)).toEqual([
      { epicId: "epic-1" },
      { epicId: "epic-2" },
    ]);
  });
});
