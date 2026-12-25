import type {
  HostTunnel,
  HostTunnelHandlers,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import { describe, expect, it, vi } from "vitest";
import { createHostPageViewBridge } from "../bridge";
import type { HostPageViewModule } from "../native";

vi.mock("react-native-quick-base64", () => ({
  toByteArray: (text: string) => new Uint8Array(Buffer.from(text, "base64")),
}));

const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeNative() {
  const listeners = new Map<string, unknown>();
  const emitters: {
    [Name in Parameters<HostPageViewModule["addListener"]>[0]]?: Parameters<
      HostPageViewModule["addListener"]
    >[1];
  } = {};
  const native = {
    addListener: vi.fn((name: string, listener: unknown) => {
      listeners.set(name, listener);
    }),
    supported: () => true,
    open: vi.fn(() => new Promise<string>(() => undefined)),
    close: vi.fn(async () => undefined),
    accept: vi.fn(async () => undefined),
    refuse: vi.fn(async () => undefined),
    write: vi.fn<HostPageViewModule["write"]>(async () => true),
    consumed: vi.fn(async () => undefined),
    end: vi.fn(async () => undefined),
  };
  const emit = (name: keyof typeof emitters, event: object) => {
    const listener = listeners.get(name);
    if (typeof listener === "function") listener(event);
  };
  return { native, emit };
}

function fakeTunnel() {
  const log: string[] = [];
  const tunnel = {
    write: vi.fn((bytes: Uint8Array) => {
      log.push(Buffer.from(bytes).toString());
      return true;
    }),
    end: vi.fn(() => void log.push("end")),
    ackConsumed: vi.fn(),
    reset: vi.fn(),
  } satisfies HostTunnel;
  return { tunnel, log };
}

/** A view with one connection whose tunnel has not arrived yet. */
async function connected() {
  const { native, emit } = fakeNative();
  const { tunnel, log } = fakeTunnel();
  let arrive: (tunnel: HostTunnel) => void = () => undefined;
  const handlers: HostTunnelHandlers[] = [];
  const bridge = createHostPageViewBridge(native);
  void bridge.open("http://localhost:3000/", (_target, held) => {
    handlers.push(held);
    return new Promise((resolve) => {
      arrive = resolve;
    });
  });
  emit("viewOpened", { viewId: "view-1", url: "http://localhost:3000/" });
  emit("connection", {
    viewId: "view-1",
    connectionId: 7,
    host: "localhost",
    port: 3000,
  });
  const attach = async () => {
    arrive(tunnel);
    await flush();
  };
  const page = (text: string) =>
    emit("data", {
      connectionId: 7,
      data: Buffer.from(text).toString("base64"),
    });
  const closed = (orderly: boolean) =>
    emit("connectionClosed", { connectionId: 7, orderly });
  const end = () => emit("end", { connectionId: 7 });
  return {
    native,
    tunnel,
    log,
    host: handlers[0],
    attach,
    page,
    closed,
    end,
  };
}

describe("createHostPageViewBridge", () => {
  it("acknowledges a page slice once the tunnel took it, a refused one on drain", async () => {
    const { native, tunnel, host, attach, page } = await connected();
    await attach();
    page("one");
    expect(native.consumed.mock.calls).toEqual([[7, 1]]);
    tunnel.write.mockReturnValueOnce(false);
    page("two");
    expect(native.consumed).toHaveBeenCalledTimes(1);
    host.onDrain();
    expect(native.consumed.mock.calls).toEqual([
      [7, 1],
      [7, 1],
    ]);
  });

  it("acknowledges a host slice only after native wrote it", async () => {
    const { native, tunnel, host, attach } = await connected();
    await attach();
    let wrote: (written: boolean) => void = () => undefined;
    native.write.mockReturnValueOnce(
      new Promise((resolve) => {
        wrote = resolve;
      }),
    );
    host.onData(new Uint8Array([1]));
    await flush();
    expect(tunnel.ackConsumed).not.toHaveBeenCalled();
    wrote(true);
    await flush();
    expect(tunnel.ackConsumed.mock.calls).toEqual([[1]]);
  });

  it("owes the acknowledgements of slices written before the tunnel arrived", async () => {
    const { tunnel, host, attach } = await connected();
    host.onData(new Uint8Array([1]));
    host.onData(new Uint8Array([2]));
    await flush();
    await attach();
    expect(tunnel.ackConsumed.mock.calls).toEqual([[2]]);
  });

  it("gives the tunnel the early bytes and end in order", async () => {
    const { log, attach, page, end } = await connected();
    page("one");
    page("two");
    end();
    await attach();
    expect(log).toEqual(["one", "two", "end"]);
  });

  it("does not reset the tunnel on an orderly close", async () => {
    const { native, tunnel, host, attach, closed, end } = await connected();
    await attach();
    end();
    host.onEnd();
    closed(true);
    closed(true);
    host.onEnd();
    expect(tunnel.end).toHaveBeenCalledTimes(1);
    expect(native.end).toHaveBeenCalledTimes(1);
    expect(tunnel.reset).not.toHaveBeenCalled();
  });

  it("resets the tunnel once when the page aborts", async () => {
    const { tunnel, attach, closed } = await connected();
    await attach();
    closed(false);
    closed(false);
    expect(tunnel.reset).toHaveBeenCalledTimes(1);
  });

  it("resets a tunnel that arrives after the page aborted", async () => {
    const { tunnel, log, attach, page, closed } = await connected();
    page("one");
    closed(false);
    await attach();
    expect(tunnel.reset).toHaveBeenCalledTimes(1);
    expect(log).toEqual([]);
  });

  it("refuses the page's socket once when the host resets", async () => {
    const { native, host, attach } = await connected();
    await attach();
    host.onReset({ kind: "peer-closed" });
    expect(native.refuse.mock.calls).toEqual([[7]]);
  });
});
