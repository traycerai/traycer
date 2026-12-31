import type { PluginListenerHandle } from "@capacitor/core";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import type {
  HostPageConnectionTarget,
  HostPageConnector,
  HostPageViewHandle,
} from "@traycer-clients/shared/platform/host-page-view";
import type {
  HostTunnel,
  HostTunnelHandlers,
  HostTunnelResetReason,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import {
  FakeTunnelStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { LOOPBACK_NOT_ADMITTED_CODE } from "@traycer/protocol/host/loopback-tunnel";
import { LOOPBACK_SESSION_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import { HostPageConnection } from "@traycer-clients/gui-app/src/lib/browser-view/open-on-phone/host-page-connector";
import { describe, expect, it, vi } from "vitest";
import {
  createHostPageViewBridge,
  type HostPageViewPluginSlice,
} from "../src/host-page-view";

const LINK_DROPPED: HostTunnelResetReason = { kind: "link-dropped" };
// Copy into this realm's Uint8Array. TextEncoder.encode returns the encoder's
// own constructor, and vitest treats a different constructor as unequal even
// when the bytes match.
const PAGE_BYTES = Uint8Array.from(new TextEncoder().encode("GET / HTTP/1.1"));

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolveWith: ((value: T) => void) | null = null;
  private rejectWith: ((error: Error) => void) | null = null;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolveWith = resolve;
      this.rejectWith = reject;
    });
  }

  resolve(value: T): void {
    const settle = this.resolveWith;
    if (settle === null) throw new Error("deferred resolve is not installed");
    this.resolveWith = null;
    this.rejectWith = null;
    settle(value);
  }

  reject(error: Error): void {
    const settle = this.rejectWith;
    if (settle === null) throw new Error("deferred reject is not installed");
    this.resolveWith = null;
    this.rejectWith = null;
    settle(error);
  }
}

type ViewOpenedListener = (event: {
  readonly viewId: string;
  readonly url: string;
}) => void;
type ConnectionListener = (event: {
  readonly connectionId: number;
  readonly viewId: string;
  readonly host: string;
  readonly port: number;
}) => void;
type DataListener = (event: {
  readonly connectionId: number;
  readonly data: string;
}) => void;
type RefListener = (event: { readonly connectionId: number }) => void;
type ConnectionClosedListener = (event: {
  readonly connectionId: number;
  readonly orderly: boolean;
}) => void;
type PluginListener =
  | ViewOpenedListener
  | ConnectionListener
  | DataListener
  | RefListener
  | ConnectionClosedListener;

function isViewOpened(
  eventName: string,
  listener: PluginListener,
): listener is ViewOpenedListener {
  return eventName === "viewOpened";
}

function isConnection(
  eventName: string,
  listener: PluginListener,
): listener is ConnectionListener {
  return eventName === "connection";
}

function isData(
  eventName: string,
  listener: PluginListener,
): listener is DataListener {
  return eventName === "data";
}

function isEnd(
  eventName: string,
  listener: PluginListener,
): listener is RefListener {
  return eventName === "end";
}

function isConnectionClosed(
  eventName: string,
  listener: PluginListener,
): listener is ConnectionClosedListener {
  return eventName === "connectionClosed";
}

class RecordingTunnel implements HostTunnel {
  private readonly resetGate = new Deferred<void>();
  readonly whenReset = this.resetGate.promise;
  readonly log: Array<
    | { readonly kind: "write"; readonly bytes: Uint8Array }
    | { readonly kind: "end" }
    | { readonly kind: "ack"; readonly frames: number }
    | { readonly kind: "reset" }
  > = [];
  acceptWrite = true;

  write(bytes: Uint8Array): boolean {
    this.log.push({ kind: "write", bytes });
    return this.acceptWrite;
  }

  end(): void {
    this.log.push({ kind: "end" });
  }

  ackConsumed(frames: number): void {
    this.log.push({ kind: "ack", frames });
  }

  reset(): void {
    this.log.push({ kind: "reset" });
    this.resetGate.resolve(undefined);
  }
}

class FakeHostPagePlugin implements HostPageViewPluginSlice {
  supported = true;
  localhostSubdomains = true;
  readonly listenerAdds: string[] = [];
  readonly opens: string[] = [];
  readonly accepts: number[] = [];
  readonly refuses: number[] = [];
  readonly writes: Array<{
    readonly connectionId: number;
    readonly data: string;
  }> = [];
  readonly consumedCalls: Array<{
    readonly connectionId: number;
    readonly slices: number;
  }> = [];
  readonly ends: number[] = [];
  readonly closes: number[] = [];
  readonly requestedCloses: Array<string | null> = [];
  /** The promise returned by the next `write`, so a test can settle it. */
  nextWrite: Deferred<void> | null = null;
  /** The promise returned by the next targeted close, so a test can reject it. */
  nextClose: Deferred<void> | null = null;
  /** The next socket refusal, so tests can await the reset outcome. */
  nextRefusal: Deferred<void> | null = null;
  rejectWrites = false;
  /** When set, `addListener` stays pending until the test resolves it. */
  listenerGate: Deferred<PluginListenerHandle> | null = null;
  rejectListenerOnce: string | null = null;

  private viewOpenedListener: ViewOpenedListener | null = null;
  private connectionListener: ConnectionListener | null = null;
  private dataListener: DataListener | null = null;
  private endListener: RefListener | null = null;
  private connectionClosedListener: ConnectionClosedListener | null = null;
  private readonly openGates: Array<Deferred<FakeOpenResult>> = [];
  private readonly openDismissals: Deferred<void>[] = [];
  private readonly openWaiters = new Map<number, Deferred<void>>();

  capabilities(): Promise<{
    readonly supported: boolean;
    readonly localhostSubdomains: boolean;
  }> {
    return Promise.resolve({
      supported: this.supported,
      localhostSubdomains: this.localhostSubdomains,
    });
  }

  open(options: { readonly url: string }): Promise<FakeOpenResult> {
    this.opens.push(options.url);
    this.openWaiters.get(this.opens.length)?.resolve(undefined);
    this.openWaiters.delete(this.opens.length);
    const gate = new Deferred<FakeOpenResult>();
    this.openGates.push(gate);
    this.openDismissals.push(new Deferred<void>());
    return gate.promise;
  }

  rejectOpen(error: Error): void {
    const gate = this.openGates.shift();
    if (gate === undefined) throw new Error("no host page open is waiting");
    gate.reject(error);
    const dismissal = this.openDismissals.shift();
    if (dismissal === undefined)
      throw new Error("no host page dismissal is waiting");
    dismissal.resolve(undefined);
  }

  whenDismissed(count: number): Promise<void> {
    const gate = this.openDismissals[count - 1];
    if (gate === undefined)
      throw new Error("no host page dismissal is waiting");
    return gate.promise;
  }

  whenOpenCount(count: number): Promise<void> {
    if (this.opens.length >= count) return Promise.resolve();
    const existing = this.openWaiters.get(count);
    if (existing !== undefined) return existing.promise;
    const gate = new Deferred<void>();
    this.openWaiters.set(count, gate);
    return gate.promise;
  }

  accept(options: { readonly connectionId: number }): Promise<void> {
    this.accepts.push(options.connectionId);
    return Promise.resolve();
  }

  refuse(options: { readonly connectionId: number }): Promise<void> {
    this.refuses.push(options.connectionId);
    this.nextRefusal?.resolve(undefined);
    this.nextRefusal = null;
    return Promise.resolve();
  }

  write(options: {
    readonly connectionId: number;
    readonly data: string;
  }): Promise<void> {
    this.writes.push({
      connectionId: options.connectionId,
      data: options.data,
    });
    if (this.rejectWrites)
      return Promise.reject(new Error("the page write failed"));
    const gate = this.nextWrite;
    if (gate !== null) {
      this.nextWrite = null;
      return gate.promise;
    }
    return Promise.resolve();
  }

  consumed(options: {
    readonly connectionId: number;
    readonly slices: number;
  }): Promise<void> {
    this.consumedCalls.push({
      connectionId: options.connectionId,
      slices: options.slices,
    });
    return Promise.resolve();
  }

  end(options: { readonly connectionId: number }): Promise<void> {
    this.ends.push(options.connectionId);
    return Promise.resolve();
  }

  close(options: { readonly viewId: string } | undefined): Promise<void> {
    this.closes.push(1);
    this.requestedCloses.push(options?.viewId ?? null);
    const gate = this.nextClose;
    if (gate !== null) {
      this.nextClose = null;
      void gate.promise.catch(() => undefined);
      return gate.promise;
    }
    return Promise.resolve();
  }

  addListener(
    eventName: "viewOpened",
    listener: ViewOpenedListener,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "connection",
    listener: ConnectionListener,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "data",
    listener: DataListener,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "end",
    listener: RefListener,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "connectionClosed",
    listener: ConnectionClosedListener,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName:
      | "viewOpened"
      | "connection"
      | "data"
      | "end"
      | "connectionClosed",
    listener: PluginListener,
  ): Promise<PluginListenerHandle> {
    this.listenerAdds.push(eventName);
    if (isViewOpened(eventName, listener)) this.viewOpenedListener = listener;
    else if (isConnection(eventName, listener))
      this.connectionListener = listener;
    else if (isData(eventName, listener)) this.dataListener = listener;
    else if (isEnd(eventName, listener)) this.endListener = listener;
    else if (isConnectionClosed(eventName, listener)) {
      this.connectionClosedListener = listener;
    } else {
      throw new Error(`unexpected HostPageView listener ${eventName}`);
    }
    if (this.rejectListenerOnce === eventName) {
      this.rejectListenerOnce = null;
      return Promise.reject(new Error(`registration failed for ${eventName}`));
    }
    const gate = this.listenerGate;
    if (gate !== null) return gate.promise;
    return Promise.resolve({ remove: async () => undefined });
  }

  emitViewOpened(viewId: string, url: string): void {
    const listener = this.viewOpenedListener;
    if (listener === null)
      throw new Error("viewOpened listener is not registered");
    listener({ viewId, url });
  }

  emitConnection(event: {
    readonly connectionId: number;
    readonly viewId: string;
    readonly host: string;
    readonly port: number;
  }): void {
    const listener = this.connectionListener;
    if (listener === null)
      throw new Error("connection listener is not registered");
    listener(event);
  }

  emitData(connectionId: number, data: string): void {
    const listener = this.dataListener;
    if (listener === null) throw new Error("data listener is not registered");
    listener({ connectionId, data });
  }

  emitEnd(connectionId: number): void {
    const listener = this.endListener;
    if (listener === null) throw new Error("end listener is not registered");
    listener({ connectionId });
  }

  emitConnectionClosed(event: {
    readonly connectionId: number;
    readonly orderly: boolean;
  }): void {
    const listener = this.connectionClosedListener;
    if (listener === null) {
      throw new Error("connectionClosed listener is not registered");
    }
    listener(event);
  }

  finishOpen(viewId: string, reason: string): void {
    this.finishOpenResult({ viewId, reason });
  }

  finishFirstLoadFailure(viewId: string): void {
    this.finishOpenResult({ viewId, reason: "failed", firstLoadFailed: true });
  }

  finishHostClose(viewId: string): void {
    this.finishOpenResult({ viewId, reason: "closed", closedByRequest: true });
  }

  finishMismatchedHostClose(): void {
    this.finishOpenResult({
      viewId: "other-view",
      reason: "closed",
      closedByRequest: true,
    });
  }

  private finishOpenResult(result: FakeOpenResult): void {
    const gate = this.openGates.shift();
    if (gate === undefined) throw new Error("no host page open is waiting");
    gate.resolve(result);
    const dismissal = this.openDismissals.shift();
    if (dismissal === undefined)
      throw new Error("no host page dismissal is waiting");
    dismissal.resolve(undefined);
  }
}

interface FakeOpenResult {
  readonly viewId: string;
  readonly reason: string;
  readonly firstLoadFailed?: boolean;
  readonly closedByRequest?: boolean;
}

async function untilOpened(
  plugin: FakeHostPagePlugin,
  count: number,
): Promise<void> {
  await plugin.whenOpenCount(count);
  expect(plugin.opens).toHaveLength(count);
}

/** Resolves the connector's tunnel and waits until production has attached it. */
async function settleAttach(
  gate: Deferred<HostTunnel>,
  tunnel: HostTunnel,
): Promise<void> {
  gate.resolve(tunnel);
  await gate.promise;
}

function requireHandlers(
  handlers: HostTunnelHandlers | null,
): HostTunnelHandlers {
  if (handlers === null)
    throw new Error("the connection handler was not captured");
  return handlers;
}

function requireView(view: HostPageViewHandle | null): HostPageViewHandle {
  if (view === null) throw new Error("the view handle was not captured");
  return view;
}

function pendingTunnel(): Promise<HostTunnel> {
  return new Promise<HostTunnel>(() => undefined);
}

/** A connection whose first opened stream is `opened`, for the host to refuse. */
function connectionWithStream(): {
  readonly connection: HostPageConnection;
  readonly opened: Deferred<FakeStreamSession>;
} {
  const { connection, opened } = connectionWithStreams(1);
  return { connection, opened: opened[0] };
}

function connectionWithStreams(count: number): {
  readonly connection: HostPageConnection;
  readonly opened: readonly Deferred<FakeStreamSession>[];
} {
  const client = new FakeTunnelStreamClient(true);
  const opened = Array.from(
    { length: count },
    () => new Deferred<FakeStreamSession>(),
  );
  let next = 0;
  const connection = new HostPageConnection({
    openStream: (request) => {
      const session = client.subscribe(
        LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        request,
      );
      const gate = opened[next];
      next += 1;
      if (gate === undefined) throw new Error("unexpected tunnel stream");
      gate.resolve(session);
      return session;
    },
  });
  return { connection, opened };
}

/**
 * Hands the connector the bridge's real handle, and records what that handle
 * answered. The connector's refusal follows this answer.
 */
function connectRecording(
  connection: HostPageConnection,
  answers: boolean[],
): HostPageConnector {
  return (target, handlers, view) => {
    const recording: HostPageViewHandle = {
      close: () => {
        const asked = view.close();
        answers.push(asked);
        return asked;
      },
    };
    return connection.connect(target, handlers, recording);
  };
}

describe("createHostPageViewBridge", () => {
  it("returns the device's loopback support, and null when the view is unsupported", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);

    plugin.supported = false;
    plugin.localhostSubdomains = true;
    await expect(bridge.support()).resolves.toBeNull();

    plugin.supported = true;
    plugin.localhostSubdomains = false;
    await expect(bridge.support()).resolves.toEqual({
      localhostSubdomains: false,
    });
    plugin.localhostSubdomains = true;
    await expect(bridge.support()).resolves.toEqual({
      localhostSubdomains: true,
    });
  });

  it("registers the native listeners once across several opens", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const pending: HostPageConnector = () =>
      new Promise<HostTunnel>(() => undefined);

    const first = bridge.open("http://localhost:5173/a", pending);
    const second = bridge.open("http://localhost:5173/b", pending);
    await untilOpened(plugin, 2);

    expect(plugin.listenerAdds).toEqual([
      "viewOpened",
      "connection",
      "data",
      "end",
      "connectionClosed",
    ]);
    expect(plugin.opens).toEqual([
      "http://localhost:5173/a",
      "http://localhost:5173/b",
    ]);
    void first;
    void second;
  });

  it("refuses a connection for a view it does not know", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let connects = 0;
    const connect: HostPageConnector = () => {
      connects += 1;
      return new Promise<HostTunnel>(() => undefined);
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 4,
      viewId: "view-missing",
      host: "localhost",
      port: 5173,
    });

    expect(plugin.refuses).toEqual([4]);
    expect(connects).toBe(0);
    void opened;
  });

  it("connects with the page's host and port, and accepts when the tunnel opens", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    let target: HostPageConnectionTarget | null = null;
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (nextTarget, nextHandlers) => {
      target = nextTarget;
      handlers = nextHandlers;
      return gate.promise;
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 8,
      viewId: "view-1",
      host: "app.localhost",
      port: 5173,
    });

    expect(target).toEqual({ host: "app.localhost", port: 5173 });
    requireHandlers(handlers).onOpen();
    expect(plugin.accepts).toEqual([8]);
    void opened;
  });

  it("refuses the connection when connect rejects", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const connect: HostPageConnector = () => gate.promise;

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 3,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    gate.reject(new Error("the host refused"));
    await expect(gate.promise).rejects.toThrow("the host refused");

    expect(plugin.refuses).toEqual([3]);
    expect(plugin.accepts).toEqual([]);
    void opened;
  });

  it("refuses resets before and after the ack, and ignores one the page already closed", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const handlers: HostTunnelHandlers[] = [];
    const connect: HostPageConnector = (_target, nextHandlers, _view) => {
      handlers.push(nextHandlers);
      return pendingTunnel();
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 5,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const beforeAck = requireHandlers(handlers[0] ?? null);
    beforeAck.onReset(LINK_DROPPED);
    expect(plugin.refuses).toEqual([5]);
    plugin.emitConnectionClosed({ connectionId: 5, orderly: false });

    plugin.emitConnection({
      connectionId: 6,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const afterAck = requireHandlers(handlers[1] ?? null);
    afterAck.onOpen();
    afterAck.onReset(LINK_DROPPED);
    expect(plugin.accepts).toEqual([6]);
    expect(plugin.refuses).toEqual([5, 6]);

    plugin.emitConnectionClosed({ connectionId: 6, orderly: false });
    afterAck.onReset(LINK_DROPPED);
    expect(plugin.refuses).toEqual([5, 6]);
    void opened;
  });

  it("flushes page bytes and the end, in order, when the tunnel attaches", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    const connect: HostPageConnector = () => gate.promise;

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.emitData(2, encodeBase64(PAGE_BYTES));
    plugin.emitEnd(2);
    expect(tunnel.log).toEqual([]);

    await settleAttach(gate, tunnel);

    expect(tunnel.log).toEqual([
      { kind: "write", bytes: PAGE_BYTES },
      { kind: "end" },
    ]);
    void opened;
  });

  it("acknowledges a taken page slice and the held count once the tunnel drains", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 6,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await settleAttach(gate, tunnel);

    plugin.emitData(6, encodeBase64(new TextEncoder().encode("B")));
    expect(plugin.consumedCalls).toEqual([{ connectionId: 6, slices: 1 }]);

    tunnel.acceptWrite = false;
    plugin.emitData(6, encodeBase64(new TextEncoder().encode("C")));
    plugin.emitData(6, encodeBase64(new TextEncoder().encode("D")));
    expect(plugin.consumedCalls).toEqual([{ connectionId: 6, slices: 1 }]);

    requireHandlers(handlers).onDrain();
    expect(plugin.consumedCalls).toEqual([
      { connectionId: 6, slices: 1 },
      { connectionId: 6, slices: 2 },
    ]);
    void opened;
  });

  it("writes host bytes as base64 and acknowledges one slice when native accepts them", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    const write = new Deferred<void>();
    plugin.nextWrite = write;
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 9,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await settleAttach(gate, tunnel);
    requireHandlers(handlers).onData(PAGE_BYTES);

    expect(plugin.writes).toEqual([
      { connectionId: 9, data: encodeBase64(PAGE_BYTES) },
    ]);
    expect(tunnel.log).toEqual([]);
    write.resolve(undefined);
    await write.promise;
    expect(tunnel.log).toEqual([{ kind: "ack", frames: 1 }]);
    void opened;
  });

  it("owes host acknowledgements that resolve before the tunnel exists, then flushes the count", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    const firstWrite = new Deferred<void>();
    const secondWrite = new Deferred<void>();
    plugin.nextWrite = firstWrite;
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 11,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const captured = requireHandlers(handlers);
    captured.onData(new TextEncoder().encode("one"));
    plugin.nextWrite = secondWrite;
    captured.onData(new TextEncoder().encode("two"));
    firstWrite.resolve(undefined);
    secondWrite.resolve(undefined);
    await firstWrite.promise;
    await secondWrite.promise;

    await settleAttach(gate, tunnel);
    expect(tunnel.log).toEqual([{ kind: "ack", frames: 2 }]);
    void opened;
  });

  it("resets the tunnel when native rejects a host write", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    plugin.rejectWrites = true;
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 12,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await settleAttach(gate, tunnel);
    requireHandlers(handlers).onData(PAGE_BYTES);
    await tunnel.whenReset;
    expect(tunnel.log).toEqual([{ kind: "reset" }]);
    void opened;
  });

  it("resets the tunnel when the page closes the connection", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    const connect: HostPageConnector = () => gate.promise;

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 13,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await settleAttach(gate, tunnel);
    plugin.emitConnectionClosed({ connectionId: 13, orderly: false });

    expect(tunnel.log).toEqual([{ kind: "reset" }]);
    void opened;
  });

  it("resets a tunnel that attaches after the page already closed the connection", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    const connect: HostPageConnector = () => gate.promise;

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 14,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.emitConnectionClosed({ connectionId: 14, orderly: false });
    await settleAttach(gate, tunnel);

    expect(tunnel.log).toEqual([{ kind: "reset" }]);
    void opened;
  });

  it("does not reset a tunnel on orderly close while the final page data drains", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const trace: string[] = [];
    const dismissed = bridge
      .open("http://localhost:5173/", connect)
      .then((result) => {
        trace.push("open-settled");
        return result;
      });
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 15,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await settleAttach(gate, tunnel);

    tunnel.acceptWrite = false;
    plugin.emitData(15, encodeBase64(PAGE_BYTES));
    expect(plugin.consumedCalls).toEqual([]);
    plugin.emitEnd(15);
    const orderlyClose = { connectionId: 15, orderly: true };
    const nativeDismissed = plugin.whenDismissed(1);
    plugin.emitConnectionClosed(orderlyClose);
    plugin.finishOpen("view-1", "ended");
    await nativeDismissed;
    trace.push("native-dismissed");

    // A later native open is an observable checkpoint that the dismissed
    // view's completion is independent of the tunnel's eventual drain.
    const nextOpen = bridge.open("http://localhost:5173/next", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 2);
    expect(trace).toEqual(["native-dismissed", "open-settled"]);

    expect(tunnel.log).toEqual([
      { kind: "write", bytes: PAGE_BYTES },
      { kind: "end" },
    ]);

    const streamHandlers = requireHandlers(handlers);
    streamHandlers.onDrain();
    streamHandlers.onFinished();
    trace.push("host-finished");
    plugin.finishOpen("view-2", "ended");
    await expect(nextOpen).resolves.toBe("ended");
    await expect(dismissed).resolves.toBe("ended");
    expect(trace).toEqual([
      "native-dismissed",
      "open-settled",
      "host-finished",
    ]);
    expect(tunnel.log).toEqual([
      { kind: "write", bytes: PAGE_BYTES },
      { kind: "end" },
    ]);
  });

  it("settles an orderly drain when the host resets the tunnel", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 17,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await settleAttach(gate, tunnel);

    plugin.emitEnd(17);
    const orderlyClose = { connectionId: 17, orderly: true };
    plugin.emitConnectionClosed(orderlyClose);
    const nativeDismissed = plugin.whenDismissed(1);
    plugin.finishOpen("view-1", "ended");
    await nativeDismissed;

    requireHandlers(handlers).onReset(LINK_DROPPED);
    await expect(opened).resolves.toBe("ended");
    expect(tunnel.log).toEqual([{ kind: "end" }]);
  });

  it("flushes buffered page data and end when orderly close precedes connector attach", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gate = new Deferred<HostTunnel>();
    const tunnel = new RecordingTunnel();
    let handlers: HostTunnelHandlers | null = null;
    const connect: HostPageConnector = (_target, nextHandlers) => {
      handlers = nextHandlers;
      return gate.promise;
    };

    const dismissed = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 16,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.emitData(16, encodeBase64(PAGE_BYTES));
    plugin.emitEnd(16);
    const orderlyClose = { connectionId: 16, orderly: true };
    plugin.emitConnectionClosed(orderlyClose);
    plugin.finishOpen("view-1", "ended");

    await settleAttach(gate, tunnel);
    requireHandlers(handlers).onFinished();
    await expect(dismissed).resolves.toBe("ended");

    expect(tunnel.log).toEqual([
      { kind: "write", bytes: PAGE_BYTES },
      { kind: "end" },
    ]);
  });

  it("returns the native close reason, maps an unknown one to ended, and resets every connection", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const gates = [new Deferred<HostTunnel>(), new Deferred<HostTunnel>()];
    const tunnels = [new RecordingTunnel(), new RecordingTunnel()];
    let connection = 0;
    const connect: HostPageConnector = () => {
      const gate = gates[connection];
      connection += 1;
      if (gate === undefined) throw new Error("unexpected third connection");
      return gate.promise;
    };

    const dismissed = bridge.open("http://localhost:5173/one", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-1",
      host: "localhost",
      port: 4173,
    });
    const first = gates[0];
    const second = gates[1];
    const firstTunnel = tunnels[0];
    const secondTunnel = tunnels[1];
    if (
      first === undefined ||
      second === undefined ||
      firstTunnel === undefined ||
      secondTunnel === undefined
    ) {
      throw new Error("the two connection gates were not installed");
    }
    await settleAttach(first, firstTunnel);
    await settleAttach(second, secondTunnel);
    plugin.finishOpen("view-1", "dismissed");

    await expect(dismissed).resolves.toBe("dismissed");
    expect(firstTunnel.log).toEqual([{ kind: "reset" }]);
    expect(secondTunnel.log).toEqual([{ kind: "reset" }]);

    const ended = bridge.open("http://localhost:5173/two", connect);
    await untilOpened(plugin, 2);
    plugin.finishOpen("view-2", "nope");
    await expect(ended).resolves.toBe("ended");

    const failed = bridge.open("http://localhost:5173/three", connect);
    await untilOpened(plugin, 3);
    plugin.finishOpen("view-3", "failed");
    await expect(failed).resolves.toBe("failed");
  });

  it("preserves the native first main-document load failure as its own close result", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const failed = bridge.open(
      "http://localhost:5173/",
      () => new Promise<HostTunnel>(() => undefined),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.finishFirstLoadFailure("view-1");

    await expect(failed).resolves.toBe("first-load-failed");
  });

  it("suppresses a first-load failure when a replacement open has already superseded it", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const first = bridge.open("http://localhost:5173/first", () =>
      pendingTunnel(),
    );
    const replacement = bridge.open("http://localhost:5173/second", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 2);
    plugin.finishFirstLoadFailure("view-1");

    await expect(first).resolves.toBe("ended");
    plugin.finishOpen("view-2", "ended");
    await expect(replacement).resolves.toBe("ended");
  });

  it("retries only a listener whose registration rejected while an open was replaced", async () => {
    const plugin = new FakeHostPagePlugin();
    plugin.rejectListenerOnce = "connection";
    const bridge = createHostPageViewBridge(plugin);
    const first = bridge.open("http://localhost:5173/first", () =>
      pendingTunnel(),
    );
    const replacement = bridge.open("http://localhost:5173/second", () =>
      pendingTunnel(),
    );

    await expect(first).resolves.toBe("ended");
    await expect(replacement).rejects.toThrow(
      "registration failed for connection",
    );
    const retry = bridge.open("http://localhost:5173/retry", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 1);
    expect(plugin.listenerAdds).toHaveLength(6);
    expect(
      plugin.listenerAdds.filter((name) => name === "connection"),
    ).toHaveLength(2);
    plugin.emitViewOpened("view-retry", "http://localhost:5173/retry");
    plugin.finishOpen("view-retry", "ended");
    await expect(retry).resolves.toBe("ended");
  });

  it("suppresses a rejected native open after a replacement starts", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const first = bridge.open("http://localhost:5173/first", () =>
      pendingTunnel(),
    );
    const replacement = bridge.open("http://localhost:5173/second", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 2);
    plugin.rejectOpen(new Error("replaced native open rejected"));

    await expect(first).resolves.toBe("ended");
    plugin.finishOpen("view-2", "ended");
    await expect(replacement).resolves.toBe("ended");
  });

  it("routes each viewOpened event to the open that is still waiting, in call order", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const seen: string[][] = [[], []];
    const connectors: HostPageConnector[] = [
      (target) => {
        const first = seen[0];
        if (first === undefined) throw new Error("missing first connector log");
        first.push(target.host);
        return new Promise<HostTunnel>(() => undefined);
      },
      (target) => {
        const second = seen[1];
        if (second === undefined)
          throw new Error("missing second connector log");
        second.push(target.host);
        return new Promise<HostTunnel>(() => undefined);
      },
    ];
    const firstConnector = connectors[0];
    const secondConnector = connectors[1];
    if (firstConnector === undefined || secondConnector === undefined) {
      throw new Error("the two connectors were not installed");
    }

    const first = bridge.open("http://localhost:5173/first", firstConnector);
    const second = bridge.open("http://localhost:5173/second", secondConnector);
    await untilOpened(plugin, 2);
    plugin.emitViewOpened("view-a", "http://localhost:5173/first");
    plugin.emitViewOpened("view-b", "http://localhost:5173/second");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-a",
      host: "first.localhost",
      port: 5173,
    });
    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-b",
      host: "second.localhost",
      port: 4173,
    });

    expect(seen).toEqual([["first.localhost"], ["second.localhost"]]);
    void first;
    void second;
  });

  it("rewrites only the loaded origin back to the page's own host", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const seen: HostPageConnectionTarget[] = [];
    const connect: HostPageConnector = (target) => {
      seen.push(target);
      return new Promise<HostTunnel>(() => undefined);
    };
    const loadedOrigin: HostPageConnectionTarget = {
      host: "127.0.0.1",
      port: 5173,
    };
    const otherOrigin: HostPageConnectionTarget = {
      host: "localhost",
      port: 3000,
    };

    const opened = bridge.open("http://127.0.0.1:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-1",
      host: "localhost",
      port: 3000,
    });

    expect(seen).toEqual([loadedOrigin, otherOrigin]);
    void opened;
  });

  it("hands native every spelling of an unspecified host the way the gate read it", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const seen: HostPageConnectionTarget[] = [];
    const connect: HostPageConnector = (target) => {
      seen.push(target);
      return new Promise<HostTunnel>(() => undefined);
    };

    const ipv6 = bridge.open("http://[0:0:0:0:0:0:0:0]:5173/app", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/app");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const ipv4 = bridge.open("http://0:8000/", connect);
    await untilOpened(plugin, 2);

    expect(plugin.opens).toEqual([
      "http://[::]:5173/app",
      "http://0.0.0.0:8000/",
    ]);
    expect(seen).toEqual([{ host: "[::]", port: 5173 }]);
    void ipv6;
    void ipv4;
  });

  it("rewrites the loaded origin of an IPv6 page back to the bracketed page host", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const seen: HostPageConnectionTarget[] = [];
    const connect: HostPageConnector = (target) => {
      seen.push(target);
      return new Promise<HostTunnel>(() => undefined);
    };
    const pageOrigin: HostPageConnectionTarget = { host: "[::1]", port: 5173 };

    const opened = bridge.open("http://[::1]:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });

    expect(seen).toEqual([pageOrigin]);
    void opened;
  });

  it("passes every connection host through when the view loads the opened url", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const seen: HostPageConnectionTarget[] = [];
    const connect: HostPageConnector = (target) => {
      seen.push(target);
      return new Promise<HostTunnel>(() => undefined);
    };
    const namedLocalhost: HostPageConnectionTarget = {
      host: "localhost",
      port: 5173,
    };
    const namedLoopback: HostPageConnectionTarget = {
      host: "127.0.0.1",
      port: 3000,
    };

    const opened = bridge.open("http://127.0.0.1:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://127.0.0.1:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-1",
      host: "127.0.0.1",
      port: 3000,
    });

    expect(seen).toEqual([namedLocalhost, namedLoopback]);
    void opened;
  });

  it("closes the current view from its handle, and not one that is waiting or replaced", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let captured: HostPageViewHandle | null = null;
    const connect: HostPageConnector = (_target, _handlers, view) => {
      captured = view;
      return pendingTunnel();
    };
    const waitingConnect: HostPageConnector = () => pendingTunnel();

    const current = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const handle = requireView(captured);

    expect(handle.close()).toBe(true);
    expect(plugin.closes).toEqual([1]);

    const waiting = bridge.open("http://localhost:5173/next", waitingConnect);
    await untilOpened(plugin, 2);
    expect(handle.close()).toBe(false);
    expect(plugin.closes).toEqual([1]);

    plugin.finishOpen("view-1", "dismissed");
    await expect(current).resolves.toBe("dismissed");
    plugin.emitViewOpened("view-2", "http://localhost:5173/next");
    expect(handle.close()).toBe(false);
    expect(plugin.closes).toEqual([1]);
    void waiting;
  });

  it("does not close a view whose open already resolved", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let captured: HostPageViewHandle | null = null;
    const connect: HostPageConnector = (_target, _handlers, view) => {
      captured = view;
      return pendingTunnel();
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    plugin.finishOpen("view-1", "dismissed");
    await expect(opened).resolves.toBe("dismissed");

    expect(requireView(captured).close()).toBe(false);
    expect(plugin.closes).toEqual([]);
  });

  it("does not close a view that is still open once a later view has started", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let captured: HostPageViewHandle | null = null;
    const connect: HostPageConnector = (_target, _handlers, view) => {
      captured = view;
      return pendingTunnel();
    };

    const first = bridge.open("http://localhost:5173/a", connect);
    const second = bridge.open("http://localhost:5173/b", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 2);
    plugin.emitViewOpened("view-1", "http://localhost:5173/a");
    plugin.emitViewOpened("view-2", "http://localhost:5173/b");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });

    expect(requireView(captured).close()).toBe(false);
    expect(plugin.closes).toEqual([]);
    void first;
    void second;
  });

  it("does not close again from the handle after sign-out already closed the view", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let captured: HostPageViewHandle | null = null;
    const connect: HostPageConnector = (_target, _handlers, view) => {
      captured = view;
      return pendingTunnel();
    };

    const opened = bridge.open("http://localhost:5173/", connect);
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    await bridge.close();

    expect(requireView(captured).close()).toBe(false);
    expect(plugin.closes).toEqual([1]);
    void opened;
  });

  it("resolves closed without opening when close wins listener registration", async () => {
    const plugin = new FakeHostPagePlugin();
    const gate = new Deferred<PluginListenerHandle>();
    plugin.listenerGate = gate;
    const bridge = createHostPageViewBridge(plugin);
    const connect: HostPageConnector = () => pendingTunnel();

    const opened = bridge.open("http://localhost:5173/", connect);
    expect(plugin.listenerAdds).toHaveLength(5);
    const closed = bridge.close();
    gate.resolve({ remove: () => Promise.resolve() });

    await expect(opened).resolves.toBe("closed");
    await closed;
    expect(plugin.opens).toEqual([]);
  });

  it("drops an open native already closed, so the next viewOpened reaches the next connector", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let firstConnects = 0;
    let secondTarget: HostPageConnectionTarget | null = null;
    const firstConnect: HostPageConnector = () => {
      firstConnects += 1;
      return pendingTunnel();
    };
    const secondConnect: HostPageConnector = (target) => {
      secondTarget = target;
      return pendingTunnel();
    };

    const superseded = bridge.open("http://localhost:5173/a", firstConnect);
    await untilOpened(plugin, 1);
    plugin.finishOpen("", "closed");
    await expect(superseded).resolves.toBe("closed");

    const later = bridge.open("http://localhost:5173/b", secondConnect);
    await untilOpened(plugin, 2);
    plugin.emitViewOpened("view-2", "http://localhost:5173/b");
    plugin.emitConnection({
      connectionId: 3,
      viewId: "view-2",
      host: "localhost",
      port: 5173,
    });

    expect(firstConnects).toBe(0);
    expect(secondTarget).toEqual({ host: "localhost", port: 5173 });
    void later;
  });

  it("routes a later viewOpened to the open that is still waiting when an earlier open was closed before it started", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    let firstConnects = 0;
    let secondTarget: HostPageConnectionTarget | null = null;
    const firstConnect: HostPageConnector = () => {
      firstConnects += 1;
      return pendingTunnel();
    };
    const secondConnect: HostPageConnector = (target) => {
      secondTarget = target;
      return pendingTunnel();
    };

    const superseded = bridge.open("http://localhost:5173/a", firstConnect);
    const later = bridge.open("http://localhost:5173/b", secondConnect);
    await untilOpened(plugin, 2);
    plugin.finishOpen("", "closed");
    await expect(superseded).resolves.toBe("closed");
    plugin.emitViewOpened("view-2", "http://localhost:5173/b");
    plugin.emitConnection({
      connectionId: 3,
      viewId: "view-2",
      host: "localhost",
      port: 5173,
    });

    expect(firstConnects).toBe(0);
    expect(secondTarget).toEqual({ host: "localhost", port: 5173 });
    void later;
  });

  it("does not count a not-admitted reset as a host refusal after another open replaced the view", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: stream } = connectionWithStream();
    const answers: boolean[] = [];

    const first = bridge.open(
      "http://localhost:5173/a",
      connectRecording(connection, answers),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/a");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const second = bridge.open("http://localhost:5173/b", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 2);
    (await stream.promise).emitFatalWithCode(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );

    expect(answers).toEqual([false]);
    expect(connection.refusedByHost).toBe(false);
    expect(plugin.closes).toEqual([]);
    plugin.finishOpen("view-1", "closed");
    await expect(first).resolves.toBe("closed");
    void second;
  });

  it("does not count a not-admitted reset as a host refusal after sign-out closed the view", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: stream } = connectionWithStream();
    const answers: boolean[] = [];

    const opened = bridge.open(
      "http://localhost:5173/",
      connectRecording(connection, answers),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const session = await stream.promise;
    await bridge.close();
    session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");

    expect(answers).toEqual([false]);
    expect(connection.refusedByHost).toBe(false);
    expect(plugin.closes).toEqual([1]);
    plugin.finishOpen("view-1", "closed");
    await expect(opened).resolves.toBe("closed");
  });

  it("suppresses an accepted refusal when sign-out supersedes the pending native close result", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: stream } = connectionWithStream();
    const opened = bridge.open(
      "http://localhost:5173/",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const session = await stream.promise;
    session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    expect(connection.refusedByHost).toBe(true);

    await bridge.close();
    expect(plugin.requestedCloses).toEqual(["view-1", null]);
    plugin.finishHostClose("view-1");
    await expect(opened).resolves.toBe("ended");
  });

  it("refuses only live sockets when a targeted close rejects after replacement", async () => {
    const plugin = new FakeHostPagePlugin();
    const closeGate = new Deferred<void>();
    plugin.nextClose = closeGate;
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: sessions } = connectionWithStreams(3);
    const first = bridge.open(
      "http://localhost:5173/first",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/first");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const refused = await sessions[0].promise;
    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const secondRefused = await sessions[1].promise;
    refused.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    secondRefused.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    expect(plugin.requestedCloses).toEqual(["view-1"]);
    expect(plugin.refuses).toEqual([]);
    plugin.emitConnectionClosed({ connectionId: 2, orderly: false });

    const replacement = bridge.open(
      "http://localhost:5173/replacement",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 2);
    plugin.emitViewOpened("view-2", "http://localhost:5173/replacement");
    plugin.emitConnection({
      connectionId: 3,
      viewId: "view-2",
      host: "localhost",
      port: 5173,
    });
    await sessions[2].promise;

    closeGate.reject(new Error("native targeted close was not dispatched"));
    await closeGate.promise.catch(() => undefined);
    expect(plugin.refuses).toEqual([1]);
    plugin.finishHostClose("view-1");
    await expect(first).resolves.toBe("ended");
    expect(plugin.refuses).toEqual([1]);

    plugin.finishOpen("view-2", "dismissed");
    await expect(replacement).resolves.toBe("dismissed");
  });

  it("does not confirm a refusal when its targeted close rejects without replacement", async () => {
    const plugin = new FakeHostPagePlugin();
    const closeGate = new Deferred<void>();
    plugin.nextClose = closeGate;
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: stream } = connectionWithStream();
    const opened = bridge.open(
      "http://localhost:5173/",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const session = await stream.promise;
    session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    expect(plugin.requestedCloses).toEqual(["view-1"]);

    closeGate.reject(new Error("native targeted close was not dispatched"));
    await closeGate.promise.catch(() => undefined);
    plugin.finishHostClose("view-1");
    await expect(opened).resolves.toBe("ended");
    expect(plugin.refuses).toEqual([1]);
  });

  it("retries a rejected targeted close only after a fresh refusal on the open view", async () => {
    const plugin = new FakeHostPagePlugin();
    const failedClose = new Deferred<void>();
    const firstReset = new Deferred<void>();
    plugin.nextClose = failedClose;
    plugin.nextRefusal = firstReset;
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: sessions } = connectionWithStreams(2);
    const opened = bridge.open(
      "http://localhost:5173/",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const firstSession = await sessions[0].promise;
    firstSession.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    expect(plugin.requestedCloses).toEqual(["view-1"]);

    failedClose.reject(new Error("native targeted close was not dispatched"));
    await failedClose.promise.catch(() => undefined);
    await firstReset.promise;
    expect(plugin.refuses).toEqual([1]);
    expect(plugin.requestedCloses).toEqual(["view-1"]);

    plugin.emitConnection({
      connectionId: 2,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const secondSession = await sessions[1].promise;
    secondSession.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    expect(plugin.requestedCloses).toEqual(["view-1", "view-1"]);

    plugin.finishHostClose("view-1");
    await expect(opened).resolves.toBe("host-closed");
  });

  it("confirms a refusal only when native closes the requested view", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: stream } = connectionWithStream();
    const opened = bridge.open(
      "http://localhost:5173/",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const session = await stream.promise;
    session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    expect(plugin.requestedCloses).toEqual(["view-1"]);
    expect(plugin.refuses).toEqual([]);
    plugin.finishHostClose("view-1");

    await expect(opened).resolves.toBe("host-closed");
  });

  it("treats a legacy unconfirmed or mismatched native close as ended", async () => {
    for (const finish of ["legacy", "mismatched"] as const) {
      const plugin = new FakeHostPagePlugin();
      const bridge = createHostPageViewBridge(plugin);
      const { connection, opened: stream } = connectionWithStream();
      const opened = bridge.open(
        "http://localhost:5173/",
        connectRecording(connection, []),
      );
      await untilOpened(plugin, 1);
      plugin.emitViewOpened("view-1", "http://localhost:5173/");
      plugin.emitConnection({
        connectionId: 1,
        viewId: "view-1",
        host: "localhost",
        port: 5173,
      });
      const session = await stream.promise;
      session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
      if (finish === "legacy") plugin.finishOpen("view-1", "closed");
      else plugin.finishMismatchedHostClose();
      await expect(opened).resolves.toBe("ended");
    }
  });

  it("suppresses a confirmed refusal overtaken by a second open", async () => {
    const plugin = new FakeHostPagePlugin();
    const bridge = createHostPageViewBridge(plugin);
    const { connection, opened: stream } = connectionWithStream();
    const first = bridge.open(
      "http://localhost:5173/first",
      connectRecording(connection, []),
    );
    await untilOpened(plugin, 1);
    plugin.emitViewOpened("view-1", "http://localhost:5173/first");
    plugin.emitConnection({
      connectionId: 1,
      viewId: "view-1",
      host: "localhost",
      port: 5173,
    });
    const session = await stream.promise;
    session.emitFatalWithCode(LOOPBACK_NOT_ADMITTED_CODE, "not admitted");
    const second = bridge.open("http://localhost:5173/second", () =>
      pendingTunnel(),
    );
    await untilOpened(plugin, 2);
    plugin.finishHostClose("view-1");

    await expect(first).resolves.toBe("ended");
    plugin.finishOpen("view-2", "ended");
    await expect(second).resolves.toBe("ended");
  });
});
