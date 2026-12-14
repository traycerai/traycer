import { z } from "zod";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendRecordKey,
} from "./undelivered-sends-operations";
import { guiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import { agentCommandKindSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";

const pendingId = z.string().min(1).max(1024);
const token = z.string().uuid();
const requestFields = {
  pendingId,
  accountId: z.string().min(1).max(1024),
  clearRevision: z.number().int().min(0),
  expectedRaw: z.string().max(64 * 1024 * 1024),
};

/** The source text is checked against main's current pending row before use. */
export const pendingLandingReturnPrepareSchema = z.strictObject(requestFields);
export type PendingLandingReturnRequest = z.infer<
  typeof pendingLandingReturnPrepareSchema
>;

const submittedCommandWitnessSchema = z.strictObject({
  key: z.string().min(1).max(1024),
  name: z.string().min(1).max(1024),
  harnessId: guiHarnessIdSchema,
  kind: agentCommandKindSchema,
  description: z.string().max(65536),
  argumentHint: z.string().max(65536).nullable(),
  path: z.string().max(65536).nullable(),
});

/** Main checks this row against the exact pending source before removing it. */
export const pendingLandingSourceRemoveSchema = z.strictObject({
  kind: z.literal("remove-source"),
  ...requestFields,
  writeAdmissionId: z.number().int().positive().safe(),
  expectedStageRaw: z.string().max(64 * 1024 * 1024),
  expectedSource: z.unknown(),
  command: submittedCommandWitnessSchema.nullable(),
});
export type PendingLandingSourceRemoveRequest = z.infer<
  typeof pendingLandingSourceRemoveSchema
>;
export const pendingLandingSourceRetireSchema = z.strictObject({
  kind: z.literal("retire-source"),
  pendingId,
  token,
});
export type PendingLandingSourceRetireRequest = z.infer<
  typeof pendingLandingSourceRetireSchema
>;
export type PendingLandingPrepareCommand =
  | PendingLandingReturnRequest
  | PendingLandingSourceRemoveRequest
  | PendingLandingSourceRetireRequest
  | PendingLandingConfirmExistingRequest;
export const pendingLandingSourceRemoveResultSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("source-removed"), token }),
    z.strictObject({ kind: z.literal("held") }),
  ],
);
export const pendingLandingSourceRetireResultSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("source-retired") }),
    z.strictObject({ kind: z.literal("held") }),
  ],
);
export type PendingLandingSourceRemoveResult = z.infer<
  typeof pendingLandingSourceRemoveResultSchema
>;

/**
 * Confirm an unconfirmed marked record whose landing ended after its task was
 * created. The caller sends it only once it proved the task exists on the
 * record's `taskHostId`. Main retires an absent source itself only when the
 * caller proved the task exists on the record's task host and the record
 * names the source's mirror host; it writes exactly what a live landing's
 * confirm would have written.
 */
export const pendingLandingConfirmExistingSchema = z.strictObject({
  kind: z.literal("confirm-existing"),
  ...requestFields,
  writeAdmissionId: z.number().int().positive().safe(),
  expectedStageRaw: z.string().max(64 * 1024 * 1024),
});
export type PendingLandingConfirmExistingRequest = z.infer<
  typeof pendingLandingConfirmExistingSchema
>;
export const pendingLandingConfirmExistingResultSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("confirmed"),
      raw: z.string().max(64 * 1024 * 1024),
    }),
    z.strictObject({ kind: z.literal("held") }),
    z.strictObject({ kind: z.literal("uncertain") }),
  ],
);
export type PendingLandingConfirmExistingResult = z.infer<
  typeof pendingLandingConfirmExistingResultSchema
>;

/** A server hold has no local press. Only a lost Start or Resume can be repeated. */
export const pendingLandingWakeSchema = z
  .strictObject({
    kind: z.literal("unconfirmed"),
    requestedAt: z.number().finite(),
    name: z.string().max(65536),
    previousAt: z.number().finite().optional(),
    source: z
      .enum(["stopping", "stopped", "suspending", "suspended", "released"])
      .optional(),
    pressId: z.uuidv4().optional(),
    repeatOwnerId: pendingId.optional(),
    resent: z.literal(true).optional(),
    evidence: z.strictObject({
      verb: z.enum(["start", "resume"]),
      result: z.literal("unproved"),
      cause: z.enum(["network", "machine", "disk"]).nullable(),
    }),
  })
  .refine(({ source, resent, evidence, pressId, repeatOwnerId }) => {
    if (source === undefined)
      return (
        resent === undefined &&
        pressId === undefined &&
        repeatOwnerId === undefined
      );
    if (repeatOwnerId !== undefined && pressId === undefined) return false;
    const resume = source === "suspended" || source === "suspending";
    return evidence.verb === (resume ? "resume" : "start");
  });

const wakeClaim = z.object({
  id: pendingId,
  userId: z.string().nullable(),
  delivery: z.null(),
  observationRequestedAt: z.number(),
  dispatch: z.object({
    status: z.literal("sending"),
    input: z.object({ hostId: z.string() }),
    delivery: z.object({ sandboxId: z.string() }),
    wakeUnconfirmed: pendingLandingWakeSchema.optional(),
  }),
});

type LandingWake = z.infer<typeof pendingLandingWakeSchema>;
type WakeClaim = z.infer<typeof wakeClaim>;

function matchingRepeatOwner(
  current: WakeClaim,
  peer: WakeClaim,
  wake: LandingWake,
): string | null {
  const other = peer.dispatch.wakeUnconfirmed;
  if (
    other &&
    other.pressId === wake.pressId &&
    other.requestedAt === peer.observationRequestedAt &&
    peer.userId === current.userId &&
    peer.dispatch.delivery.sandboxId === current.dispatch.delivery.sandboxId &&
    peer.dispatch.input.hostId === current.dispatch.input.hostId &&
    other.evidence.verb === wake.evidence.verb &&
    other.source === wake.source &&
    other.previousAt === wake.previousAt
  )
    return other.repeatOwnerId ?? peer.id;
  return null;
}

/**
 * The first saved claim owns the repeat, whether main or an ordinary queue
 * saved it. Later callers retain their own read boundaries. The link grants
 * no write authority over the owner's record.
 * Only the actual lost press links records. The row alone can recur.
 */
export function bindPendingLandingWake(
  entries: Iterable<readonly [string, string]>,
  raw: unknown,
  wake: LandingWake,
): LandingWake | null {
  if (wake.repeatOwnerId !== undefined) return null;
  if (!wake.pressId) return wake;
  const current = wakeClaim.safeParse(raw);
  if (!current.success) return null;
  for (const [key, text] of entries) {
    if (!text.includes(wake.pressId)) continue;
    let record: unknown;
    try {
      record = JSON.parse(text);
    } catch {
      return null;
    }
    const peer = wakeClaim.safeParse(record);
    if (
      !peer.success ||
      peer.data.id === current.data.id ||
      key !==
        undeliveredSendRecordKey(UNDELIVERED_SEND_STORE_NAMES[2], peer.data.id)
    )
      continue;
    const repeatOwnerId = matchingRepeatOwner(current.data, peer.data, wake);
    if (repeatOwnerId !== null) return { ...wake, repeatOwnerId };
  }
  return wake;
}

const wakeChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("hold"), wake: pendingLandingWakeSchema }),
  z.strictObject({
    kind: z.literal("check"),
    requestedAt: z.number().finite(),
    requestId: z.string().min(1).max(1024),
  }),
  z.strictObject({
    kind: z.literal("spend"),
    requestedAt: z.number().finite(),
  }),
]);
export type PendingLandingWakeChange = z.infer<typeof wakeChangeSchema>;

export const pendingLandingReturnSyncSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("source-removal-capability") }),
  z.strictObject({
    kind: z.literal("unclaimed-source-absence"),
    ...requestFields,
    writeAdmissionId: z.number().int().positive().safe(),
  }),
  z.strictObject({ kind: z.literal("source-current"), pendingId, token }),
  z.strictObject({
    kind: z.literal("source-retired"),
    ...requestFields,
    writeAdmissionId: z.number().int().positive().safe(),
    expectedStageRaw: z.string().max(64 * 1024 * 1024),
  }),
  z.strictObject({
    kind: z.literal("confirm-source"),
    token,
    ...requestFields,
    writeAdmissionId: z.number().int().positive().safe(),
    expectedStageRaw: z.string().max(64 * 1024 * 1024),
  }),
  z.strictObject({
    kind: z.literal("prepare-driver"),
    ...requestFields,
    writeAdmissionId: z.number().int().positive().safe(),
    expectedStageRaw: z.string().max(64 * 1024 * 1024),
    // Proves an unclaimed record whose stage may have failed, for writes that never claim.
    unissued: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal("check-driver"), pendingId, token }),
  z.strictObject({
    kind: z.literal("claim-driver"),
    pendingId,
    token,
    claimedRaw: z.string().max(64 * 1024 * 1024),
  }),
  // `strict`: a wake or create boundary, strictly after the last one; it may
  // also be taken on an unissued (unclaimed) proof.
  z.strictObject({
    kind: z.literal("observe-driver"),
    pendingId,
    token,
    strict: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("presence-driver"),
    pendingId,
    token,
    sandboxId: z.string().min(1).max(1024),
    rowSeen: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("record-driver-receipt"),
    pendingId,
    token,
  }),
  z.strictObject({ kind: z.literal("refuse-driver"), pendingId, token }),
  z.strictObject({ kind: z.literal("uncertain-driver"), pendingId, token }),
  z.strictObject({
    kind: z.literal("wake-driver"),
    pendingId,
    token,
    change: wakeChangeSchema,
  }),
  z.strictObject({
    kind: z.literal("wake-failed-driver"),
    pendingId,
    token,
    failureCode: z.string().min(1).max(1024).nullable(),
  }),
  z.strictObject({
    kind: z.literal("retry-driver"),
    pendingId,
    token,
    requestId: z.string().min(1).max(1024),
  }),
  z.strictObject({ kind: z.literal("stop-driver"), pendingId, token }),
  z.strictObject({
    kind: z.literal("return-driver"),
    pendingId,
    token,
    reason: z.enum(["cancel", "sandbox-ended", "task-deleted"]),
    returnedRaw: z.string().max(64 * 1024 * 1024),
  }),
  z.strictObject({ kind: z.literal("finish"), pendingId, token }),
  z.strictObject({ kind: z.literal("cancel"), pendingId, token }),
]);
export type PendingLandingReturnSync = z.infer<
  typeof pendingLandingReturnSyncSchema
>;

export const pendingLandingReturnPreparedSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("prepared"), token }),
  z.strictObject({ kind: z.literal("held") }),
]);
export type PendingLandingReturnPrepared = z.infer<
  typeof pendingLandingReturnPreparedSchema
>;
export const pendingLandingReturnFinishSchema = z.enum([
  "committed",
  "committed-notify-failed",
  "held",
  "uncertain",
  "cancelled",
]);
export type PendingLandingReturnFinish = Exclude<
  z.infer<typeof pendingLandingReturnFinishSchema>,
  "cancelled"
>;

export const pendingLandingConfirmSourceResultSchema = z.union([
  z.strictObject({ kind: z.literal("confirmed"), token }),
  z.enum(["held", "uncertain"]),
]);
export type PendingLandingConfirmSourceResult = z.infer<
  typeof pendingLandingConfirmSourceResultSchema
>;

export const pendingLandingDriverProofResultSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("driver-ready"),
      token,
      state: z.enum(["unclaimed", "claimed"]),
    }),
    z.strictObject({ kind: z.literal("held") }),
  ],
);
export type PendingLandingDriverProofResult = z.infer<
  typeof pendingLandingDriverProofResultSchema
>;
export const pendingLandingDriverReceiptResultSchema = z.enum([
  "recorded",
  "held",
  "uncertain",
]);
export type PendingLandingDriverReceiptResult = z.infer<
  typeof pendingLandingDriverReceiptResultSchema
>;
/** Refusal, uncertainty and Retry are recorded exactly as the receipt is. */
export const pendingLandingDriverOutcomeResultSchema =
  pendingLandingDriverReceiptResultSchema;
export type PendingLandingDriverOutcomeResult =
  PendingLandingDriverReceiptResult;
export const pendingLandingDriverClaimResultSchema = z.enum([
  "claimed",
  "held",
  "uncertain",
]);
export type PendingLandingDriverClaimResult = z.infer<
  typeof pendingLandingDriverClaimResultSchema
>;
export const pendingLandingDriverObservationResultSchema = z.union([
  z.strictObject({
    kind: z.literal("observed"),
    raw: z.string().max(64 * 1024 * 1024),
  }),
  z.enum(["held", "uncertain"]),
]);
export type PendingLandingDriverObservationResult = z.infer<
  typeof pendingLandingDriverObservationResultSchema
>;
