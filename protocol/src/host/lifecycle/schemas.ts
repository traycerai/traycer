import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * A shutdown claim is only meant to span the final precondition check and a
 * graceful host stop. Keep the public bound comfortably below Node's timer
 * overflow threshold; the host coordinator applies the same bound defensively.
 */
export const SHUTDOWN_CLAIM_MAX_TTL_MS = 5 * 60 * 1_000;

export const claimShutdownRequestSchema = lazySchema(() =>
  z.object({
    transitionId: z.string().min(1),
    ttl: z.number().int().positive().max(SHUTDOWN_CLAIM_MAX_TTL_MS),
  }),
);

/**
 * What the coordinator taking this claim is going to do with the host once it
 * is down: leave it down, or bring it straight back.
 *
 * The host cannot infer this. A supervisor-mediated `traycer host restart` and
 * a `traycer host stop` are byte-identical from inside the process - the same
 * cooperative claim, the same commit, the same exit 0 - and only the caller
 * knows a start follows. Restart intent published by the host is what keeps a
 * deliberate restart from reading as death on every attached client,
 * so it has to travel from whoever holds the intent.
 *
 * `transitionId` already encodes the operation by convention (`cli-restart-…`
 * vs `cli-stop-…`), which is exactly why this field exists instead: that id is
 * contractually opaque, and sniffing it would make a debugging affordance
 * load-bearing.
 */
export const shutdownClaimIntentSchema = lazySchema(() =>
  z.enum(["shutdown", "restart"]),
);
export type ShutdownClaimIntent = z.infer<typeof shutdownClaimIntentSchema>;

/**
 * A @1.1 client against a @1.0 host needs no downgrade path because the
 * shapes are supersets within the major: `prepareRequestPayload` re-parses
 * against the older minor's schema, which strips `intent`.
 */
export const claimShutdownRequestSchemaV11 = lazySchema(() =>
  z.object({
    transitionId: z.string().min(1),
    ttl: z.number().int().positive().max(SHUTDOWN_CLAIM_MAX_TTL_MS),
    intent: shutdownClaimIntentSchema,
  }),
);

export const claimShutdownRequestSchemaV12 = lazySchema(() =>
  claimShutdownRequestSchemaV11
    .extend({
      restartCause: z.literal("update").optional(),
    })
    .refine(
      (request) =>
        request.restartCause === undefined || request.intent === "restart",
    ),
);

/** Removal leaves no next start for relaunchable work. Never send it below 1.4. */
export const claimShutdownRequestSchemaV14 = lazySchema(() =>
  claimShutdownRequestSchemaV12
    .safeExtend({ purpose: z.literal("removal").optional() })
    .refine(
      (request) =>
        request.purpose === undefined || request.intent === "shutdown",
    ),
);

export const claimShutdownResponseSchema = lazySchema(() =>
  z.union([
    z.object({ granted: z.object({ token: z.string().min(1) }) }),
    z.object({ denied: z.literal("busy") }),
  ]),
);

/**
 * @1.3 adds two refusals of the update's own claim (`restartCause: "update"`),
 * each keeping the staged build from replacing the running host:
 *
 * - `update-unverified`: the host checked the staged build against its signed
 *   release and the check failed.
 * - `update-unchecked`: the host could not run that check now.
 *
 * Waiting for work to finish clears neither, so the caller ends this update
 * attempt instead of waiting on it. The host answers them only to a @1.3
 * caller and only on a claim carrying the update cause; an older caller gets
 * `busy`, the one denial its schema accepts.
 */
export const claimShutdownResponseSchemaV13 = lazySchema(() =>
  z.union([
    z.object({ granted: z.object({ token: z.string().min(1) }) }),
    z.object({ denied: z.literal("busy") }),
    z.object({ denied: z.literal("update-unverified") }),
    z.object({ denied: z.literal("update-unchecked") }),
  ]),
);

export const commitShutdownRequestSchema = lazySchema(() =>
  z.object({
    token: z.string().min(1),
  }),
);

export const commitShutdownResponseSchema = lazySchema(() =>
  z.union([
    z.object({ committed: z.literal(true) }),
    z.object({ denied: z.literal("expired-or-unknown") }),
  ]),
);

export const releaseShutdownRequestSchema = lazySchema(() =>
  z.object({
    token: z.string().min(1),
  }),
);

export const releaseShutdownResponseSchema = lazySchema(() =>
  z.union([
    z.object({ released: z.literal(true) }),
    z.object({ denied: z.literal("expired-or-unknown") }),
  ]),
);

export type ClaimShutdownRequest = z.infer<typeof claimShutdownRequestSchema>;
export type ClaimShutdownRequestV11 = z.infer<
  typeof claimShutdownRequestSchemaV11
>;
export type ClaimShutdownResponse = z.infer<typeof claimShutdownResponseSchema>;
export type CommitShutdownRequest = z.infer<typeof commitShutdownRequestSchema>;
export type CommitShutdownResponse = z.infer<
  typeof commitShutdownResponseSchema
>;
export type ReleaseShutdownRequest = z.infer<
  typeof releaseShutdownRequestSchema
>;
export type ReleaseShutdownResponse = z.infer<
  typeof releaseShutdownResponseSchema
>;
