/**
 * `host.tunnel.open@1.0` - a bidirectional byte stream between two hosts, the
 * transport a port forward rides on. Host-to-host only: the dialing host
 * subscribes, the accepting host authorizes the named lease PER STREAM and
 * answers `accept` or a typed per-stream FATAL.
 *
 * Frames, both directions unless noted:
 *  - `accept` (server only): the lease was authorized; the opener may send.
 *  - `data`: one slice of the byte stream in the binary payload, at most
 *    `TUNNEL_MAX_DATA_BYTES` so it always rides ONE unchunked mux frame and is
 *    delivered as it arrives, never reassembled.
 *  - `credit`: reopens the sender's window by `credits` data frames; sent as
 *    the receiver's consumer actually drains, which is what makes the window
 *    end-to-end backpressure rather than transport accounting.
 *  - `end`: half-close; no more `data` follows in this direction.
 *  - `finished` (server only): the accepting side has received the opener's
 *    `end` and sent its own. Per-stream FIFO puts it after every byte the
 *    acceptor sent, and from an honest peer it proves the opener's last byte
 *    arrived. The opener does not take that on trust: it honours `finished`
 *    only once its own `end` is sent, the peer's `end` is received, and
 *    nothing of its own is left unsent - neither held in the endpoint NOR
 *    still queued in the session's scheduler - because the CLOSE that follows
 *    purges whatever is queued. Anything earlier is a protocol violation.
 *
 * No frame on a tunnel stream may be chunked or exceed one chunk, whatever
 * its mux type: data frames never need to, and a chunked CLOSE or FATAL would
 * accumulate in the reassembler exactly as a chunked data frame would.
 *
 * Reset is the stream's own CLOSE / FATAL from either side. The windowing both
 * peers must agree on lives in `host-transport/remote/tunnel-stream.ts`.
 *
 * Brand-new method, unknown to every host shipped before it: a dialer reads
 * `SESSION_CAPABILITY_TUNNEL_STREAMS` and the stream manifest at `openAck` and
 * refuses locally, so there is no degrade.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const HOST_TUNNEL_OPEN_METHOD = "host.tunnel.open";

/**
 * The phone's loopback stream (`loopback-tunnel.ts`). Declared here rather
 * than there, as the session-admitted one below is, because both ride these
 * frames and this window: every predicate below that names
 * `host.tunnel.open` names them too.
 */
export const LOOPBACK_TUNNEL_OPEN_METHOD = "loopbackTunnel.open";

/**
 * A desktop's real tabs' loopback stream (`loopback-tunnel.ts`): the same
 * frames and window, admitted by the session rather than by a grant.
 */
export const LOOPBACK_SESSION_TUNNEL_OPEN_METHOD =
  "loopbackTunnel.openForSession";

/**
 * A desktop's real tabs' home-egress stream (`loopback-tunnel.ts`): the same
 * frames and window, admitted by the session rather than by a grant, for
 * non-loopback TCP targets resolved at the home computer.
 */
export const EGRESS_TUNNEL_OPEN_METHOD = "egressTunnel.open";

/**
 * Whether a stream of `method` is a byte tunnel: it carries these frames and
 * runs the per-stream window of `host-transport/remote/tunnel-stream.ts`, so
 * a dialer must not open one against a host that did not advertise
 * `SESSION_CAPABILITY_TUNNEL_STREAMS`.
 */
export function streamMethodIsTunnel(method: string): boolean {
  return (
    method === HOST_TUNNEL_OPEN_METHOD ||
    method === LOOPBACK_TUNNEL_OPEN_METHOD ||
    method === LOOPBACK_SESSION_TUNNEL_OPEN_METHOD ||
    method === EGRESS_TUNNEL_OPEN_METHOD
  );
}

/**
 * Whether NO frame on a stream of `method` may be chunked or exceed one
 * chunk - its data, and its CLOSE / FATAL alike. Both peers check this before
 * reassembly (`unchunkedStreamFrameViolation` in `chunking.ts`) and reset the
 * STREAM, never the session, on a violation.
 */
export function streamMethodForbidsChunking(method: string): boolean {
  return streamMethodIsTunnel(method);
}

export const hostTunnelOpenRequestSchema = lazySchema(() =>
  z.object({
    /** The task the lease belongs to; the accepting host checks editor access on it. */
    epicId: z.string().min(1),
    /** The live lease this stream claims; re-checked per stream, not per session. */
    leaseId: z.string().min(1),
  }),
);
export type HostTunnelOpenRequest = z.infer<typeof hostTunnelOpenRequestSchema>;

const tunnelDataFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("data"),
    hasBinaryPayload: z.literal(true),
  }),
);

const tunnelCreditFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("credit"),
    hasBinaryPayload: z.literal(false),
    credits: z.number().int().positive(),
  }),
);

const tunnelEndFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("end"),
    hasBinaryPayload: z.literal(false),
  }),
);

const tunnelAcceptFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("accept"),
    hasBinaryPayload: z.literal(false),
  }),
);

const tunnelFinishedFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("finished"),
    hasBinaryPayload: z.literal(false),
  }),
);

export const hostTunnelServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    tunnelAcceptFrameSchema,
    tunnelFinishedFrameSchema,
    tunnelDataFrameSchema,
    tunnelCreditFrameSchema,
    tunnelEndFrameSchema,
  ]),
);
export type HostTunnelServerFrame = z.infer<typeof hostTunnelServerFrameSchema>;

export const hostTunnelClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    tunnelDataFrameSchema,
    tunnelCreditFrameSchema,
    tunnelEndFrameSchema,
  ]),
);
export type HostTunnelClientFrame = z.infer<typeof hostTunnelClientFrameSchema>;

export const hostTunnelOpenV10 = defineStreamRpcContract({
  method: HOST_TUNNEL_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: hostTunnelOpenRequestSchema,
  serverFrameSchema: hostTunnelServerFrameSchema,
  clientFrameSchema: hostTunnelClientFrameSchema,
});
