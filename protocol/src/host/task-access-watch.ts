import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";

/** A host-agent leg can ask only about its own principal's local task. */
export const hostTaskAccessWatchRequestSchema = lazySchema(() =>
  z.strictObject({
    nonce: z.string().uuid(),
    taskId: z.string().min(1).max(191),
    homeHostId: z.string().min(1).max(191),
    generation: z.number().int().nonnegative(),
    resourceHostId: z.string().min(1).max(191),
    viewerUserId: z.string().min(1).max(191),
    environmentId: z.string().min(1).max(191).nullable(),
  }),
);
export type HostTaskAccessWatchRequest = z.infer<
  typeof hostTaskAccessWatchRequestSchema
>;

export const hostTaskAccessWatchFrameSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("covered"),
    hasBinaryPayload: z.literal(false),
    nonce: z.string().uuid(),
    generation: z.number().int().nonnegative(),
    lifetimeMs: z.number().int().positive().max(15_000),
  }),
);

/** A terminal stream close invalidates this one proof. It never resumes. */
export const hostTaskAccessWatchStream = defineStreamRpcContract({
  method: "host.taskAccess.watch",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: hostTaskAccessWatchRequestSchema,
  serverFrameSchema: hostTaskAccessWatchFrameSchema,
  clientFrameSchema: lazySchema(() =>
    z.strictObject({
      kind: z.literal("cancel"),
      hasBinaryPayload: z.literal(false),
    }),
  ),
});
