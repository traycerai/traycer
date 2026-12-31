import { z } from "zod";
import { lazySchema } from "./lazy-schema";

export const HOST_REGISTRATION_INCLUDE = "registrationRevision";
export const CLIENT_CAPABILITY_HOST_RECOVERY = "hostRecovery.v1";
export const STREAM_CAPABILITY_HOST_REGISTRATION_PROOF =
  "hostRegistrationProof.v1";

// Keep the full Postgres bigint range on JSON boundaries without rounding.
const MAX_REVISION = "9223372036854775807";
export const registrationRevisionSchema = lazySchema(() =>
  z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,18})$/)
    .refine(
      (value) => value.length < MAX_REVISION.length || value <= MAX_REVISION,
      "Registration revision exceeds the signed bigint range",
    ),
);

/** Project only after signature verification. Absence is legacy, never a parse fallback. */
export const signedHostRegistrationSchema = lazySchema(() =>
  z.object({ registrationRevision: registrationRevisionSchema.optional() }),
);

/** Identifies a server-issued interactive intent. The binding alone grants no authority. */
export const hostTakeoverBindingSchema = lazySchema(() =>
  z
    .object({
      hostId: z.string().min(1).max(128),
      registrationRevision: registrationRevisionSchema,
      intentId: z.string().min(1).max(256),
    })
    .strict(),
);
export type HostTakeoverBinding = z.infer<typeof hostTakeoverBindingSchema>;
