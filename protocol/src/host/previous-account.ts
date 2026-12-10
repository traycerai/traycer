/**
 * The previous account's settings a computer still holds, and the person's
 * answer to them.
 *
 * A computer that changed hands while a record of what Traycer wrote for the
 * previous account could not be read is held: it serves nobody until the
 * account it now belongs to removes what it cannot account for, or signs out.
 * While held, a connection from that account may call only the two methods
 * here. The answer is counts only: never a name, a value, or who the previous
 * account was.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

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

/**
 * `planRef` names this exact ask: Remove carries it back, and a host whose
 * ask has changed since answers `stale` and removes nothing.
 */
export const hostPreviousAccountReadResponseSchema = lazySchema(() =>
  z.discriminatedUnion("held", [
    z.object({ held: z.literal(false) }),
    z.object({
      held: z.literal(true),
      planRef: z.string().min(1),
      settings: z.array(previousAccountSettingsCountSchema),
      signIns: z.number().int().nonnegative(),
    }),
  ]),
);
export type HostPreviousAccountReadResponse = z.infer<
  typeof hostPreviousAccountReadResponseSchema
>;

export const hostPreviousAccountRemoveRequestSchema = lazySchema(() =>
  z.object({ planRef: z.string().min(1) }),
);
export type HostPreviousAccountRemoveRequest = z.infer<
  typeof hostPreviousAccountRemoveRequestSchema
>;

/**
 * `removed`: the host clears and restarts itself; the client reconnects as for
 * any restart. `not_held`: nothing was held; reconnect. `stale`: the ask
 * changed since it was read; nothing was removed, so read it and ask again.
 * `failed`: the computer is still held and the remove may be asked again.
 */
export const hostPreviousAccountRemoveResponseSchema = lazySchema(() =>
  z.object({
    outcome: z.enum(["removed", "not_held", "stale", "failed"]),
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
