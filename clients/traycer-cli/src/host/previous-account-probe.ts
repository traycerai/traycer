import {
  HOST_RESTARTING_FATAL_CODE,
  hostFrameSchema,
  toClientHandshakeIdentity,
} from "@traycer/protocol/framework/index";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import { STATUS_ONLY_FLOOR_MANIFEST } from "@traycer/protocol/host/status-only-floor";
import type { WebSocketLike } from "@traycer-clients/shared/host-transport/ws-factory";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { createCliWebSocketFactory } from "../internal/cli-websocket";
import type { Environment } from "../runner/environment";
import {
  isValidLocalHostWebsocketUrl,
  publishedHostProcessGone,
  readHostPidMetadata,
} from "./pid-metadata";

/** A clearing host rejects this tokenless status-only open before reading a token. */
export async function previousAccountHoldMayBePresent(
  environment: Environment,
): Promise<boolean> {
  const metadata = await readHostPidMetadata(environment).catch(() => null);
  if (
    metadata === null ||
    !isValidLocalHostWebsocketUrl(metadata.websocketUrl) ||
    publishedHostProcessGone(metadata)
  )
    return false;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(false), 1_500);
    let socket: WebSocketLike | null = null;
    const finish = (held: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close(1000, "probe-complete");
      } catch {
        /* Already closed. */
      }
      resolve(held);
    };
    try {
      socket = createCliWebSocketFactory().create(
        metadata.websocketUrl,
        "interactive",
      );
      socket.onopen = () => {
        try {
          socket?.send(
            JSON.stringify({
              kind: "open",
              token: NO_HOST_TOKEN_PROBE,
              manifest: STATUS_ONLY_FLOOR_MANIFEST,
              clientIdentity: toClientHandshakeIdentity(CLI_CLIENT_IDENTITY),
            }),
          );
        } catch {
          finish(false);
        }
      };
      socket.onmessage = ({ data }) => {
        try {
          const parsed = hostFrameSchema.safeParse(JSON.parse(data));
          finish(
            parsed.success &&
              parsed.data.kind === "fatalError" &&
              parsed.data.details.code === HOST_RESTARTING_FATAL_CODE &&
              parsed.data.details.restartIntent === undefined &&
              parsed.data.details.doorReason === undefined,
          );
        } catch {
          finish(false);
        }
      };
      socket.onerror = () => finish(false);
      socket.onclose = () => finish(false);
    } catch {
      finish(false);
    }
  });
}
