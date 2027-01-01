/**
 * Keep terminal.subscribe on major 1. Streams cannot bridge majors. Extend by
 * additive minors and project frames to the negotiated version.
 *
 * Subscribers share PTY output. Only the sender gets actionAck. Open with
 * current cols and rows so the host can size a live PTY before the snapshot.
 * It takes each dimension's minimum across presentation viewers. Cache
 * viewers do not constrain the grid. With none presenting, the size stays
 * unchanged. Clients follow resized broadcasts.
 *
 * 1.1 adds coalesced ack credit for bytes parsed by the terminal. The host
 * considers unacknowledged bytes alongside bufferedAmount so slow parsers also
 * trigger backpressure. Never expect acks on 1.0. Wait for
 * snapshot.ackCreditSupported before sending acks to a text peer.
 * 1.2 adds binaryData and binarySnapshot, each paired with a binary WebSocket
 * frame. Raw bytes avoid JSON escaping and go directly to xterm. A binary
 * snapshot implies ack support. Keep text data and snapshot for 1.0–1.1.
 * 1.3 adds sessionUpdated for metadata such as foreground process and title.
 * Output stays on data or binaryData.
 * 1.4 uses scope for the nested session. See the compatibility exception
 * beside terminalSubscribeServerFrameSchemaV14.
 * 1.5 adds currentCwd, initially the launch directory and updated by supported
 * shell OSC sequences.
 *
 * 1.6 adds viewer intent at open. Older hosts strip it and count every
 * attachment as presentation, the default. Cache keeps a warm connection
 * without preventing idle reap. Changing intent on 1.6 requires reopening.
 * 1.7 permits live viewer changes without replaying a snapshot. Never send
 * a viewer frame on an earlier minor. Treat it as detach and reattach for
 * sizing, resized broadcasts and the unwatched clock, with no actionAck.
 * Negotiating 1.7 guarantees presentation-only sizing.
 * 1.8 sends viewers after the initial snapshot and on change. Each list
 * replaces the previous one. Count distinct presentation users by userId,
 * including the receiver if presenting. Exclude cache, agents and host-to-host
 * sessions. A missing list means the viewer count is unknown.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  canonicalTerminalSessionInfoSchema,
  canonicalTerminalSessionInfoWithCurrentCwdSchema,
  terminalSessionInfoSchema,
} from "@traycer/protocol/host/terminal/unary-schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

const sessionReferenceFields = {
  sessionId: lazySchema(() => z.string()),
} as const;

const ownerActionFrameFields = {
  ...textFrameFields,
  ...sessionReferenceFields,
  clientActionId: lazySchema(() => z.string()),
} as const;

export const terminalSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({
    sessionId: z.string(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
);
export type TerminalSubscribeOpenRequest = z.infer<
  typeof terminalSubscribeOpenRequestSchema
>;

export const terminalSubscribeViewerSchema = lazySchema(() =>
  z.enum(["presentation", "cache"]),
);
export type TerminalSubscribeViewer = z.infer<
  typeof terminalSubscribeViewerSchema
>;

/**
 * `terminal.subscribe@1.6` open request. `viewer` defaults to `presentation`
 * so a 1.6 parse of a 1.5-shaped open is byte-identical to today's attach.
 */
export const terminalSubscribeOpenRequestSchemaV16 = lazySchema(() =>
  terminalSubscribeOpenRequestSchema.extend({
    viewer: terminalSubscribeViewerSchema.default("presentation"),
  }),
);
export type TerminalSubscribeOpenRequestV16 = z.infer<
  typeof terminalSubscribeOpenRequestSchemaV16
>;

export const terminalActionSchema = lazySchema(() =>
  z.enum(["write", "resize"]),
);
export type TerminalAction = z.infer<typeof terminalActionSchema>;

export const terminalActionAckStatusSchema = lazySchema(() =>
  z.enum(["accepted", "rejected"]),
);
export type TerminalActionAckStatus = z.infer<
  typeof terminalActionAckStatusSchema
>;

const binaryFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(true)),
} as const;

// Allow coalescing beyond the 2 MiB snapshot and 1 MiB catch-up caps. Reject
// implausible reports before they can erase outstanding credit.
const MAX_ACK_BYTES = 8 * 1024 * 1024;

// ─── Frozen `terminal.subscribe@1.1` server-frame shape (as shipped before
// binary framing) - shared by the `1.0` and `1.1` contracts below, neither of
// which ever sees `binaryData`/`binarySnapshot`. ──────────────────────────
const terminalSubscribeServerFrameSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...sessionReferenceFields,
      session: terminalSessionInfoSchema,
      // Rolling scrollback bytes the renderer feeds straight into xterm via
      // `term.write(scrollback)`. The `session.cols`/`rows` already reflect the
      // post-`min()` effective size after this client attached.
      scrollback: z.string(),
      // Missing during a rolling update means unsupported.
      ackCreditSupported: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("data"),
      ...textFrameFields,
      ...sessionReferenceFields,
      chunk: z.string(),
    }),
    z.object({
      kind: z.literal("resized"),
      ...textFrameFields,
      ...sessionReferenceFields,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("exit"),
      ...textFrameFields,
      ...sessionReferenceFields,
      exitCode: z.number().int(),
      // Keep exit frozen. Read exitReason from the snapshot on reattach or
      // from sessionUpdated before exit where supported. Setup terminals
      // can be reaped while viewers are still attached.
    }),
    z.object({
      kind: z.literal("actionAck"),
      ...textFrameFields,
      ...sessionReferenceFields,
      clientActionId: z.string(),
      action: terminalActionSchema,
      status: terminalActionAckStatusSchema,
      reason: z.string().nullable(),
      code: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);

const terminalSubscribeServerFrameSchemaV12 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...terminalSubscribeServerFrameSchemaV11.def.options,
    z.object({
      kind: z.literal("binarySnapshot"),
      ...binaryFrameFields,
      ...sessionReferenceFields,
      session: terminalSessionInfoSchema,
      // No `scrollback` field - the bytes arrive as the paired binary WS frame.
    }),
    z.object({
      kind: z.literal("binaryData"),
      ...binaryFrameFields,
      ...sessionReferenceFields,
      // No `chunk` field - the bytes arrive as the paired binary WS frame.
    }),
  ]),
);

// `terminal.subscribe@1.3` adds `sessionUpdated`.
export const terminalSubscribeServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...terminalSubscribeServerFrameSchemaV12.def.options,
    z.object({
      kind: z.literal("sessionUpdated"),
      ...textFrameFields,
      ...sessionReferenceFields,
      session: terminalSessionInfoSchema,
    }),
  ]),
);
export type TerminalSubscribeServerFrame = z.infer<
  typeof terminalSubscribeServerFrameSchema
>;

export const terminalSubscribeClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("write"),
      ...ownerActionFrameFields,
      data: z.string(),
    }),
    z.object({
      kind: z.literal("resize"),
      ...ownerActionFrameFields,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
    z.object({
      kind: z.literal("ack"),
      ...textFrameFields,
      ...sessionReferenceFields,
      // Bytes the client's terminal engine has actually parsed since its last
      // `ack` (coalesced client-side, not one frame per chunk). No
      // `clientActionId` - unlike `write`/`resize` this is a fire-and-forget
      // credit signal, not a tracked user action.
      bytes: z.number().int().nonnegative().max(MAX_ACK_BYTES),
    }),
  ]),
);
export type TerminalSubscribeClientFrame = z.infer<
  typeof terminalSubscribeClientFrameSchema
>;

/**
 * Keep viewer separate so released 1.1–1.6 client frames stay frozen.
 */
export const terminalSubscribeClientFrameSchemaV17 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...terminalSubscribeClientFrameSchema.def.options,
    z.object({
      kind: z.literal("viewer"),
      ...textFrameFields,
      ...sessionReferenceFields,
      viewer: terminalSubscribeViewerSchema,
    }),
  ]),
);
export type TerminalSubscribeClientFrameV17 = z.infer<
  typeof terminalSubscribeClientFrameSchemaV17
>;

// `terminal.subscribe@1.4` deliberately replaces the nested `session` shape
// from `epicId` to `scope`, even though the general minor-version rule is
// additive. This is wire-safe because TerminalSessionManager emits frames for
// the negotiated version: <=1.3 subscribers receive the frozen epicId shape,
// and only 1.4 subscribers can receive independent-scope sessions. The
// versioned-stream checker does not recurse into nested object schemas, so it
// cannot enforce this exception. Do not use this as a general minor-bump
// precedent.
export const terminalSubscribeServerFrameSchemaV14 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...sessionReferenceFields,
      session: canonicalTerminalSessionInfoSchema,
      scrollback: z.string(),
      ackCreditSupported: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("data"),
      ...textFrameFields,
      ...sessionReferenceFields,
      chunk: z.string(),
    }),
    z.object({
      kind: z.literal("resized"),
      ...textFrameFields,
      ...sessionReferenceFields,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("exit"),
      ...textFrameFields,
      ...sessionReferenceFields,
      exitCode: z.number().int(),
    }),
    z.object({
      kind: z.literal("actionAck"),
      ...textFrameFields,
      ...sessionReferenceFields,
      clientActionId: z.string(),
      action: terminalActionSchema,
      status: terminalActionAckStatusSchema,
      reason: z.string().nullable(),
      code: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
    z.object({
      kind: z.literal("binarySnapshot"),
      ...binaryFrameFields,
      ...sessionReferenceFields,
      session: canonicalTerminalSessionInfoSchema,
    }),
    z.object({
      kind: z.literal("binaryData"),
      ...binaryFrameFields,
      ...sessionReferenceFields,
    }),
    z.object({
      kind: z.literal("sessionUpdated"),
      ...textFrameFields,
      ...sessionReferenceFields,
      session: canonicalTerminalSessionInfoSchema,
    }),
  ]),
);
export type TerminalSubscribeServerFrameV14 = z.infer<
  typeof terminalSubscribeServerFrameSchemaV14
>;

// Project session info per negotiated minor. From 1.5 all three session
// variants require currentCwd. Keep 1.4 frozen.
export const terminalSubscribeServerFrameSchemaV15 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...sessionReferenceFields,
      session: canonicalTerminalSessionInfoWithCurrentCwdSchema,
      scrollback: z.string(),
      ackCreditSupported: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("data"),
      ...textFrameFields,
      ...sessionReferenceFields,
      chunk: z.string(),
    }),
    z.object({
      kind: z.literal("resized"),
      ...textFrameFields,
      ...sessionReferenceFields,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("exit"),
      ...textFrameFields,
      ...sessionReferenceFields,
      exitCode: z.number().int(),
    }),
    z.object({
      kind: z.literal("actionAck"),
      ...textFrameFields,
      ...sessionReferenceFields,
      clientActionId: z.string(),
      action: terminalActionSchema,
      status: terminalActionAckStatusSchema,
      reason: z.string().nullable(),
      code: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
    z.object({
      kind: z.literal("binarySnapshot"),
      ...binaryFrameFields,
      ...sessionReferenceFields,
      session: canonicalTerminalSessionInfoWithCurrentCwdSchema,
    }),
    z.object({
      kind: z.literal("binaryData"),
      ...binaryFrameFields,
      ...sessionReferenceFields,
    }),
    z.object({
      kind: z.literal("sessionUpdated"),
      ...textFrameFields,
      ...sessionReferenceFields,
      session: canonicalTerminalSessionInfoWithCurrentCwdSchema,
    }),
  ]),
);
export type TerminalSubscribeServerFrameV15 = z.infer<
  typeof terminalSubscribeServerFrameSchemaV15
>;

// `terminal.subscribe@1.8`: every 1.5 frame plus `viewers` (see the header).
export const terminalSubscribeServerFrameSchemaV18 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...terminalSubscribeServerFrameSchemaV15.options,
    z.object({
      kind: z.literal("viewers"),
      ...textFrameFields,
      ...sessionReferenceFields,
      viewers: z.array(z.object({ userId: z.string() }).readonly()).readonly(),
    }),
  ]),
);
export type TerminalSubscribeServerFrameV18 = z.infer<
  typeof terminalSubscribeServerFrameSchemaV18
>;

export const terminalSubscribeV18 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 8 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchemaV16,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV18,
  clientFrameSchema: terminalSubscribeClientFrameSchemaV17,
});

export const terminalSubscribeV17 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 7 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchemaV16,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV15,
  clientFrameSchema: terminalSubscribeClientFrameSchemaV17,
});

export const terminalSubscribeV16 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchemaV16,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV15,
  clientFrameSchema: terminalSubscribeClientFrameSchema,
});

export const terminalSubscribeV15 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchema,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV15,
  clientFrameSchema: terminalSubscribeClientFrameSchema,
});

export const terminalSubscribeV14 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchema,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV14,
  clientFrameSchema: terminalSubscribeClientFrameSchema,
});

export const terminalSubscribeV13 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchema,
  serverFrameSchema: terminalSubscribeServerFrameSchema,
  clientFrameSchema: terminalSubscribeClientFrameSchema,
});

export const terminalSubscribeV12 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchema,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV12,
  clientFrameSchema: terminalSubscribeClientFrameSchema,
});

export const terminalSubscribeV11 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchema,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV11,
  clientFrameSchema: terminalSubscribeClientFrameSchema,
});

// ─── Frozen `terminal.subscribe@1.0` shape (as shipped before ack-credit) ──

const terminalSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("write"),
      ...ownerActionFrameFields,
      data: z.string(),
    }),
    z.object({
      kind: z.literal("resize"),
      ...ownerActionFrameFields,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
  ]),
);

export const terminalSubscribeV10 = defineStreamRpcContract({
  method: "terminal.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: terminalSubscribeOpenRequestSchema,
  serverFrameSchema: terminalSubscribeServerFrameSchemaV11,
  clientFrameSchema: terminalSubscribeClientFrameSchemaV10,
});
