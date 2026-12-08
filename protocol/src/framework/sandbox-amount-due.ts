/**
 * What a payer owes for sandbox usage, as a refused sandbox wake carries it.
 *
 * traycer-server refuses a create or wake for a payer with unpaid sandbox
 * usage (`402 insufficient_credit`, `reason: "amount-due"`), naming the payer
 * and the amount. The app reads that body itself. A host that woke the
 * sandbox for a routed call answers with the code it raises for any credit
 * refusal, `SANDBOX_FROZEN` (a personal payer) or `SANDBOX_CREDIT_SHORT` (a
 * team), and adds the same two fields on the error envelope. A client that
 * predates the field keeps reading those codes as it always has. It lives in
 * `framework/` because the error envelope does, and `host/sandbox-control.ts`
 * re-exports it so there is one definition.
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

/** Whether `code` is one of the credit refusals that may carry `amountDue`. */
export function isAmountDueCarryingCode(code: string): boolean {
  return code === "SANDBOX_FROZEN" || code === "SANDBOX_CREDIT_SHORT";
}

/**
 * The envelope field. Optional so every `{ code, message }` that parsed before
 * still parses, and a malformed value sanitizes to absent rather than
 * rejecting the envelope, as `staleWrite` does.
 */
export const amountDueWireFieldSchema = lazySchema(() =>
  sandboxAmountDueSchema.optional().catch(undefined),
);

/** The amount on a credit refusal that carries one; `null` otherwise. */
export function amountDueForCode(
  code: string,
  amountDue: unknown,
): SandboxAmountDue | null {
  if (!isAmountDueCarryingCode(code)) return null;
  const parsed = sandboxAmountDueSchema.safeParse(amountDue);
  return parsed.success ? parsed.data : null;
}
