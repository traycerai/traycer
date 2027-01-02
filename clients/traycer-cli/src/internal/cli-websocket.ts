import type { Duplex } from "node:stream";
import type { IncomingHttpHeaders } from "node:http";
import type { Socket } from "node:net";
import { Agent, buildConnector, WebSocket as UndiciWebSocket } from "undici";
import type { Dispatcher } from "undici";
import { createWhatwgStreamWebSocketFactoryWith } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import { createWhatwgWebSocketFactoryWith } from "@traycer-clients/shared/host-transport/whatwg-ws-factory";
import type { IWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-factory";
import { MANAGED_CLI_RPC_PATH } from "@traycer/protocol/host/managed-cli-auth";
import { isValidLocalHostWebsocketUrl } from "../host/pid-metadata";
import { createWebSocketProxyDispatcher } from "../net/env-proxy";

const CLOSE_GRACE_MS = 500;
/** The managed door's stream twin, where a stream dials the managed `/rpc` URL (`toStreamDialUrl`). */
const MANAGED_CLI_STREAM_PATH = MANAGED_CLI_RPC_PATH.replace(
  /\/rpc$/,
  "/stream",
);

/** A one-shot CLI cannot leave an upgraded socket waiting indefinitely for a close reply. */
export function createCliStreamWebSocketFactory(): IStreamWebSocketFactory {
  return createWhatwgStreamWebSocketFactoryWith((url) =>
    createCliWebSocket(url, false),
  );
}

export function createCliLocalStreamWebSocketFactory(): IStreamWebSocketFactory {
  return createWhatwgStreamWebSocketFactoryWith((url) =>
    createCliWebSocket(url, true),
  );
}

export function createCliWebSocketFactory(): IWebSocketFactory {
  return createWhatwgWebSocketFactoryWith((url) =>
    createCliWebSocket(url, true),
  );
}

// A relay can outlive the command without replying to the close frame.
// Give Bun's native socket the same bounded shutdown as the Node transport.
function bunSocket(url: string): WebSocket {
  const ws = new WebSocket(url);
  const close = ws.close.bind(ws);
  let timer: NodeJS.Timeout | null = null;
  ws.addEventListener("close", () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  });
  ws.close = (code, reason) => {
    close(code, reason);
    if (ws.readyState === ws.CLOSED || timer !== null) return;
    timer = setTimeout(() => {
      if (
        ws.readyState !== ws.CLOSED &&
        "terminate" in ws &&
        typeof ws.terminate === "function"
      )
        ws.terminate();
    }, CLOSE_GRACE_MS);
    timer.unref();
  };
  return ws;
}

function createCliWebSocket(url: string, local: boolean): WebSocket {
  if (local) {
    if (!URL.canParse(url)) throw new Error("Invalid local host URL");
    const endpoint = new URL(url);
    if (
      endpoint.pathname === MANAGED_CLI_RPC_PATH ||
      endpoint.pathname === MANAGED_CLI_STREAM_PATH ||
      endpoint.pathname === "/stream"
    )
      endpoint.pathname = "/rpc";
    if (!isValidLocalHostWebsocketUrl(endpoint.href))
      throw new Error("Invalid local host URL");
  }
  // The released CLI is Node. The repository's dev loop runs this source under
  // Bun (`traycer/Makefile`, `scripts/dev-desktop.js`), whose `undici` is a
  // stand-in: its Agent cannot dispatch, compose or destroy, and its WebSocket
  // takes no dispatcher. Only the runtime's own socket connects there.
  if (process.versions.bun !== undefined) return bunSocket(url);
  let socket: Duplex | null = null;
  let timer: NodeJS.Timeout | null = null;
  let graceExpired = false;
  const interceptor: Dispatcher.DispatcherComposeInterceptor =
    (dispatch) => (options, handler) =>
      dispatch(
        options,
        new Proxy(handler, {
          get(target, property, receiver) {
            if (
              property === "onRequestUpgrade" &&
              target.onRequestUpgrade !== undefined
            ) {
              return (
                controller: Dispatcher.DispatchController,
                status: number,
                headers: IncomingHttpHeaders,
                upgraded: Duplex,
              ) => {
                socket = upgraded;
                if (graceExpired) upgraded.destroy();
                target.onRequestUpgrade?.(
                  controller,
                  status,
                  headers,
                  upgraded,
                );
              };
            }
            if (property === "onUpgrade" && target.onUpgrade !== undefined) {
              return (
                status: number,
                headers: Buffer[] | string[] | null,
                upgraded: Duplex,
              ) => {
                socket = upgraded;
                if (graceExpired) upgraded.destroy();
                target.onUpgrade?.(status, headers, upgraded);
              };
            }
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      );
  // Undici returns the socket immediately, although its connector type exposes
  // only the callback. Retain it while TCP or TLS is still being established.
  const open = buildConnector({}) as (
    options: buildConnector.Options,
    callback: buildConnector.Callback,
  ) => Socket;
  const connectingSockets = new Set<Socket>();
  const connect: buildConnector.connector = (options, callback) => {
    const pending = open(options, callback);
    connectingSockets.add(pending);
    pending.once("close", () => connectingSockets.delete(pending));
    if (retired) pending.destroy();
  };
  const ownedDispatcher =
    (local ? null : createWebSocketProxyDispatcher(connect)) ??
    new Agent({ connect });
  let retired = false;
  const retire = (): void => {
    if (retired) return;
    retired = true;
    for (const pending of connectingSockets) pending.destroy();
    connectingSockets.clear();
    void ownedDispatcher.destroy().catch(() => {});
  };
  const dispatcher = ownedDispatcher.compose(interceptor);
  let native: UndiciWebSocket;
  try {
    native = new UndiciWebSocket(url, { dispatcher });
  } catch (error) {
    retire();
    throw error;
  }
  const close = native.close.bind(native);
  native.addEventListener("close", () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    graceExpired = true;
    socket?.destroy();
    socket = null;
    retire();
  });
  native.addEventListener("error", retire);
  native.close = (code, reason) => {
    const connecting = native.readyState === native.CONNECTING;
    try {
      close(code, reason);
    } finally {
      if (connecting) retire();
    }
    if (!retired && timer === null) {
      timer = setTimeout(() => {
        timer = null;
        graceExpired = true;
        socket?.destroy();
        socket = null;
        retire();
      }, CLOSE_GRACE_MS);
    }
  };
  return native as WebSocket;
}
