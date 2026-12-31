/**
 * Why a host refused or closed a person's connection at or after the token step;
 * rides `FatalErrorDetails`, a persistent `/rpc` error answer and a relay unary
 * error. The reason, not the `code`, is the contract. A host at this protocol sets
 * it on every such refusal: absent means an older host, unknown a newer one.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * Local observations belong to the current installation. A remote refusal
 * cannot grant access to the local recovery controls.
 */
export const teamRecoveryPendingSchema = lazySchema(() =>
  z
    .object({
      reason: z.literal("team_recovery_pending"),
      workContinuity: z.boolean().optional(),
    })
    .strict(),
);

export const hostRecoveryObservationSchema = lazySchema(() =>
  z.discriminatedUnion("reason", [
    z
      .object({
        reason: z.enum([
          "personal_recovery_pending",
          "personal_recovery_live",
          "registration_superseded",
          "team_recovery_live",
        ]),
      })
      .strict(),
    teamRecoveryPendingSchema,
    z
      .object({
        reason: z.literal("team_recovery_sign_in"),
        // Only a still-serving process can attest to the same open work store.
        workContinuity: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        reason: z.literal("recovery_unconfirmed"),
        processId: z.string().min(1).max(64),
        failureSequence: z.number().int().positive(),
      })
      .strict(),
  ]),
);

export type HostRecoveryObservation = z.infer<
  typeof hostRecoveryObservationSchema
>;

export const HOST_DOOR_REASONS = [
  "keys_unavailable",
  "clock_skew",
  "token_expired",
  "not_admitted",
  "enrolment_broken",
  "membership_removed",
  "session_revoked",
  "host_claimed",
  /**
   * The open carried {@link NO_HOST_TOKEN_PROBE}, and this door (a personal
   * computer's local door) takes its owner's sign-in now.
   */
  "owner_sign_in",
  /**
   * A personal computer's local door is enrolling with its stored sign-in.
   * Sent only in answer to {@link NO_HOST_TOKEN_PROBE}. Probe again after backoff.
   */
  "registering",
  /**
   * Nobody is signed in on this personal computer. Sent on its local door to an
   * open that carried {@link NO_HOST_TOKEN_PROBE} while the computer has no owner
   * yet, not retryable. Sent on its remote door, retryable, while the person it
   * serves is signed out there: the app shows the state and keeps dialing on its
   * ordinary ladder. Its `reason` is the host's own sentence for the person.
   */
  "not_provisioned",
  /** The host is stopped on a local record and expects the client to keep retrying. */
  "local_record_stalled",
] as const;

export type HostDoorReason = (typeof HOST_DOOR_REASONS)[number];

const hostDoorReasonSchema = z.enum(HOST_DOOR_REASONS);

/**
 * Presented in place of a host-only token that cannot be had, never a
 * credential. A released host refuses it as it refuses any host-only token; a
 * current host names its reason, `owner_sign_in` only where that door takes the
 * owner's sign-in.
 */
export const NO_HOST_TOKEN_PROBE = "no-host-only-token";

/** Any non-empty string parses, so a newer reason reaches {@link readDoorReason}; an empty one fails the frame. */
export const doorReasonWireFieldSchema = z.string().min(1).optional();

/** `absent`: an older host. `unrecognised`: a newer one. */
export type HostDoorReasonReading = HostDoorReason | "unrecognised" | "absent";

export function readDoorReason(
  doorReason: string | undefined,
): HostDoorReasonReading {
  if (doorReason === undefined) return "absent";
  const parsed = hostDoorReasonSchema.safeParse(doorReason);
  return parsed.success ? parsed.data : "unrecognised";
}
