import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const CATALOG_STREAM_METHOD = "host.catalog.subscribe";

export const catalogOpenRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    catalog: z.enum(["browser", "simulator"]),
  }),
);
export type CatalogOpenRequest = z.infer<typeof catalogOpenRequestSchema>;

// The connection supplies the viewer. Only the authorized read RPC returns rows.
export const catalogServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("invalidate"),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({ kind: z.literal("pong"), hasBinaryPayload: z.literal(false) }),
  ]),
);

export const catalogClientFrameSchema = lazySchema(() =>
  z.object({ kind: z.literal("ping"), hasBinaryPayload: z.literal(false) }),
);

export const catalogSubscribeV10 = defineStreamRpcContract({
  method: CATALOG_STREAM_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: catalogOpenRequestSchema,
  serverFrameSchema: catalogServerFrameSchema,
  clientFrameSchema: catalogClientFrameSchema,
});
