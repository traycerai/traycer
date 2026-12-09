/**
 * A computer's loopback, reached by a client at the page's own `localhost`
 * origin, one byte stream per proxied connection: the phone's "Open on this
 * phone" and a desktop's real tabs of another computer.
 *
 * One stream, `loopbackTunnel.openForSession`, optional and unknown to every
 * host shipped before it. Its open request names only the loopback port and
 * address - so a page can reach its own API on another port - and its frames
 * and window are `host.tunnel.open`'s exactly (`tunnel-stream.ts`); the opener
 * is `openHostTunnel` (`host-transport/remote/tunnel-client.ts`).
 *
 * Being connected to the computer as someone allowed to use it is the
 * permission. The host admits a stream when the session it rides is a person
 * this computer allows - opened over the relay with that person's own token,
 * holding a seat that may open a terminal here, and one the host's door would
 * still admit now - read in memory at every stream. Anything else is
 * {@link LOOPBACK_NOT_ADMITTED_CODE}; a refused port is
 * {@link LOOPBACK_TARGET_REFUSED_CODE}. Nothing is created or released first,
 * and a stream ends with its session.
 *
 * The client refuses the stream locally unless the host advertised
 * `SESSION_CAPABILITY_TUNNEL_STREAMS` in that session's `openAck`; method
 * presence comes from the negotiated manifest, so a client offers the action
 * only where the stream is there.
 */
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  hostTunnelClientFrameSchema,
  hostTunnelServerFrameSchema,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
} from "@traycer/protocol/host/tunnel-stream";

/**
 * FATAL `code` when the stream names a port the host refuses (one of its own
 * control ports, or a published DevTools port) or one nothing answers on, in
 * the family or families its `address` names. Fails this connection only.
 */
export const LOOPBACK_TARGET_REFUSED_CODE = "LOOPBACK_TARGET_REFUSED";

/**
 * FATAL `code` when the session the stream rides may not use this computer
 * now. In practice the host is closing that session at the same moment.
 */
export const LOOPBACK_NOT_ADMITTED_CODE = "LOOPBACK_NOT_ADMITTED";

export const loopbackPortSchema = lazySchema(() =>
  z.number().int().min(1).max(65_535),
);

/**
 * The page URL's host, normalised: brackets dropped, `*.localhost` read as
 * `localhost`. The host dials exactly that family - IPv4 only for
 * `127.0.0.1`, IPv6 only for `::1`, and `::1` then `127.0.0.1` for
 * `localhost`, as a browser resolves it - so a page at `[::1]:5173` never
 * lands on a different server listening on `127.0.0.1:5173`.
 */
export const loopbackAddressSchema = lazySchema(() =>
  z.enum(["localhost", "127.0.0.1", "::1"]),
);
export type LoopbackAddress = z.infer<typeof loopbackAddressSchema>;

export const loopbackTunnelOpenForSessionRequestSchema = lazySchema(() =>
  z
    .object({
      /** The loopback port on the host this connection reaches. */
      port: loopbackPortSchema,
      address: loopbackAddressSchema,
    })
    .strict(),
);
export type LoopbackTunnelOpenForSessionRequest = z.infer<
  typeof loopbackTunnelOpenForSessionRequestSchema
>;

export const loopbackTunnelOpenForSessionV10 = defineStreamRpcContract({
  method: LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: loopbackTunnelOpenForSessionRequestSchema,
  serverFrameSchema: hostTunnelServerFrameSchema,
  clientFrameSchema: hostTunnelClientFrameSchema,
});
