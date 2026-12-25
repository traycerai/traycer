/**
 * Everything but loopback that a page of another computer asks for, sent out
 * through that computer: one byte stream per proxied connection of a page a
 * desktop draws in a real tab. Loopback goes over `loopbackTunnel.openForSession`
 * (`loopback-tunnel.ts`), whose contract promises that it reaches nothing else.
 *
 * One stream, `pageEgress.openForSession`, optional. Only a computer whose
 * outgoing traffic is governed by its own gateway offers it; the page's
 * traffic then meets the same policy, keys and connectors as everything else
 * that leaves there, and the name is resolved there. Its frames and window are
 * `host.tunnel.open`'s exactly (`tunnel-stream.ts`).
 *
 * Admission is the loopback stream's: the session it rides, read in memory at
 * every stream. A stream ends with its session.
 */
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  hostTunnelClientFrameSchema,
  hostTunnelServerFrameSchema,
  PAGE_EGRESS_OPEN_METHOD,
} from "@traycer/protocol/host/tunnel-stream";

/**
 * FATAL `code` when the session the stream rides may not use this computer
 * now. In practice the host is closing that session at the same moment.
 */
export const EGRESS_NOT_ADMITTED_CODE = "EGRESS_NOT_ADMITTED";

/**
 * FATAL `code` when the computer does not let its traffic go there: its
 * network policy refuses the site, a connection's site does not offer the
 * port, or the connection ends on one of the computer's own control or
 * DevTools ports. Fails this connection only.
 */
export const EGRESS_DENIED_CODE = "EGRESS_DENIED";

/** FATAL `code` when the site did not answer. Fails this connection only. */
export const EGRESS_UNREACHABLE_CODE = "EGRESS_UNREACHABLE";

/**
 * FATAL `code` while the computer has not received its network configuration
 * yet, just after it started. Fails this connection only; a later one works.
 */
export const EGRESS_NOT_READY_CODE = "EGRESS_NOT_READY";

export const pageEgressOpenForSessionRequestSchema = lazySchema(() =>
  z
    .object({
      /** A host name or an address, an IPv6 one without brackets. */
      host: z.string().min(1).max(255),
      port: z.number().int().min(1).max(65_535),
    })
    .strict(),
);
export type PageEgressOpenForSessionRequest = z.infer<
  typeof pageEgressOpenForSessionRequestSchema
>;

export const pageEgressOpenForSessionV10 = defineStreamRpcContract({
  method: PAGE_EGRESS_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: pageEgressOpenForSessionRequestSchema,
  serverFrameSchema: hostTunnelServerFrameSchema,
  clientFrameSchema: hostTunnelClientFrameSchema,
});
