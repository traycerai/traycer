import { z } from "zod";
import {
  providerIdSchema,
  providerIdSchemaV80,
  providerIdSchemaV91,
} from "@traycer/protocol/host/provider-schemas";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const providersChangedOpenRequestSchema = lazySchema(() => z.object({}));

export const providersChangedServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("changed"),
      providerId: providerIdSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type ProvidersChangedServerFrame = z.infer<
  typeof providersChangedServerFrameSchema
>;

export const providersChangedClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);

/**
 * Peers on 1.0 strictly decode the 20 provider IDs in V80. Streams have no
 * downgrade bridge, so omit invalidations for unknown IDs. Those peers
 * have no state for the omitted providers.
 */
export const providersChangedServerFrameSchemaPreAntigravity = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("changed"),
      providerId: providerIdSchemaV80,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);

export const providersChangedV10 = defineStreamRpcContract({
  method: "providers.changed",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: providersChangedOpenRequestSchema,
  serverFrameSchema: providersChangedServerFrameSchemaPreAntigravity,
  clientFrameSchema: providersChangedClientFrameSchema,
});

/**
 * Version 1.1 strictly decodes the 21 IDs in V91 and is the first minor
 * that accepts Antigravity. Omit later IDs until 1.2.
 */
export const providersChangedServerFrameSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("changed"),
      providerId: providerIdSchemaV91,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);

export const providersChangedV11 = defineStreamRpcContract({
  method: "providers.changed",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: providersChangedOpenRequestSchema,
  serverFrameSchema: providersChangedServerFrameSchemaV11,
  clientFrameSchema: providersChangedClientFrameSchema,
});

/**
 * @1.2 is the first minor whose `changed` frames may name a provider added
 * after 1.5.0 (Command Code is the first).
 */
export const providersChangedV12 = defineStreamRpcContract({
  method: "providers.changed",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: providersChangedOpenRequestSchema,
  serverFrameSchema: providersChangedServerFrameSchema,
  clientFrameSchema: providersChangedClientFrameSchema,
});
