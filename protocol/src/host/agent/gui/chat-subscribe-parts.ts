import {
  RANGE_REQUEST_ID_MAX_CHARS,
  RANGE_REQUEST_ID_PATTERN,
} from "./subscribe-windowed";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const CHAT_SUBSCRIBE_PARTS_MINOR = 76;
export const CHAT_PART_FRAME_BYTES = 600_000;
export const CHAT_PART_TRANSFER_LIMIT = 8;
export const CHAT_PART_MAX_CREDIT = 8 * 1024 * 1024;

// Zero is a valid state watermark, never an attachment or transfer identity.
const count = lazySchema(() => z.number().int().nonnegative());
const id = lazySchema(() => z.number().int().positive());
const credit = lazySchema(() => count.max(CHAT_PART_MAX_CREDIT));

export const chatPartOfferSchema = lazySchema(() =>
  z
    .strictObject({
      attempt: id,
      maxFrameBytes: id.min(4096).max(CHAT_PART_FRAME_BYTES),
      credit: credit.min(4096),
    })
    .refine((o) => o.maxFrameBytes <= o.credit),
);
export type ChatPartOffer = z.infer<typeof chatPartOfferSchema>;

// A transfer can observe a cut without advancing Applied. Only bootstrap
// and a contiguous interval of state effects can advance it. Existing
// state frames are the UTF-8 body of an effect, never an unsequenced push.
// Each action result consumes a state sequence of its own, including a
// refusal with no other changes. Queue it behind the bootstrap commit.
// Never also send the ordinary actionAck on an accepted parts stream.
const purpose = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("snapshot"), through: count }),
    z
      .strictObject({
        type: z.literal("state"),
        first: id,
        through: id,
        continuation: z
          .strictObject({
            kind: z.enum(["skeletonChunk", "accumulatedChanges"]),
            epoch: count,
          })
          .optional(),
      })
      .refine((s) => s.first <= s.through),
    // Every subsequent snapshot, including an auxiliary refresh, is a
    // single state effect captured after through - 1. It cannot skip an
    // independent action or overwrite a later publication.
    z.strictObject({
      type: z.literal("resnapshot"),
      through: id,
      // Only a promised index rebuild can assume the pending repair lease.
      rebuild: z.literal(true).optional(),
    }),
    z.strictObject({ type: z.literal("opening"), at: count }),
    // The store must own the correct deadline before the answer is complete.
    z.strictObject({
      type: z.enum(["range", "repair"]),
      requestId: z
        .string()
        .min(1)
        .max(RANGE_REQUEST_ID_MAX_CHARS)
        .regex(RANGE_REQUEST_ID_PATTERN),
      at: count,
    }),
  ]),
);

const begin = lazySchema(() =>
  z.strictObject({
    purpose,
    // A held reference can expand beyond the bytes supplied. Absent bounds
    // conservatively reserve the full wire extent.
    projectedBytes: id.optional(),
    // Total transport and envelope overhead of unique fragments. Without
    // an explicit bound reserve 64 KiB and reject any excess.
    framingBytes: id.optional(),
    installBytes: count.optional(),
    objects: id,
    bytes: id,
  }),
);

const handle = lazySchema(() => z.strictObject({ slot: id, incarnation: id }));

// A definition is immutable in this authorized generation. A transfer's
// descriptor can reuse an exact handle or name the ordinal of a definition
// that follows. An omitted definition alone never proves a held value.
const definition = lazySchema(() =>
  z.strictObject({
    handle,
    revision: count,
    bytes: id,
    kind: z.enum([
      "rowPlan",
      "part",
      "header",
      "event",
      "user",
      "picture",
      "page",
      "patch",
      "frame",
    ]),
    witness: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  }),
);

// Offset is in the transfer, objectOffset within the current object. The
// descriptor is object zero. Its ordered definitions and held references
// are checked at assembly, before any value can enter the transcript.
const fragment = lazySchema(() =>
  z
    .strictObject({
      type: z.literal("fragment"),
      transfer: id,
      begin: begin.nullable(),
      offset: count,
      object: count,
      objectOffset: count,
      definition: definition.nullable(),
      length: id.max(CHAT_PART_FRAME_BYTES),
      objectEnd: z.boolean(),
      end: z.boolean(),
    })
    .refine((f) => {
      if (
        f.object > f.offset - f.objectOffset ||
        !Number.isSafeInteger(f.offset + f.length)
      )
        return false;
      if (f.end && !f.objectEnd) return false;
      if (
        f.object === 0
          ? f.objectOffset !== f.offset
          : f.objectOffset === f.offset
      )
        return false;
      if ((f.object > 0 && f.objectOffset === 0) !== (f.definition !== null))
        return false;
      if (
        f.definition &&
        (f.length > f.definition.bytes ||
          f.objectEnd !== (f.length === f.definition.bytes))
      )
        return false;
      if (f.begin === null) return f.offset !== 0;
      return (
        f.offset === 0 &&
        f.length <= f.begin.bytes &&
        f.end === (f.length === f.begin.bytes) &&
        f.end === (f.objectEnd && f.begin.objects === 1) &&
        f.begin.objects - (f.objectEnd ? 1 : 0) <= f.begin.bytes - f.length
      );
    }),
);

const barrierFields = {
  bootstrap: id,
  cut: count,
  through: count,
  watermark: count,
};
export const chatHandoffSchema = lazySchema(() =>
  z.strictObject({ ...barrierFields, attempt: id, generation: id }),
);
export type ChatHandoff = z.infer<typeof chatHandoffSchema>;
const readFence = {
  lane: z.enum(["foreground", "background"]),
  order: id,
  transfer: id,
};
const positionFields = {
  position: id,
  key: chatHandoffSchema.nullable(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
};
const receiptFields = {
  ...positionFields,
  status: z.enum(["retained", "refused"]),
};
const signal = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("commandReceipt"), ...receiptFields }),
    z.strictObject({
      type: z.literal("commandCredit"),
      count,
      bytes: count,
      stop: count,
    }),
    z.strictObject({ type: z.literal("probe"), bootstrap: id, through: count }),
    // Freeze further references before capturing this fence, including
    // references queued but not sent. Re-send the same fence until released.
    // A receiver owes BOTH Applied(lastUse) and terminal dispositions for
    // every pending transfer. A byte receipt alone satisfies neither.
    z.strictObject({
      type: z.literal("retired"),
      handle,
      lastUse: count,
      pending: z
        .array(id)
        .max(CHAT_PART_TRANSFER_LIMIT)
        .refine((ids) => new Set(ids).size === ids.length),
    }),
    // A transfer cancellation alone cannot identify a read whose begin was lost.
    z.strictObject({
      type: z.literal("rangeOutcome"),
      requestId: z
        .string()
        .min(1)
        .max(RANGE_REQUEST_ID_MAX_CHARS)
        .regex(RANGE_REQUEST_ID_PATTERN),
      reason: z.enum(["moved", "refused"]),
    }),
    // Repeated until stream disposal. Access denial is never a downgrade.
    z.strictObject({
      type: z.literal("capacityExceeded"),
      bootstrap: id,
      cut: count,
      through: count,
    }),
    z.strictObject({ type: z.literal("fenceRead"), ...readFence }),
    z.strictObject({
      type: z.literal("barrierConfirmed"),
      issued: count,
      ...barrierFields,
    }),
    z.strictObject({ type: z.literal("cancelled"), transfer: id }),
  ]),
);

export const chatPartServerFrameSchema = lazySchema(() =>
  z
    .strictObject({
      kind: z.literal("turnData"),
      attempt: id,
      generation: id,
      hasBinaryPayload: z.boolean(),
      packet: z.union([
        fragment,
        signal,
        z.strictObject({
          type: z.literal("effect"),
          settlement: z.literal(true).optional(),
          through: id,
          length: id.max(65536),
        }),
      ]),
    })
    .refine(
      (f) =>
        f.hasBinaryPayload ===
        (f.packet.type === "fragment" || f.packet.type === "effect"),
    ),
);

export type ChatPartServerFrame = z.infer<typeof chatPartServerFrameSchema>;

// Only a repeat of the initial begin can be requested without a generation.
// Receipt restores byte credit. It never acknowledges a reducer commit.
// Finished reports delivery of this exact transfer. Cancellation releases
// its resources without proving delivery. Neither grants a held handle.
// Outside the bounded receipt history a data replay ends the attachment.
const control = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("snapshotRefused"),
      generation: id,
      key: chatHandoffSchema,
      sequence: id,
    }),
    z.strictObject({
      type: z.literal("positionAck"),
      generation: id,
      ...receiptFields,
    }),
    z.strictObject({
      type: z.literal("repairCommand"),
      generation: id,
      ...positionFields,
      source: z.string().max(4194304),
      protectedStop: z.boolean(),
    }),
    z.strictObject({ type: z.literal("repeatBegin") }),
    z.strictObject({
      type: z.enum(["submissionBarrier", "poolClosed"]),
      generation: id,
      ...barrierFields,
    }),
    z.strictObject({
      type: z.literal("readFenced"),
      generation: id,
      ...readFence,
      installed: z.enum(["installed", "absent", "unknown"]),
    }),
    z.strictObject({
      type: z.literal("unknownTransfer"),
      generation: id,
      transfer: id,
    }),
    z.strictObject({
      type: z.literal("repeatState"),
      generation: id,
      bootstrap: id,
      next: id,
    }),
    z.strictObject({ type: z.literal("began"), generation: id, bootstrap: id }),
    z
      .strictObject({
        type: z.literal("receipt"),
        generation: id,
        transfer: id,
        contiguous: count,
        credit,
        holes: z.array(z.strictObject({ start: count, end: id })).max(64),
      })
      .refine((r) =>
        r.holes.every(
          (h, i) =>
            h.start < h.end && h.start >= (r.holes[i - 1]?.end ?? r.contiguous),
        ),
      ),
    z.strictObject({
      type: z.literal("applied"),
      generation: id,
      bootstrap: id,
      through: count,
    }),
    // A cancelAck alone proves neither installation nor noninstallation.
    z.strictObject({
      type: z.enum(["cancel", "cancelAck", "repeatTransfer", "finished"]),
      generation: id,
      transfer: id,
    }),
    z.strictObject({ type: z.literal("release"), generation: id, handle }),
    z.strictObject({
      type: z.literal("released"),
      generation: id,
      handle,
      lastUse: count,
    }),
  ]),
);

export const chatPartClientFrameSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("turnControl"),
    hasBinaryPayload: z.literal(false),
    attempt: id,
    control,
  }),
);
export type ChatPartControl = z.infer<typeof control>;

// A manifest is object zero. Each entry names an exact byte contribution
// to one projected frame, in wire order. null requires a proved resident
// definition. Positive ordinals are consecutive definitions in this transfer.
// No optional property means "reuse whatever the previous response carried".
export const CHAT_PART_SLOTS = 4096;
export const CHAT_PART_DESCRIPTOR_BYTES = 1024 * 1024;
export const chatPartManifestSchema = lazySchema(() =>
  z
    .strictObject({
      epicId: z.string().min(1),
      chatId: z.string().min(1),
      pieces: z
        .array(z.strictObject({ object: id.nullable(), definition }))
        .min(1)
        .max(CHAT_PART_SLOTS),
    })
    .refine(({ pieces }) => {
      let next = 1;
      const slots = new Set<number>();
      for (const piece of pieces) {
        const { slot } = piece.definition.handle;
        if (
          slot > CHAT_PART_SLOTS ||
          slots.has(slot) ||
          (piece.object !== null && piece.object !== next++)
        )
          return false;
        slots.add(slot);
      }
      return true;
    }),
);
export type ChatPartManifest = z.infer<typeof chatPartManifestSchema>;
export type ChatPartDefinition = z.infer<typeof definition>;
export type ChatPartHandle = z.infer<typeof handle>;
export type ChatPartFragment = z.infer<typeof fragment>;
export type ChatPartPurpose = z.infer<typeof purpose>;
