/**
 * What a payer owes for sandbox usage, as a refused sandbox wake carries it.
 *
 * traycer-server refuses a create or wake for a payer with unpaid sandbox
 * usage (`402 insufficient_credit`, `reason: "amount-due"`), naming the payer
 * and the amount. The app reads that body itself; a host that woke the
 * sandbox for a routed call answers `SANDBOX_AMOUNT_DUE` with the same two
 * fields on the error envelope. It lives in `framework/` because the error
 * envelope does, and `host/sandbox-control.ts` re-exports it so there is one
 * definition.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/** Who owes: the caller, or the team whose environment the sandbox is in. */
export type SandboxDuePayerScope =
  | { readonly kind: "personal" }
  | { readonly kind: "team"; readonly environmentId: string };

export const sandboxDuePayerScopeSchema: z.ZodType<SandboxDuePayerScope> =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("personal") }),
      z.object({ kind: z.literal("team"), environmentId: z.string().min(1) }),
    ]),
  );

export interface SandboxAmountDue {
  readonly payerScope: SandboxDuePayerScope;
  readonly payerDueMillicredits: number;
}

export const sandboxAmountDueSchema: z.ZodType<SandboxAmountDue> = lazySchema(
  () =>
    z.object({
      payerScope: sandboxDuePayerScopeSchema,
      payerDueMillicredits: z.number().nonnegative(),
    }),
);

/** The error code that carries `amountDue`. */
export const SANDBOX_AMOUNT_DUE_CODE = "SANDBOX_AMOUNT_DUE";

/**
 * The envelope field. Optional so every `{ code, message }` that parsed before
 * still parses, and a malformed value sanitizes to absent rather than
 * rejecting the envelope, as `staleWrite` does.
 */
export const amountDueWireFieldSchema = lazySchema(() =>
  sandboxAmountDueSchema.optional().catch(undefined),
);

/** The amount on `SANDBOX_AMOUNT_DUE` only; `null` on any other code. */
export function amountDueForCode(
  code: string,
  amountDue: unknown,
): SandboxAmountDue | null {
  if (code !== SANDBOX_AMOUNT_DUE_CODE) return null;
  const parsed = sandboxAmountDueSchema.safeParse(amountDue);
  return parsed.success ? parsed.data : null;
}
