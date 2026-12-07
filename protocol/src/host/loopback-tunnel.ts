/**
 * "Open on this phone": a phone reaches a loopback port on one of the user's
 * hosts at the page's own `localhost` origin, one byte stream per proxied
 * connection.
 *
 * Two user-principal verbs and one stream, all optional and unknown to every
 * host shipped before them:
 *  - `loopbackGrant.create` asks for a grant on one task, for one opened view.
 *    The host issues one only where the user may open a browser in that task
 *    on that host, and binds it, in memory, to the user, the host, the task
 *    and the remote SESSION that asked. A stream naming it from any other
 *    session, the same user's included, is refused as gone, and a reconnect
 *    that opens a new session starts with no grants. Every create mints a new
 *    grant: two views of one task hold two, so releasing one never closes the
 *    other's connections.
 *  - `loopbackGrant.release` ends a grant and closes its open streams.
 *  - `loopbackTunnel.open` carries one connection under a grant, to the
 *    loopback port it names - so a page can reach its own API on another
 *    port. Its frames and window are `host.tunnel.open`'s exactly
 *    (`tunnel-stream.ts`), and the opener is `openHostTunnel`
 *    (`host-transport/remote/tunnel-client.ts`). The host checks the port and
 *    re-checks edit access on every stream, and answers a refusal with a
 *    per-stream FATAL carrying one of the codes below.
 *
 * A desktop's real tabs reach their home computer's loopback through a second
 * stream, `loopbackTunnel.openForSession`, with the same frames and window and
 * no grant: it names only the port and address. The host admits it when the
 * session it rides is a person this computer allows - opened over the relay
 * with that person's own token, holding a seat that may open a terminal here,
 * and one the host's door would still admit now - read in memory at every
 * stream. Anything else is {@link LOOPBACK_NOT_ADMITTED_CODE}; a refused port
 * is {@link LOOPBACK_TARGET_REFUSED_CODE}. No grant code appears on it, and it
 * ends with its session.
 *
 * Desktop real tabs reach non-loopback TCP destinations through a third
 * stream, `egressTunnel.open`, with the same frames, window, and in-memory
 * session admission as `loopbackTunnel.openForSession`, naming a host (DNS
 * name or IP literal, never resolved by the client) and a port. The home
 * resolves the host once with its own resolver, refuses loopback addresses and
 * its own interfaces on host control or published DevTools ports
 * (`LOOPBACK_TARGET_REFUSED_CODE`), and dials only the checked address.
 *
 * The client refuses any tunnel stream locally unless the host advertised
 * `SESSION_CAPABILITY_TUNNEL_STREAMS` in that session's `openAck`; method
 * presence comes from the negotiated manifest, so the phone shows the action
 * only when both verbs and the stream are there, and the desktop enters
 * whole-partition home egress only when `egressTunnel.open` is supported.
 */
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  EGRESS_TUNNEL_OPEN_METHOD,
  hostTunnelClientFrameSchema,
  hostTunnelServerFrameSchema,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  LOOPBACK_TUNNEL_OPEN_METHOD,
} from "@traycer/protocol/host/tunnel-stream";

export const LOOPBACK_GRANT_CREATE_METHOD = "loopbackGrant.create";
export const LOOPBACK_GRANT_RELEASE_METHOD = "loopbackGrant.release";

/**
 * FATAL `code` when the grant a stream names is unknown, released, ended by
 * revocation or by its session's end, or held for another task. Also the
 * reset code when a release or revocation closes an open stream. The phone
 * reads it as "this grant is dead": create another or tear the view down.
 */
export const LOOPBACK_GRANT_GONE_CODE = "LOOPBACK_GRANT_GONE";

/**
 * FATAL `code` when the fresh edit-access check for this stream failed. The
 * grant ends with it, so the next stream gets {@link LOOPBACK_GRANT_GONE_CODE}.
 */
export const LOOPBACK_NO_EDIT_ACCESS_CODE = "LOOPBACK_NO_EDIT_ACCESS";

/**
 * FATAL `code` when the stream names a port the host refuses (one of its own
 * control ports, or a published DevTools port) or one nothing answers on, in
 * the family or families its `address` names. Fails this connection only; on
 * `loopbackTunnel.open` the grant stays.
 */
export const LOOPBACK_TARGET_REFUSED_CODE = "LOOPBACK_TARGET_REFUSED";

/**
 * FATAL `code` when the edit-access check could not be made at all (the cloud
 * unreachable, egress refused). Fails this connection only; the grant stays.
 * An outage is not a refusal, so it must read as neither of those.
 */
export const LOOPBACK_ACCESS_UNAVAILABLE_CODE = "LOOPBACK_ACCESS_UNAVAILABLE";

/**
 * FATAL `code` on `loopbackTunnel.openForSession` when the session it rides
 * may not use this computer now. In practice the host is closing that session
 * at the same moment.
 */
export const LOOPBACK_NOT_ADMITTED_CODE = "LOOPBACK_NOT_ADMITTED";

export const loopbackPortSchema = lazySchema(() =>
  z.number().int().min(1).max(65_535),
);

const loopbackGrantIdSchema = lazySchema(() => z.string().min(1).max(256));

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

export const loopbackGrantCreateRequestSchema = lazySchema(() =>
  z
    .object({
      /** The task whose browser authority admits the grant. */
      epicId: z.string().min(1),
    })
    .strict(),
);
export type LoopbackGrantCreateRequest = z.infer<
  typeof loopbackGrantCreateRequestSchema
>;

/**
 * Why the host issued no grant. A user without edit access is `forbidden`, an
 * ordinary answer; a check the host could not make is an RPC error instead.
 * `too_many` is the per-session grant cap, which a phone releasing each view's
 * grant as it closes never reaches.
 */
export const loopbackGrantRefusalReasonSchema = lazySchema(() =>
  z.enum(["forbidden", "too_many"]),
);
export type LoopbackGrantRefusalReason = z.infer<
  typeof loopbackGrantRefusalReasonSchema
>;

export const loopbackGrantCreateResponseSchema = lazySchema(() =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), grantId: loopbackGrantIdSchema }).strict(),
    z
      .object({
        ok: z.literal(false),
        reason: loopbackGrantRefusalReasonSchema,
      })
      .strict(),
  ]),
);
export type LoopbackGrantCreateResponse = z.infer<
  typeof loopbackGrantCreateResponseSchema
>;

export const loopbackGrantCreateV10 = defineRpcContract({
  method: LOOPBACK_GRANT_CREATE_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: loopbackGrantCreateRequestSchema,
  responseSchema: loopbackGrantCreateResponseSchema,
});

export const loopbackGrantReleaseRequestSchema = lazySchema(() =>
  z.object({ grantId: loopbackGrantIdSchema }).strict(),
);
export type LoopbackGrantReleaseRequest = z.infer<
  typeof loopbackGrantReleaseRequestSchema
>;

/** `false` for a grant this session does not hold: unknown, already ended, or another session's. */
export const loopbackGrantReleaseResponseSchema = lazySchema(() =>
  z.object({ released: z.boolean() }).strict(),
);
export type LoopbackGrantReleaseResponse = z.infer<
  typeof loopbackGrantReleaseResponseSchema
>;

export const loopbackGrantReleaseV10 = defineRpcContract({
  method: LOOPBACK_GRANT_RELEASE_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: loopbackGrantReleaseRequestSchema,
  responseSchema: loopbackGrantReleaseResponseSchema,
});

/**
 * `epicId` rides at the top level, as on `host.tunnel.open`; the host's grant
 * service is its only reader, and one that is not the grant's task is refused
 * as {@link LOOPBACK_GRANT_GONE_CODE}.
 */
export const loopbackTunnelOpenRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1),
      grantId: loopbackGrantIdSchema,
      /** The loopback port on the host this connection reaches. */
      port: loopbackPortSchema,
      address: loopbackAddressSchema,
    })
    .strict(),
);
export type LoopbackTunnelOpenRequest = z.infer<
  typeof loopbackTunnelOpenRequestSchema
>;

export const loopbackTunnelOpenV10 = defineStreamRpcContract({
  method: LOOPBACK_TUNNEL_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: loopbackTunnelOpenRequestSchema,
  serverFrameSchema: hostTunnelServerFrameSchema,
  clientFrameSchema: hostTunnelClientFrameSchema,
});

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

export const EGRESS_HOST_MAX_CHARS = 255;

export const egressTunnelOpenRequestSchema = lazySchema(() =>
  z
    .object({
      /**
       * Destination DNS name or IP literal, as the page named it (never
       * resolved by the client).
       */
      host: z.string().min(1).max(EGRESS_HOST_MAX_CHARS),
      /** Destination TCP port on the target host. */
      port: loopbackPortSchema,
    })
    .strict(),
);
export type EgressTunnelOpenRequest = z.infer<
  typeof egressTunnelOpenRequestSchema
>;

export const egressTunnelOpenV10 = defineStreamRpcContract({
  method: EGRESS_TUNNEL_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: egressTunnelOpenRequestSchema,
  serverFrameSchema: hostTunnelServerFrameSchema,
  clientFrameSchema: hostTunnelClientFrameSchema,
});
