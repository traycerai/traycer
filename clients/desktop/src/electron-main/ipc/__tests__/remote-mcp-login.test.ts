import { EventEmitter } from "node:events";
import type {
  RemoteMcpLoginRequest,
  RemoteMcpLoginResult,
} from "@traycer/protocol/host/mcp-remote-login";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope as IStreamSessionFrame,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserSessionsTransportDeps } from "../../browser-sessions/browser-sessions-transport";
import { openMcpLoginSession } from "../../browser-sessions/browser-sessions-transport";
import { safelyOpenExternal } from "../../app/security";
import { listenForMcpReturn } from "../mcp-login-listener";
import { registerRemoteMcpLogin } from "../remote-mcp-login";

vi.mock("../../browser-sessions/browser-sessions-transport", () => ({
  openMcpLoginSession: vi.fn(),
}));
vi.mock("../../app/security", () => ({ safelyOpenExternal: vi.fn() }));
vi.mock("../mcp-login-listener", () => ({ listenForMcpReturn: vi.fn() }));

const USER = "user-a";
const HOST = "host-a";
const APPROVAL_URL =
  "https://login.example.test/authorize?state=state-a&redirect_uri=http%3A%2F%2F127.0.0.1%3A43128%2Freturn";
const REQUEST: RemoteMcpLoginRequest = {
  hostId: HOST,
  providerId: "claude-code",
  context: { scope: "global", workspaceRoot: null, serverName: "mcp" },
  action: "login",
};

type Sender = EventEmitter & { readonly mainFrame: object };
type InvokeEvent = {
  readonly sender: Sender;
  readonly senderFrame: object | null;
};
type InvokeHandler = (
  event: InvokeEvent,
  payload: unknown,
) => RemoteMcpLoginResult | Promise<RemoteMcpLoginResult>;

class FakeStream implements IStreamSession {
  private frame: ServerFrameHandler | null = null;
  private status: StatusChangeHandler | null = null;
  readonly sent: IStreamSessionFrame[] = [];
  closed = false;

  sendClientFrame(envelope: IStreamSessionFrame): void {
    this.sent.push(envelope);
  }
  onServerFrame(handler: ServerFrameHandler): void {
    this.frame = handler;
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
    this.closed = true;
  }
  receive(envelope: IStreamSessionFrame): void {
    this.frame?.(envelope, null);
  }
  lose(): void {
    this.status?.("reconnecting", null, null, null);
  }
}

class FakeSession {
  closed = false;
  private attached = false;
  private support: boolean | null = null;
  private readonly attachedListeners = new Set<() => void>();
  private readonly supportListeners = new Set<() => void>();
  private readonly closedListeners = new Set<() => void>();
  readonly stream = new FakeStream();
  readonly started: Promise<void>;
  private markStarted: () => void = () => {};
  starts = 0;
  subscribes = 0;

  constructor() {
    this.started = new Promise((resolve) => {
      this.markStarted = resolve;
    });
  }

  isClosed(): boolean {
    return this.closed;
  }
  isHostAttached(): boolean {
    return this.attached;
  }
  getMethodSupport(): "unknown" | "unsupported" | "supported" {
    return this.support === null
      ? "unknown"
      : this.support
        ? "supported"
        : "unsupported";
  }
  subscribe(): IStreamSession {
    this.subscribes += 1;
    return this.stream;
  }
  subscribeHostAttached(listener: () => void): () => void {
    this.attachedListeners.add(listener);
    return () => this.attachedListeners.delete(listener);
  }
  subscribeMethodSupport(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => this.supportListeners.delete(listener);
  }
  onClosed(listener: () => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }
  start(): void {
    this.starts += 1;
    this.markStarted();
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closedListeners) listener();
  }
  ready(): void {
    this.attached = true;
    this.support = true;
    for (const listener of this.attachedListeners) listener();
    for (const listener of this.supportListeners) listener();
  }
  oldHost(): void {
    this.attached = true;
    this.support = false;
    for (const listener of this.attachedListeners) listener();
    for (const listener of this.supportListeners) listener();
  }
}

function setup(ownerId: string, rows: Promise<boolean> | undefined) {
  const sender = Object.assign(new EventEmitter(), { mainFrame: {} });
  const authSession = new EventEmitter();
  let owner: string | null = ownerId;
  let directoryListener: (() => void) | null = null;
  let handler: InvokeHandler | null = null;
  const target: HostDirectoryEntry = {
    hostId: HOST,
    label: "Host A",
    kind: "remote",
    websocketUrl: "wss://host.example.test/rpc",
    version: "2.0.0",
    transportDialability: "dialable",
    owner: owner === null ? null : { kind: "user", id: owner },
  };
  const directory = {
    confirmRows: async (stillWaiting: () => boolean) =>
      rows === undefined ? stillWaiting() : (await rows) && stillWaiting(),
    peek: (hostId: string): HostDirectoryEntry | null =>
      hostId !== HOST
        ? null
        : owner === null
          ? { ...target, owner: null }
          : { ...target, owner: { kind: "user", id: owner } },
    subscribe: (listener: () => void) => {
      directoryListener = listener;
      return () => {
        directoryListener = null;
      };
    },
  };
  const session = new FakeSession();
  vi.mocked(openMcpLoginSession).mockReturnValue(session);
  const hostTokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: async () => ({ kind: "no-sign-in" }),
    signIn: null,
    now: () => 0,
  });
  const transport: BrowserSessionsTransportDeps = {
    authnBaseUrl: () => "https://auth.example.test",
    bearer: () => null,
    cloudAuthorized: () => false,
    endpoint: () => null,
    liveRow: () => directory.peek(HOST),
    confirmRow: async () => true,
    appVersion: "test",
    hostTokens,
  };
  const bridge = {
    authSession,
    handleInvoke: (_channel: string, callback: InvokeHandler) => {
      handler = callback;
    },
  };
  registerRemoteMcpLogin(
    bridge,
    directory,
    () => transport,
    () => USER,
  );
  const invoke = (): Promise<RemoteMcpLoginResult> => {
    if (handler === null)
      throw new Error("remote MCP login handler was not registered");
    return Promise.resolve(
      handler({ sender, senderFrame: sender.mainFrame }, REQUEST),
    );
  };
  return {
    authSession,
    changeOwner: (next: string | null) => {
      owner = next;
      directoryListener?.();
    },
    invoke,
    sender,
    session,
  };
}

const readyFrame: IStreamSessionFrame = {
  kind: "ready",
  hasBinaryPayload: false,
};

describe("registerRemoteMcpLogin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(safelyOpenExternal).mockResolvedValue(true);
    vi.mocked(listenForMcpReturn).mockResolvedValue("ready");
  });

  it("waits until attached and sends one start even when ready replays", async () => {
    const { promise: rows, resolve: settleRows } =
      Promise.withResolvers<boolean>();
    const { invoke, session } = setup(USER, rows);
    const result = invoke();
    await Promise.resolve();
    expect(session.starts).toBe(0);
    settleRows(true);
    await session.started;
    expect(session.starts).toBe(1);
    expect(session.subscribes).toBe(0);

    session.ready();
    expect(session.subscribes).toBe(1);
    expect(session.stream.sent).toEqual([]);
    session.stream.receive(readyFrame);
    await Promise.resolve();
    session.stream.receive(readyFrame);
    await expect(result).resolves.toBe("failed");
    expect(session.stream.sent).toHaveLength(1);
    expect(session.stream.sent[0]).toMatchObject({
      kind: "start",
      request: REQUEST,
    });
    expect(session.stream.closed).toBe(true);
  });

  it("keeps one start when the stream is lost after ready", async () => {
    const { invoke, session } = setup(USER, undefined);
    const result = invoke();
    await session.started;
    session.ready();
    session.stream.receive(readyFrame);
    await Promise.resolve();
    session.stream.lose();
    await expect(result).resolves.toBe("failed");
    expect(session.stream.sent).toHaveLength(1);
  });

  it("sends the browser return and finishes the login", async () => {
    vi.mocked(listenForMcpReturn).mockImplementationOnce(
      (_url, _signal, receive) => {
        receive({ state: "state-a", code: "fake-code" });
        return Promise.resolve("ready");
      },
    );
    const { invoke, session } = setup(USER, undefined);
    const result = invoke();
    await session.started;
    session.ready();
    session.stream.receive(readyFrame);
    await Promise.resolve();
    session.stream.receive({
      kind: "approval",
      hasBinaryPayload: false,
      url: APPROVAL_URL,
    });
    await Promise.resolve();
    expect(session.stream.sent).toHaveLength(2);
    expect(session.stream.sent[1]).toMatchObject({
      kind: "return",
      result: { state: "state-a", code: "fake-code" },
    });
    expect(safelyOpenExternal).toHaveBeenCalledOnce();
    session.stream.receive({
      kind: "finished",
      hasBinaryPayload: false,
      result: "done",
    });
    await expect(result).resolves.toBe("done");
    expect(session.stream.closed).toBe(true);
    expect(session.closed).toBe(true);
  });

  it("does not open a busy or late-bound return listener", async () => {
    const busy = setup(USER, undefined);
    vi.mocked(listenForMcpReturn).mockResolvedValueOnce("busy");
    const busyResult = busy.invoke();
    await busy.session.started;
    busy.session.ready();
    busy.session.stream.receive(readyFrame);
    await Promise.resolve();
    busy.session.stream.receive({
      kind: "approval",
      hasBinaryPayload: false,
      url: APPROVAL_URL,
    });
    await expect(busyResult).resolves.toBe("busy");
    expect(safelyOpenExternal).not.toHaveBeenCalled();

    const late = setup(USER, undefined);
    const binding = Promise.withResolvers<"ready">();
    vi.mocked(listenForMcpReturn).mockReturnValueOnce(binding.promise);
    const lateResult = late.invoke();
    await late.session.started;
    late.session.ready();
    late.session.stream.receive(readyFrame);
    await Promise.resolve();
    late.session.stream.receive({
      kind: "approval",
      hasBinaryPayload: false,
      url: APPROVAL_URL,
    });
    await Promise.resolve();
    late.sender.emit("destroyed");
    await expect(lateResult).resolves.toBe("failed");
    binding.resolve("ready");
    await Promise.resolve();
    expect(safelyOpenExternal).not.toHaveBeenCalled();
    expect(late.session.closed).toBe(true);
    expect(late.session.stream.closed).toBe(true);
  });

  it("returns oldHost without subscribing when the host lacks the method", async () => {
    const { invoke, session } = setup(USER, undefined);
    const result = invoke();
    await session.started;
    session.oldHost();
    await expect(result).resolves.toBe("oldHost");
    expect(session.subscribes).toBe(0);
  });

  it("rejects an initial foreign owner and ends when ownership changes", async () => {
    const foreign = setup("user-b", undefined);
    await expect(foreign.invoke()).resolves.toBe("other");
    expect(foreign.session.starts).toBe(0);

    const owned = setup(USER, undefined);
    const result = owned.invoke();
    await owned.session.started;
    owned.session.ready();
    owned.changeOwner("user-b");
    await expect(result).resolves.toBe("failed");
    expect(owned.session.closed).toBe(true);
  });
});
