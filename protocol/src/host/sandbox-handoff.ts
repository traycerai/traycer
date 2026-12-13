import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The wire of a sandbox Give and Return: a person moves one logical sandbox
 * (an allocation, shown as one card) between their Personal environment and a
 * team's, and a Return link takes it back. Each owner gets a fresh private
 * sandbox row of its own (a tenure); the receiver pays for new use and the
 * giver pays for the storage it leaves behind.
 *
 * traycer-server's handoff routes answer these shapes and authn's approvals
 * sign {@link SandboxHandoffBinding} by its hash.
 * Revisions here are the allocation's active-pointer version. A plan reads
 * the current one into its binding's `expectedRevision`; every later write
 * (accept, execute, cancel) carries that revision, and a stale one is refused.
 *
 * ⚠️ CROSS-REPO MIRROR of the internal
 * `packages/common/src/environments/sandbox-handoff-wire.ts`, which
 * traycer-server and authn read. Change both together. The binding's hash is
 * computed only there: a client echoes `bindingHash` from the status reply
 * and never computes it.
 */

export const SANDBOX_HANDOFF_WIRE_VERSION = 1;

/** The terms, in days, the giver may keep the storage it leaves behind private, at its own cost. */
export const SANDBOX_HANDOFF_RETENTION_DAYS = [7, 30] as const;

export type SandboxHandoffRetentionDays =
  (typeof SANDBOX_HANDOFF_RETENTION_DAYS)[number];

const retentionDaysSchema = lazySchema(() =>
  z.union([z.literal(7), z.literal(30)]),
);

/** A server-minted ULID; it names an operation and grants nothing by itself. */
export const sandboxHandoffOperationKeySchema = lazySchema(() =>
  z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
);

const rowIdSchema = lazySchema(() => z.string().min(1).max(64));

const revisionSchema = lazySchema(() => z.number().int().positive());

export const sandboxHandoffKindSchema = lazySchema(() =>
  z.enum(["give", "return"]),
);
export type SandboxHandoffKind = z.infer<typeof sandboxHandoffKindSchema>;

/** The party a consent is given for. */
export const sandboxHandoffSideSchema = lazySchema(() =>
  z.enum(["source", "destination"]),
);
export type SandboxHandoffSide = z.infer<typeof sandboxHandoffSideSchema>;

/**
 * Where an operation stands. `published` is the commit: before it a refusal
 * rolls back (`rolling-back` → `rolled-back`) and only the source owner's
 * authority is restored; uncertain provider or revocation state is `fenced`;
 * after it the operation only finishes forward.
 */
export const sandboxHandoffPhaseSchema = lazySchema(() =>
  z.enum([
    "planned",
    "accepted",
    "source-held",
    "source-stopped",
    "source-revoked",
    "source-settled",
    "destination-reserved",
    "destination-ready",
    "published",
    "completed",
    "rolling-back",
    "rolled-back",
    "fenced",
  ]),
);
export type SandboxHandoffPhase = z.infer<typeof sandboxHandoffPhaseSchema>;

/**
 * What each payer is shown before consenting, in whole millicredits an hour:
 * the giver pays the stopped storage it keeps for `retentionDays`; the
 * receiver pays its new sandbox, from its starting awake rate up to the
 * ceiling a growing shape can reach.
 */
export const sandboxHandoffQuoteSchema = lazySchema(() =>
  z.strictObject({
    sourceRetainedMcPerHour: z.number().int().nonnegative(),
    destinationStartAwakeMcPerHour: z.number().int().nonnegative(),
    destinationCeilingAwakeMcPerHour: z.number().int().nonnegative(),
    retentionDays: retentionDaysSchema,
  }),
);
export type SandboxHandoffQuote = z.infer<typeof sandboxHandoffQuoteSchema>;

/**
 * The receiver's sandbox: a fresh one, or the private one its owner kept
 * from an earlier tenure, reopened for that same owner only.
 */
export const sandboxHandoffDestinationSchema = lazySchema(() =>
  z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("fresh") }),
    z.strictObject({
      mode: z.literal("reopen-retained"),
      tenureSandboxId: rowIdSchema,
    }),
  ]),
);
export type SandboxHandoffDestination = z.infer<
  typeof sandboxHandoffDestinationSchema
>;

/**
 * What both consents sign. Strict throughout: an unknown key would change
 * what is signed. The source's sharing generation is not here: only authn's
 * host registry holds it, so authn records it at the first approval and
 * requires it unchanged at the second. `expiresAt` is epoch milliseconds.
 */
export const sandboxHandoffBindingSchema = lazySchema(() =>
  z.strictObject({
    wireVersion: z.literal(SANDBOX_HANDOFF_WIRE_VERSION),
    operationKey: sandboxHandoffOperationKeySchema,
    kind: sandboxHandoffKindSchema,
    allocationId: rowIdSchema,
    expectedRevision: revisionSchema,
    sourceSandboxId: rowIdSchema,
    sourceHostId: z.uuid(),
    sourceRegistrationGeneration: z.number().int().nonnegative(),
    destinationEnvironmentId: rowIdSchema,
    destination: sandboxHandoffDestinationSchema,
    storageDisposition: z.literal("retain-private"),
    quote: sandboxHandoffQuoteSchema,
    disclosureVersion: z.number().int().positive(),
    expiresAt: z.number().int().positive(),
  }),
);
export type SandboxHandoffBinding = z.infer<typeof sandboxHandoffBindingSchema>;

/** The sha256 of a binding's canonical JSON: 64 lowercase hex digits. */
export const sandboxHandoffBindingHashSchema = lazySchema(() =>
  z.string().regex(/^[0-9a-f]{64}$/),
);

const freshPlanDestinationSchema = lazySchema(() =>
  z.strictObject({ mode: z.literal("fresh") }),
);

/**
 * The receiver's sandbox as a plan asks for it: the mode only. The server
 * fills a reopened tenure's id into the binding from the giver's retained
 * tenure, so no tenure id reaches the person planning.
 */
export const sandboxHandoffPlanDestinationSchema = lazySchema(() =>
  z.discriminatedUnion("mode", [
    freshPlanDestinationSchema,
    z.strictObject({ mode: z.literal("reopen-retained") }),
  ]),
);
export type SandboxHandoffPlanDestination = z.infer<
  typeof sandboxHandoffPlanDestinationSchema
>;

/**
 * `POST /api/sandboxes/:id/handoff`; idempotent on the person and
 * `requestKey`. A Give names the team environment it goes to and always
 * lands on a fresh sandbox; a Return names none, because it can only go back
 * to its original giver, whose environment the server reads from the
 * allocation and never shows the team.
 */
export const sandboxHandoffPlanBodySchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("give"),
      destinationEnvironmentId: rowIdSchema,
      destination: freshPlanDestinationSchema,
      retentionDays: retentionDaysSchema,
      requestKey: z.uuid(),
    }),
    z.strictObject({
      kind: z.literal("return"),
      destination: sandboxHandoffPlanDestinationSchema,
      retentionDays: retentionDaysSchema,
      requestKey: z.uuid(),
    }),
  ]),
);
export type SandboxHandoffPlanBody = z.infer<
  typeof sandboxHandoffPlanBodySchema
>;

/** `POST /api/sandboxes/handoffs/:operationKey/accept`: one party's consent. */
export const sandboxHandoffAcceptBodySchema = lazySchema(() =>
  z.strictObject({
    expectedRevision: revisionSchema,
    bindingHash: sandboxHandoffBindingHashSchema,
    side: sandboxHandoffSideSchema,
  }),
);
export type SandboxHandoffAcceptBody = z.infer<
  typeof sandboxHandoffAcceptBodySchema
>;

/** `POST /api/sandboxes/handoffs/:operationKey/execute`, after both consents. */
export const sandboxHandoffExecuteBodySchema = lazySchema(() =>
  z.strictObject({
    expectedRevision: revisionSchema,
    bindingHash: sandboxHandoffBindingHashSchema,
  }),
);
export type SandboxHandoffExecuteBody = z.infer<
  typeof sandboxHandoffExecuteBodySchema
>;

/** `POST /api/sandboxes/handoffs/:operationKey/cancel`, before the commit. */
export const sandboxHandoffCancelBodySchema = lazySchema(() =>
  z.strictObject({ expectedRevision: revisionSchema }),
);
export type SandboxHandoffCancelBody = z.infer<
  typeof sandboxHandoffCancelBodySchema
>;

export const sandboxHandoffFailureCodeSchema = lazySchema(() =>
  z.enum([
    "expired",
    "consent-refused",
    "seat-changed",
    "payer-refused",
    "insufficient-credit",
    "source-busy",
    "source-conflict",
    "source-gone",
    "stop-failed",
    "revocation-uncertain",
    "destination-refused",
    "destination-failed",
    "stale-revision",
    "cancelled",
  ]),
);
export type SandboxHandoffFailureCode = z.infer<
  typeof sandboxHandoffFailureCodeSchema
>;

/**
 * The reply of every handoff route, to a party of the operation only, and
 * projected for that party: never the binding, whose ids belong to both
 * owners. Each sandbox id goes only to the side that owns that row and is
 * `null` to the other. A client consents by echoing `revision` and
 * `bindingHash`; authn reads the binding from the server, never a client.
 * Tolerant, unlike the bodies: a server may add a field without a lockstep
 * client release. The closed vocabularies still refuse a value this build
 * does not know. Times are epoch milliseconds.
 */
export const sandboxHandoffStatusSchema = lazySchema(() =>
  z.object({
    operationKey: sandboxHandoffOperationKeySchema,
    kind: sandboxHandoffKindSchema,
    phase: sandboxHandoffPhaseSchema,
    allocationId: rowIdSchema,
    revision: revisionSchema,
    bindingHash: sandboxHandoffBindingHashSchema,
    quote: sandboxHandoffQuoteSchema,
    expiresAt: z.number().int().positive(),
    destinationMode: z.enum(["fresh", "reopen-retained"]),
    approvals: z.object({
      source: z.boolean(),
      destination: z.boolean(),
    }),
    sourceSandboxId: rowIdSchema.nullable(),
    destinationSandboxId: rowIdSchema.nullable(),
    failure: z
      .object({
        code: sandboxHandoffFailureCodeSchema,
        at: z.number().int().nonnegative(),
      })
      .nullable(),
    updatedAt: z.number().int().nonnegative(),
  }),
);
export type SandboxHandoffStatus = z.infer<typeof sandboxHandoffStatusSchema>;

/**
 * A sandbox row's handoff offer, `SandboxSummary.handoff` on the list,
 * absent from a server before handoffs:
 *
 *  - `allocationId` and `tenure` fold the active row and the private copy a
 *    giver left behind (`retained`) into one card; `revision` is the
 *    allocation's current one, which the server reads into a new plan's
 *    binding. A row never given has no allocation yet: `allocationId` is
 *    `null`, `revision` is `0`, and the row is its own card;
 *  - `retainedUntil`: when a retained row's giver-paid hold ends (epoch
 *    milliseconds); `null` on the active row;
 *  - `offer`: the verb this viewer may start now, `null` while admissions
 *    are off or the viewer lacks the seat, and read as `null` when it is a
 *    verb this build does not know;
 *  - `returnTo`: the original giver's name, on a team's active row only;
 *  - `pendingOperationKey`: an open operation this viewer is a party to.
 */
export const sandboxHandoffOfferSchema = lazySchema(() =>
  z.object({
    allocationId: rowIdSchema.nullable(),
    revision: z.number().int().nonnegative(),
    tenure: z.enum(["active", "retained"]),
    retainedUntil: z.number().int().nonnegative().nullable(),
    offer: sandboxHandoffKindSchema.nullable().catch(null),
    returnTo: z.object({ displayName: z.string() }).nullable(),
    pendingOperationKey: sandboxHandoffOperationKeySchema.nullable(),
  }),
);
export type SandboxHandoffOffer = z.infer<typeof sandboxHandoffOfferSchema>;

/**
 * The `code`s of a handoff route's refusal body. `unavailable` is every write
 * while the server's handoff admissions are off.
 */
export const SANDBOX_HANDOFF_ERROR_CODES = {
  unavailable: "handoff_unavailable",
  notFound: "handoff_not_found",
  staleRevision: "handoff_stale_revision",
  bindingMismatch: "handoff_binding_mismatch",
  busy: "handoff_source_busy",
  refused: "handoff_refused",
  conflict: "handoff_conflict",
} as const;
