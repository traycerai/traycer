import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatDraftPrestartReason,
  ChatDraftPrestartSubscribeOpenRequest,
  ChatDraftPrestartState,
} from "@traycer/protocol/host/agent/gui/draft-prestart";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  ParamsOf,
  StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import type { NewChatLaunch } from "@/lib/epics/new-chat-prestart";

export const PRESTART_METHOD = "chat.draftPrestart.subscribe";

export const PRESTART_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "full_access",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

export function prestartLaunch(
  overrides: Partial<NewChatLaunch>,
): NewChatLaunch {
  return {
    target: { kind: "new_task" },
    settings: PRESTART_SETTINGS,
    workspaceMode: "inherit",
    worktreeIntent: null,
    workspaceFolders: ["/work/app"],
    ...overrides,
  };
}

export function prestartHostEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable",
  };
}

/** One `chat.draftPrestart.subscribe` stream, driven by the test. */
export class FakePrestartSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler = () => undefined;
  private statusChangeHandler: StatusChangeHandler = () => undefined;
  closed = false;

  constructor(
    readonly method: string,
    readonly params: ChatDraftPrestartSubscribeOpenRequest,
  ) {}

  sendClientFrame(): void {}
  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }
  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }
  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}
  close(): void {
    this.closed = true;
  }

  emitState(
    state: ChatDraftPrestartState,
    reason: ChatDraftPrestartReason | null,
  ): void {
    this.serverFrameHandler(
      { kind: "state", hasBinaryPayload: false, state, reason },
      null,
    );
  }

  status(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ): void {
    this.statusChangeHandler(status, reason, null, continuity);
  }
}

/** A host's stream client; every subscribe is recorded as a session. */
export class FakePrestartClient implements IHostStreamClient<HostStreamRpcRegistry> {
  readonly sessions: FakePrestartSession[] = [];
  private support: StreamMethodSupport = "supported";
  private readonly supportListeners = new Set<() => void>();
  private closedFlag = false;
  private readonly closedListeners = new Set<() => void>();

  constructor(readonly instanceId: string) {}

  /** The sessions opened and not yet closed. */
  get live(): FakePrestartSession[] {
    return this.sessions.filter((session) => !session.closed);
  }

  setSupport(support: StreamMethodSupport): void {
    this.support = support;
    for (const listener of this.supportListeners) listener();
  }

  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    const session = new FakePrestartSession(
      method,
      params as ChatDraftPrestartSubscribeOpenRequest,
    );
    this.sessions.push(session);
    return session;
  }

  subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    _method: Method,
    _paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    throw new Error("not used by the early-agent stream");
  }

  getMethodSchemaVersion(): SchemaVersion | null {
    return null;
  }
  getMethodSupport(): StreamMethodSupport {
    return this.support;
  }
  subscribeMethodSupport(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => {
      this.supportListeners.delete(listener);
    };
  }
  subscribeAvailabilityRecovered(): () => void {
    return () => undefined;
  }
  /** Closes the client as the transport does: it reads closed, then its listeners run. */
  close(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    for (const listener of [...this.closedListeners]) listener();
  }
  isClosed(): boolean {
    return this.closedFlag;
  }
  isReady(): boolean {
    return true;
  }
  getClosedReason(): string | null {
    return null;
  }
  onClosed(listener: () => void): () => void {
    this.closedListeners.add(listener);
    return () => {
      this.closedListeners.delete(listener);
    };
  }
  notifyBearerRotated(): void {}
  notifyCloudVerdictChanged(): void {}
  reconnectAll(_reason: string, _options: ReconnectAllOptions): void {}
}

/** `hostId`'s transport over `client`, its retains counted by `pins`. */
export function prestartBinding(
  hostId: string,
  client: FakePrestartClient,
  pins: { held: number },
): StreamRuntimeBinding {
  return {
    wsStreamClient: client,
    hostId,
    retain: () => {
      pins.held += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        pins.held -= 1;
      };
    },
  };
}
