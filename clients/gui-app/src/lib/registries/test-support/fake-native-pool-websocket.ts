import { vi } from "vitest";
import type {
  FakePoolEndpoint,
  PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

interface NativeEvent {
  readonly data: ArrayBuffer | string;
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
}

type NativeListener = (event: NativeEvent) => void;

const NO_PAYLOAD: NativeEvent = {
  data: "",
  code: 0,
  reason: "",
  wasClean: true,
};

/**
 * Replaces the global `WebSocket` with one whose every dial is the next
 * physical dial of `endpoint`, for code that builds its own browser socket
 * factory (`settleSharedSessionAttempt`). Undone by `vi.unstubAllGlobals`.
 */
export function stubGlobalWebSocketToPoolEndpoint(
  endpoint: FakePoolEndpoint,
): void {
  class NativePoolWebSocket {
    binaryType = "blob";
    private readonly listeners = new Map<string, NativeListener[]>();
    private readonly socket: PoolEndpointSocket;

    constructor(_url: string) {
      const socket = endpoint.dialSocket();
      socket.onopen = () => this.dispatch("open", NO_PAYLOAD);
      socket.onmessage = (event) => {
        if (event.type === "text") {
          this.dispatch("message", { ...NO_PAYLOAD, data: event.data });
          return;
        }
        const copy = new Uint8Array(event.data);
        this.dispatch("message", { ...NO_PAYLOAD, data: copy.buffer });
      };
      socket.onerror = () =>
        this.dispatch("error", { ...NO_PAYLOAD, wasClean: false });
      socket.onclose = (event) =>
        this.dispatch("close", { ...event, data: "" });
      this.socket = socket;
    }

    addEventListener(type: string, listener: NativeListener): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }

    send(data: string | Uint8Array): void {
      this.socket.send(data);
    }

    close(code: number, reason: string): void {
      this.socket.close(code, reason);
    }

    private dispatch(type: string, event: NativeEvent): void {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
  }
  vi.stubGlobal("WebSocket", NativePoolWebSocket);
}
