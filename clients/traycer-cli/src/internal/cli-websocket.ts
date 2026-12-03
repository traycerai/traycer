import type { Duplex } from "node:stream";
import type { IncomingHttpHeaders } from "node:http";
import { getGlobalDispatcher, WebSocket as UndiciWebSocket } from "undici";
import type { Dispatcher } from "undici";
import { createWhatwgStreamWebSocketFactoryWith } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import { createWhatwgWebSocketFactoryWith } from "@traycer-clients/shared/host-transport/whatwg-ws-factory";
import type { IWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-factory";

const CLOSE_GRACE_MS = 500;

/** A one-shot CLI cannot leave an upgraded socket waiting indefinitely for a close reply. */
export function createCliStreamWebSocketFactory(): IStreamWebSocketFactory {
  return createWhatwgStreamWebSocketFactoryWith(createCliWebSocket);
}

export function createCliWebSocketFactory(): IWebSocketFactory {
  return createWhatwgWebSocketFactoryWith(createCliWebSocket);
}

function createCliWebSocket(url: string): WebSocket {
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
  const dispatcher = getGlobalDispatcher().compose(interceptor);
  const native = new UndiciWebSocket(url, { dispatcher });
  const close = native.close.bind(native);
  native.addEventListener("close", () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    graceExpired = true;
    socket?.destroy();
    socket = null;
  });
  native.close = (code, reason) => {
    close(code, reason);
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        graceExpired = true;
        socket?.destroy();
        socket = null;
      }, CLOSE_GRACE_MS);
    }
  };
  return native as WebSocket;
}
