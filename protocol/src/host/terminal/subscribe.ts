import {
  openViewBindingSchema,
  openViewConfirmationSchema,
} from "@traycer/protocol/host/open-view";
/**
 * `terminal.subscribe@1.8` - versioned streaming-RPC contract for a single
 * host-owned terminal (PTY) session. `terminal.subscribe@1.0`/`@1.1`/`@1.2`
 * (frozen, near the bottom of this file) are the exact shapes shipped before
 * ack-credit, binary framing, and live session metadata respectively; each
 * minor only adds on top of the last, additively, so a newer app still bridges
 * to an older host. Streams have no cross-major downgrade bridge (see
 * `stream-compat.ts`'s `canBridgeStream()`) - a major mismatch is a hard
 * incompatibility, not a fallback - so once a method ships, its major must
 * never move again, only additive minors.
 *
 * Multiple clients may attach to the same `sessionId` simultaneously. Every
 * subscriber sees the same `data`/`binaryData` fanout from the PTY. The host
 * enforces `effectiveCols = min(cols across attached presentation viewers)`
 * (and rows similarly) so no viewer's grid overflows; whenever the effective
 * size changes, the host broadcasts a `resized` server frame and every client
 * locks its xterm to those dimensions. A `cache` attachment (see `@1.6`
 * below) holds a size and never counts toward it.
 *
 * The open request MUST carry the client's current `cols`/`rows` so the
 * `min()` recompute on attach completes before the initial `snapshot` is
 * sent. `actionAck` frames are addressed only to the sender - other clients
 * see only the resulting `data`/`binaryData` echo.
 *
 * `ack` (`@1.1`): the client reports bytes actually parsed by its terminal
 * engine (not just received off the socket), coalesced client-side. The host
 * folds outstanding unacked bytes into its own backpressure signal alongside
 * `bufferedAmount`, so a slow renderer parse loop (not just a slow socket)
 * also mutes instead of growing xterm.js's internal write buffer unbounded.
 * Gated on the negotiated minor: a `1.0` client never sends it, and the host
 * must not treat the absence of acks from a `1.0` connection as "behind".
 *
 * `snapshot.ackCreditSupported` (`@1.1`) is the client-side half of that
 * gate: a capability sentinel, same pattern as `chat.subscribe@1.1`'s
 * `backgroundItems`. The renderer only knows its own negotiated minor
 * indirectly (through whichever contract the transport bridged to), so it
 * waits for the host to confirm ack-credit support on the snapshot before
 * ever sending an `ack` frame. Without this, a client bridged down to a
 * `1.0` host would still emit `ack` frames the old host's frame schema can't
 * parse - harmless (the connection doesn't fatal-close), but a steady stream
 * of malformed-frame warnings server-side.
 *
 * `binaryData`/`binarySnapshot` (`@1.2`): the wire twins of `data`/`snapshot`
 * that carry their payload as a paired binary WS frame (the transport's
 * existing `hasBinaryPayload` mechanism - see `epic.subscribe`'s `update`
 * frame for the established pattern) instead of a JSON string field. This
 * kills the 3-6x JSON-escaping tax on ANSI-heavy output, and xterm.js accepts
 * `Uint8Array` directly so the renderer skips re-decoding it back to a JS
 * string. These are ADDITIVE new variants, not a change to `data`/`snapshot`
 * - the framework rejects a minor bump that drops a field or variant (see
 * `versioned-stream-rpc.ts`'s `assertSchemaCompatibility`), so a `1.2` host
 * still sends plain `data`/`snapshot` to any subscriber that only negotiated
 * `1.0`/`1.1`, and only sends the binary twins to a `1.2`+ subscriber.
 * `binarySnapshot` has no `ackCreditSupported` field: receiving it at all
 * already proves the connection negotiated `1.2`, which implies `1.1`'s
 * ack-credit support, so the sentinel would always read `true`.
 *
 * `sessionUpdated` (`@1.3`): a lightweight metadata push for fields that can
 * change while the PTY keeps running, currently the host-observed foreground
 * process name and user title. Byte streams remain on `data`/`binaryData`.
 *
 * `terminal.subscribe@1.4` (bottom of this file, alongside its own frame
 * schema): scope-bearing session info for the terminal major-2 unary
 * contracts. See the explicit compatibility deviation at that schema.
 *
 * `terminal.subscribe@1.5`: adds live `currentCwd` to the nested session
 * metadata. The host initializes it to launch `cwd` and updates it only when
 * the shell emits a supported current-directory OSC sequence.
 *
 * `terminal.subscribe@1.6`: adds open-request `viewer: "presentation" | "cache"`.
 * Intent is open-frame-only — there is no client frame to restate it. A
 * lease-state change reopens the stream. Absent ⇒ `presentation` (today's
 * behavior: every attachment counts as a GUI viewer). `cache` is a
 * warm-reattach attachment with no attention claim; only `presentation`
 * attachments gate host reap (`viewersAbsentSince`). Degrade: a 1.5-or-older
 * peer's open schema strips `viewer`, so an old host treats every subscriber
 * as a presentation viewer — the compatible failure mode.
 *
 * `terminal.subscribe@1.7`: adds the client frame `viewer`, which restates
 * that intent on the live stream. A view that stays mounted while it goes on
 * and off screen (a collapsed panel, a background tab) changes intent far
 * more often than a lease does, and a reopen costs it a full snapshot replay
 * each time. The host applies the frame exactly as it would a detach of the
 * old intent and an attach of the new one: the grid, the `resized` broadcast
 * and the unwatched clock all follow. A host that negotiated 1.7 also sizes
 * the grid from `presentation` attachments only, so the minor is the client's
 * evidence for both. Fire-and-forget, no `actionAck`. Degrade: a client on a
 * 1.6-or-older connection must not send it (that host's frame schema cannot
 * parse it) and keeps the intent its open request carried.
 *
 * `terminal.subscribe@1.8`: adds the server frame `viewers`, the distinct people with a
 * `presentation` attachment (receiver included, by `userId`); never a `cache` attachment,
 * an agent or a host-to-host session. Sent after the first snapshot and on every change,
 * each replacing the last; no frame means unknown, never nobody.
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

// Generous upper bound on one coalesced `ack` batch. A conforming client's
// largest single accounted unit is a `MAX_SNAPSHOT_BYTES`-capped (2 MB)
// snapshot or a `CATCHUP_CAP_BYTES`-capped (1 MB) catch-up/live chunk, plus
// its own coalescing window - nowhere close to this. Rejects a wildly
// wrong/malformed report at the schema boundary rather than silently
// zeroing the ack-credit tally for an implausible amount.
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
      // Ack-credit capability sentinel (`@1.1`) - see the file-level doc
      // comment. Optional (not just absent on `1.0`) for the same
      // rolling-update robustness reason as `chat.subscribe@1.1`'s
      // `backgroundItems`: the renderer must treat a missing value as "not
      // supported", never as "assume supported".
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
      // NB: the exit *reason* lives on the session info (snapshot), not here.
      // A reap only fires with zero attached viewers, so a `reaped` exit is
      // never delivered as a live exit frame - it is observed on reattach via
      // `snapshot.session.exitReason`. Keeping the reason off the frozen
      // stream frame avoids retroactively widening an already-shipped minor.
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

// `terminal.subscribe@1.3` (current major-1 latest) - extends V12 with
// `sessionUpdated`.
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
 * `terminal.subscribe@1.7` client frames: everything a 1.6 client sends, plus
 * `viewer`. A separate schema rather than a new arm on the one above, which
 * the released 1.1-1.6 contracts bind and must keep parsing exactly as they
 * shipped.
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

// `terminal.subscribe@1.5` is the current scope-bearing shape. The only wire
// addition is required `currentCwd` inside the three variants that carry a
// session. V1.4 remains frozen above; the host explicitly projects session
// info for each negotiated minor.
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

export const terminalSubscribeV19 = defineStreamRpcContract({
  method: terminalSubscribeV18.method,
  schemaVersion: { major: 1, minor: 9 } as const,
  openRequestSchema: lazySchema(() =>
    terminalSubscribeV18.openRequestSchema.extend({
      opening: openViewBindingSchema.optional(),
    }),
  ),
  serverFrameSchema: lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...terminalSubscribeV18.serverFrameSchema.options,
      openViewConfirmationSchema,
    ]),
  ),
  clientFrameSchema: terminalSubscribeV18.clientFrameSchema,
});
