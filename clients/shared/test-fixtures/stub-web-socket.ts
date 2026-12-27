import type {
  ClientFrame,
  HostFrame,
} from "@traycer/protocol/framework/ws-protocol";
import type { DialPriority } from "../host-transport/dial-priority";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "../host-transport/ws-factory";

/** A socket a test drives by hand: what the client sent, and what arrives. */
export type RecordedSocket = {
  readonly url: string;
  readonly socket: StubWebSocket;
  readonly sent: ClientFrame[];
  readonly priority: DialPriority;
};

export class StubWebSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: string[] = [];
  closed: { readonly code: number; readonly reason: string } | null = null;
  readonly sentFrames: ClientFrame[] = [];
  /**
   * Opt-in model of the platform failing a handshake that is cancelled: a
   * `close()` while still connecting delivers `error`, then `close`.
   */
  failsHandshakeWhenClosed = false;
  private hasOpened = false;
  private readonly sendWaiters: Array<() => void> = [];

  send(data: string): void {
    this.sent.push(data);
    this.sentFrames.push(JSON.parse(data) as ClientFrame);
    const waiters = this.sendWaiters.splice(0, this.sendWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  }

  nextSend(): Promise<void> {
    return new Promise((resolve) => {
      this.sendWaiters.push(resolve);
    });
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
    if (this.failsHandshakeWhenClosed && !this.hasOpened) {
      this.fireError("handshake cancelled");
      this.fireClose(1006, "handshake cancelled", false);
    }
  }

  fireOpen(): void {
    this.hasOpened = true;
    if (this.onopen !== null) {
      this.onopen({ type: "open" });
    }
  }

  fireMessage(frame: HostFrame): void {
    if (this.onmessage !== null) {
      this.onmessage({ data: JSON.stringify(frame) });
    }
  }

  fireRawMessage(raw: string): void {
    if (this.onmessage !== null) {
      this.onmessage({ data: raw });
    }
  }

  fireError(message: string): void {
    if (this.onerror !== null) {
      this.onerror({ message });
    }
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    if (this.onclose !== null) {
      this.onclose({ code, reason, wasClean });
    }
  }
}

export function makeFactory(): {
  readonly factory: IWebSocketFactory;
  readonly sockets: RecordedSocket[];
  readonly nextSocket: () => Promise<void>;
} {
  const sockets: RecordedSocket[] = [];
  const socketWaiters: Array<() => void> = [];
  const factory: IWebSocketFactory = {
    create(url: string, priority: DialPriority): WebSocketLike {
      const socket = new StubWebSocket();
      sockets.push({ url, socket, sent: socket.sentFrames, priority });
      const waiters = socketWaiters.splice(0, socketWaiters.length);
      for (const resolve of waiters) {
        resolve();
      }
      return socket;
    },
  };
  return {
    factory,
    sockets,
    nextSocket(): Promise<void> {
      return new Promise((resolve) => {
        socketWaiters.push(resolve);
      });
    },
  };
}
