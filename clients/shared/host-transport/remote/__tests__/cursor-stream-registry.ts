import { z } from "zod";
import {
  defineStreamRpcContract,
  defineVersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";

/** One stream method, enough for a session to open and carry a subscription. */
export const cursorStreamRegistry = defineVersionedStreamRpcRegistry({
  "cursor.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: defineStreamRpcContract({
            method: "cursor.subscribe",
            schemaVersion: { major: 1, minor: 0 },
            openRequestSchema: z.object({ cursor: z.number().nullable() }),
            serverFrameSchema: z.object({
              kind: z.literal("snapshot"),
              hasBinaryPayload: z.literal(false),
            }),
            clientFrameSchema: z.object({
              kind: z.literal("noop"),
              hasBinaryPayload: z.literal(false),
            }),
          }),
        },
      },
    },
  },
});
