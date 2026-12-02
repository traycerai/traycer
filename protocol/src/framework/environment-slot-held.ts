/**
 * The typed answer to a variable write at a name a secret holds on this
 * computer, carried on the error envelope.
 *
 * A shell or provider variable the person saves or unsets can name a slot
 * that a secret's value occupies on this computer. The host refuses the write
 * with `ENVIRONMENT_SLOT_HELD` and the secret's name (or null when it has
 * none to give); the row asks the person, and a resend with `replace: true`
 * overwrites that one value. It lives in `framework/` because the error
 * envelope does; `host/previous-account.ts` re-exports the code and holds the
 * client reader.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/** The error code that carries `secret`. */
export const ENVIRONMENT_SLOT_HELD_CODE = "ENVIRONMENT_SLOT_HELD";

/**
 * The envelope field. Optional so every `{ code, message }` that parsed before
 * still parses, and a malformed value sanitizes to absent rather than
 * rejecting the envelope, as `staleWrite` does.
 */
export const slotHeldSecretWireFieldSchema = lazySchema(() =>
  z.string().min(1).nullable().optional().catch(undefined),
);

/** The secret's name on `ENVIRONMENT_SLOT_HELD` only; `null` otherwise or when the host gave none. */
export function slotHeldSecretForCode(
  code: string,
  secret: unknown,
): string | null {
  if (code !== ENVIRONMENT_SLOT_HELD_CODE) return null;
  return typeof secret === "string" && secret.length > 0 ? secret : null;
}
