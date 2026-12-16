import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

/**
 * Host <-> client shapes for a team environment's review queue: the screened
 * messages another environment's agents sent to this team's bots, held until
 * a current admin of the environment approves or rejects them.
 *
 * The person's own host answers for the person: it asks Traycer's cloud with
 * the person's credential, and the cloud decides, on every call, whether the
 * person is a current admin of the environment. Nothing is decided or cached
 * on the host. A team host's own credential reviews nothing.
 *
 * A refusal is an answer, not an error (`refused`): `not_admin` when the
 * person is not, or is no longer, an admin of the environment;
 * `not_personal_host` when this host acts for a team, not for the person. An
 * outage is a retryable error.
 */

/** Most messages one read or one decision names, and one queue page holds. */
export const A2A_REVIEW_QUEUE_MAX_BATCH = 100;

/** Most UTF-8 bytes of a reviewer's comment. */
export const A2A_REVIEW_QUEUE_MAX_COMMENT_UTF8_BYTES = 4 * 1024;

const reviewIdSchema = lazySchema(() => z.string().min(1).max(36));

/** A team environment's id: `env_` and a 26-character Crockford ULID. */
const environmentIdSchema = lazySchema(() =>
  z.string().regex(/^env_[0-9A-HJKMNP-TV-Z]{26}$/),
);

const reviewIdsSchema = lazySchema(() =>
  z.array(reviewIdSchema).min(1).max(A2A_REVIEW_QUEUE_MAX_BATCH),
);

const withheldReasonSchema = lazySchema(() =>
  z.enum(["sender_access", "destination"]),
);

/** Why the queue answered nothing about the environment. */
export const a2aReviewRefusalSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("refused"),
    reason: z.enum(["not_admin", "not_personal_host"]),
  }),
);
export type A2aReviewRefusal = z.infer<typeof a2aReviewRefusalSchema>;

/** A decision as stored. `byCaller` says whether the caller made it. */
export const a2aReviewDecisionSchema = lazySchema(() =>
  z.strictObject({
    decision: z.enum(["approve", "reject"]),
    source: z.enum(["admin", "auto"]),
    byCaller: z.boolean(),
    comment: z.string().nullable(),
    decidedAt: z.number().int().nonnegative(),
  }),
);
export type A2aReviewDecision = z.infer<typeof a2aReviewDecisionSchema>;

/** One held message as a reviewer sees it, without its body. */
export const a2aReviewSummarySchema = lazySchema(() =>
  z.strictObject({
    reviewId: reviewIdSchema,
    sender: z.strictObject({
      /** A person's account id, or a team's id. */
      principal: z.strictObject({
        kind: z.enum(["user", "team"]),
        id: z.string().min(1),
      }),
      environmentId: z.string().min(1),
      taskId: z.string().min(1),
      agentId: z.string().min(1),
    }),
    target: z.strictObject({
      taskId: z.string().min(1),
      botId: z.string().min(1),
      hostId: z.string().min(1),
    }),
    state: z.enum([
      "screening",
      "pending",
      "releasing",
      "approved",
      "rejected",
      "withheld",
    ]),
    /** Why a person reviews it; null while the judge holds it. */
    reviewReason: z
      .enum([
        "review_required",
        "judge_unavailable",
        "judge_escalated",
        "judge_timeout",
        "policy_changed",
      ])
      .nullable(),
    reviewNote: z.string().nullable(),
    decision: a2aReviewDecisionSchema.nullable(),
    withheldReason: withheldReasonSchema.nullable(),
    createdAt: z.number().int().nonnegative(),
  }),
);
export type A2aReviewSummary = z.infer<typeof a2aReviewSummarySchema>;

/** One page of the environment's pending messages, oldest first. */
export const a2aReviewListRequestSchema = lazySchema(() =>
  z.strictObject({
    environmentId: environmentIdSchema,
    /** The last `reviewId` of the previous page, or null for the first. */
    afterReviewId: reviewIdSchema.nullable(),
    limit: z.number().int().min(1).max(A2A_REVIEW_QUEUE_MAX_BATCH),
  }),
);
export type A2aReviewListRequest = z.infer<typeof a2aReviewListRequestSchema>;

export const a2aReviewListResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      environmentId: environmentIdSchema,
      /** Every pending message of the environment, not only this page's. */
      pendingCount: z.number().int().nonnegative(),
      reviews: z.array(a2aReviewSummarySchema).max(A2A_REVIEW_QUEUE_MAX_BATCH),
    }),
    a2aReviewRefusalSchema,
  ]),
);
export type A2aReviewListResponse = z.infer<typeof a2aReviewListResponseSchema>;

/** The full messages named, for inspection before a decision. */
export const a2aReviewReadRequestSchema = lazySchema(() =>
  z.strictObject({
    environmentId: environmentIdSchema,
    reviewIds: reviewIdsSchema,
  }),
);
export type A2aReviewReadRequest = z.infer<typeof a2aReviewReadRequestSchema>;

/** The named messages of the environment that exist; any other is absent. */
export const a2aReviewReadResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      environmentId: environmentIdSchema,
      reviews: z
        .array(
          z.strictObject({
            ...a2aReviewSummarySchema.shape,
            body: z.string(),
          }),
        )
        .max(A2A_REVIEW_QUEUE_MAX_BATCH),
    }),
    a2aReviewRefusalSchema,
  ]),
);
export type A2aReviewReadResponse = z.infer<typeof a2aReviewReadResponseSchema>;

/**
 * One decision for every message named, with one optional comment. Each
 * message is decided on its own: one already decided keeps that decision.
 */
export const a2aReviewDecideRequestSchema = lazySchema(() =>
  z.strictObject({
    environmentId: environmentIdSchema,
    reviewIds: reviewIdsSchema,
    decision: z.enum(["approve", "reject"]),
    comment: z
      .string()
      .min(1)
      .refine(
        (comment) =>
          utf8ByteLength(comment) <= A2A_REVIEW_QUEUE_MAX_COMMENT_UTF8_BYTES,
        "review comment exceeds the UTF-8 limit",
      )
      .nullable(),
  }),
);
export type A2aReviewDecideRequest = z.infer<
  typeof a2aReviewDecideRequestSchema
>;

/**
 * Each named message's outcome:
 * - `approved`: released to the bot once delivery runs;
 * - `rejected`;
 * - `withheld`: approved, but the sender or the bot lost access, so the bot
 *   never sees it;
 * - `already_reviewed`: decided before, and that `decision` stands, with
 *   where it is now: `releasing` (approved, delivery queued), `approved`
 *   (released), `rejected` or `withheld` (with its reason);
 * - `retry`: still undecided: its access could not be checked in time, or it
 *   is still being screened;
 * - `not_found`: no such message in this environment.
 */
export const a2aReviewDecideResultSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.strictObject({
      reviewId: reviewIdSchema,
      outcome: z.enum(["approved", "rejected", "retry", "not_found"]),
    }),
    z.strictObject({
      reviewId: reviewIdSchema,
      outcome: z.literal("withheld"),
      withheldReason: withheldReasonSchema,
    }),
    z.strictObject({
      reviewId: reviewIdSchema,
      outcome: z.literal("already_reviewed"),
      decision: a2aReviewDecisionSchema,
      state: z.enum(["releasing", "approved", "rejected", "withheld"]),
      withheldReason: withheldReasonSchema.nullable(),
    }),
  ]),
);
export type A2aReviewDecideResult = z.infer<typeof a2aReviewDecideResultSchema>;

export const a2aReviewDecideResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      environmentId: environmentIdSchema,
      results: z
        .array(a2aReviewDecideResultSchema)
        .max(A2A_REVIEW_QUEUE_MAX_BATCH),
    }),
    a2aReviewRefusalSchema,
  ]),
);
export type A2aReviewDecideResponse = z.infer<
  typeof a2aReviewDecideResponseSchema
>;

/**
 * Whether Auto screening can be chosen for the environment's bots, for its
 * settings editor: true only on current evidence that a host serving one of
 * them judges. It never says the team's judge is available: each held
 * message is still routed on its own.
 */
export const a2aReviewScreeningStatusRequestSchema = lazySchema(() =>
  z.strictObject({
    environmentId: environmentIdSchema,
  }),
);
export type A2aReviewScreeningStatusRequest = z.infer<
  typeof a2aReviewScreeningStatusRequestSchema
>;

export const a2aReviewScreeningStatusResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ok"),
      autoAvailable: z.boolean(),
    }),
    a2aReviewRefusalSchema,
  ]),
);
export type A2aReviewScreeningStatusResponse = z.infer<
  typeof a2aReviewScreeningStatusResponseSchema
>;
