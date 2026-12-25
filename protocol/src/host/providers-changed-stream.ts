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
    /**
     * This host's `environment.status` may answer differently than before. It
     * says nothing about what changed: the client asks again. The host sends
     * one as soon as it listens for changes on a new subscription, so a client
     * that has received one on its current connection misses none after it.
     */
    z.object({
      kind: z.literal("environmentStatusChanged"),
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
 * Frozen server-frame shape as `cli-v1.3.0` / `host-v1.3.0` shipped @1.0: the
 * `changed` arm's provider id is pinned to the twenty ids those peers strict-
 * decode.
 *
 * Streams carry no downgrade bridge, so a host cannot project an Antigravity
 * notification down to this minor - it must simply not send one. That is
 * lossless here in a way it would not be for a catalog method: the frame is a
 * pure invalidation signal, and a peer that cannot name Antigravity has no
 * Antigravity state to invalidate.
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
 * Frozen server-frame shape as the 1.5.0 tags shipped @1.1: the `changed`
 * arm's provider id pinned to the twenty-one ids those peers strict-decode
 * (`providerIdSchemaV91`, through Antigravity). Same reasoning as the @1.0
 * freeze above: the host does not send a later id below @1.2, and a peer that
 * cannot name a provider has no state of it to invalidate.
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

/**
 * @1.1 is the first minor whose `changed` frames may name Antigravity, and is
 * frozen there.
 */
export const providersChangedV11 = defineStreamRpcContract({
  method: "providers.changed",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: providersChangedOpenRequestSchema,
  serverFrameSchema: providersChangedServerFrameSchemaV11,
  clientFrameSchema: providersChangedClientFrameSchema,
});

/**
 * The twenty-two provider ids `@1.2` peers strict-decode, through Command
 * Code. Same reasoning as the `@1.0` freeze above: the host does not send a
 * later id below `@1.3`.
 */
export const providersChangedProviderIdSchemaV12 = lazySchema(() =>
  z.enum([...providerIdSchemaV91.options, "commandcode"]),
);

/** Frozen server-frame shape as the 1.5 releases shipped `@1.2`. */
export const providersChangedServerFrameSchemaV12 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("changed"),
      providerId: providersChangedProviderIdSchemaV12,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);

/**
 * @1.2 is the first minor whose `changed` frames may name Command Code, and is
 * frozen there.
 */
export const providersChangedV12 = defineStreamRpcContract({
  method: "providers.changed",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: providersChangedOpenRequestSchema,
  serverFrameSchema: providersChangedServerFrameSchemaV12,
  clientFrameSchema: providersChangedClientFrameSchema,
});

/**
 * @1.3 adds `environmentStatusChanged`, and is the first minor that may name a
 * provider added after Command Code.
 */
export const providersChangedV13 = defineStreamRpcContract({
  method: "providers.changed",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: providersChangedOpenRequestSchema,
  serverFrameSchema: providersChangedServerFrameSchema,
  clientFrameSchema: providersChangedClientFrameSchema,
});
