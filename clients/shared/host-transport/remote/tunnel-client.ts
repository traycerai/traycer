import type {
  EgressTunnelOpenRequest,
  LoopbackTunnelOpenForSessionRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  EGRESS_TUNNEL_OPEN_METHOD,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
} from "@traycer/protocol/host/tunnel-stream";
import type { ParamsOf } from "@traycer/protocol/host-transport/remote/stream-codec";
import {
  HostTunnelUnsupportedStreamError,
  openHostTunnel,
  type HostTunnel,
  type HostTunnelHandlers,
  type HostTunnelResetReason,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import type { IStreamSession } from "../i-stream-session";

export {
  HostTunnelUnsupportedStreamError,
  openHostTunnel,
  type HostTunnel,
  type HostTunnelHandlers,
  type HostTunnelResetReason,
};

/**
 * Any client or remote session capable of opening a host stream subscription
 * (`IRemoteSession<..., HostStreamRpcRegistry>`, `IHostStreamClient<HostStreamRpcRegistry>`).
 */
export interface TunnelStreamClient {
  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession;
}

/**
 * Opens one session-admitted loopback tunnel (`loopbackTunnel.openForSession@1.0`)
 * over `client` and binds it to `handlers`.
 */
export function openLoopbackSessionTunnel(
  client: TunnelStreamClient,
  target: LoopbackTunnelOpenForSessionRequest,
  handlers: HostTunnelHandlers,
): HostTunnel {
  return openHostTunnel(
    client.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, target),
    handlers,
  );
}

/**
 * Opens one session-admitted home-egress tunnel (`egressTunnel.open@1.0`)
 * over `client` for `{ host, port }` and binds it to `handlers`.
 */
export function openEgressTunnel(
  client: TunnelStreamClient,
  target: EgressTunnelOpenRequest,
  handlers: HostTunnelHandlers,
): HostTunnel {
  return openHostTunnel(
    client.subscribe(EGRESS_TUNNEL_OPEN_METHOD, target),
    handlers,
  );
}
