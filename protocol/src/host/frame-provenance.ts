import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const LAST_VIEW_LIFETIME_MS = 30_000;

// Only the capture producer can attest to these facts. In particular an
// origin, a device name or permission to drive a live surface proves none.
export const frameReuseSchema = lazySchema(() =>
  z
    .object({
      allowed: z.literal(true),
      sessionId: z.string().min(1).max(256),
      instanceKey: z.string().min(1).max(256),
      captureEpoch: z.string().min(1).max(256),
      sequence: z.number().int().nonnegative(),
      navigationGeneration: z.number().int().nonnegative(),
      permissionGeneration: z.string().min(1).max(256),
      ageMs: z.number().int().nonnegative(),
      remainingMs: z.number().int().positive(),
    })
    .strict(),
);
export type FrameReuse = z.infer<typeof frameReuseSchema>;

export const frameProvenanceSchema = lazySchema(() =>
  z
    .object({
      replaySeed: z.boolean(),
      reuse: frameReuseSchema.nullable(),
    })
    .strict(),
);
export type FrameProvenance = z.infer<typeof frameProvenanceSchema>;

export const frameInvalidatedSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("frameInvalidated"),
      hasBinaryPayload: z.literal(false),
    })
    .strict(),
);
