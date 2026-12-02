/**
 * The previous account's settings a computer still holds, and the person's
 * answer to them.
 *
 * A computer that changed hands while a record of what Traycer wrote for the
 * previous account could not be read is held: it serves nobody until the
 * account it now belongs to removes what it cannot account for, or signs out.
 * While held, a connection from that account may call only `host.status` and
 * the two methods here. The answer is counts only: never a name, a value, or
 * who the previous account was.
 *
 * `ENVIRONMENT_SLOT_HELD` is the refusal of a variable write at a name a
 * secret's value holds on this computer; {@link readEnvironmentSlotHeld}
 * reads it on the client.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { ENVIRONMENT_SLOT_HELD_CODE } from "@traycer/protocol/framework/environment-slot-held";

export { ENVIRONMENT_SLOT_HELD_CODE };

export const hostPreviousAccountReadRequestSchema = lazySchema(() =>
  z.object({}),
);

/** Settings counted for one agent; `providerId: null` is settings every agent reads. */
const previousAccountSettingsCountSchema = lazySchema(() =>
  z.object({
    providerId: z.string().min(1).nullable(),
    count: z.number().int().nonnegative(),
  }),
);
export type PreviousAccountSettingsCount = z.infer<
  typeof previousAccountSettingsCountSchema
>;

export const hostPreviousAccountReadResponseSchema = lazySchema(() =>
  z.discriminatedUnion("held", [
    z.object({ held: z.literal(false) }),
    z.object({
      held: z.literal(true),
      settings: z.array(previousAccountSettingsCountSchema),
      signIns: z.number().int().nonnegative(),
    }),
  ]),
);
export type HostPreviousAccountReadResponse = z.infer<
  typeof hostPreviousAccountReadResponseSchema
>;

export const hostPreviousAccountRemoveRequestSchema = lazySchema(() =>
  z.object({}),
);

/**
 * `removed`: the host clears and restarts itself; the client reconnects as for
 * any restart. `not_held`: nothing was held; reconnect. `failed`: the
 * computer is still held and the remove may be asked again.
 */
export const hostPreviousAccountRemoveResponseSchema = lazySchema(() =>
  z.object({
    outcome: z.enum(["removed", "not_held", "failed"]),
  }),
);
export type HostPreviousAccountRemoveResponse = z.infer<
  typeof hostPreviousAccountRemoveResponseSchema
>;

export const hostPreviousAccountReadV10 = defineRpcContract({
  method: "host.previousAccount.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostPreviousAccountReadRequestSchema,
  responseSchema: hostPreviousAccountReadResponseSchema,
});

export const hostPreviousAccountRemoveV10 = defineRpcContract({
  method: "host.previousAccount.remove",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostPreviousAccountRemoveRequestSchema,
  responseSchema: hostPreviousAccountRemoveResponseSchema,
});

/** The variable write's refusal detail. */
export interface EnvironmentSlotHeld {
  /** The secret holding the slot; `null` when the host gave no name. */
  readonly secret: string | null;
}

/**
 * `ENVIRONMENT_SLOT_HELD` read off a refused call, or `null` for any other
 * error. Keyed on the code, so an error built without the field never reads
 * as held.
 */
export function readEnvironmentSlotHeld(
  error: unknown,
): EnvironmentSlotHeld | null {
  if (!(error instanceof Error)) return null;
  if (!("code" in error) || error.code !== ENVIRONMENT_SLOT_HELD_CODE)
    return null;
  const secret = "secret" in error ? error.secret : null;
  return {
    secret: typeof secret === "string" && secret.length > 0 ? secret : null,
  };
}
