import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { transcriptRowLocatorSchema } from "@traycer/protocol/persistence/chat-transcript/locate-row";
import { openChatSubscribeWindowedServerFrameSchemaV158 } from "../agent/gui/subscribe";
import {
  chatLoadRangeRequestSchema,
  chatLocateRowResponseSchema,
} from "../agent/gui/subscribe-windowed";
import {
  openViewBindingSchema,
  openViewConfirmationSchema,
} from "../open-view";

// A storage address only. In particular, never strip a caller's public-id
// expectation and proceed as if the pool had verified it.
const openRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    ownerUserId: z.string().min(1),
    opening: openViewBindingSchema,
  }),
);

const clientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
    z.strictObject({
      kind: z.literal("loadRange"),
      hasBinaryPayload: z.literal(false),
      request: chatLoadRangeRequestSchema,
    }),
    z.strictObject({
      kind: z.literal("resnapshot"),
      hasBinaryPayload: z.literal(false),
    }),
    z.strictObject({
      kind: z.literal("locate"),
      hasBinaryPayload: z.literal(false),
      requestId: chatLoadRangeRequestSchema.shape.requestId,
      target: transcriptRowLocatorSchema,
    }),
  ]),
);

const serverFrameSchema = lazySchema(() => {
  // Reuse only the published transcript frames of the frozen contract.
  // This method never inherits actions or a later chat.subscribe minor.
  const [snapshot, skeleton, accumulated, , range] =
    openChatSubscribeWindowedServerFrameSchemaV158.options;
  return z.discriminatedUnion("kind", [
    snapshot.extend({
      revision: z.string().min(1),
      snapshot: snapshot.shape.snapshot.extend({
        access: z.object({
          role: z.literal("viewer"),
          ownerUserId: z.string().min(1),
          canAct: z.literal(false),
        }),
        runStatus: z.literal("idle"),
        activeTurn: z.null(),
        turnInProgress: z.literal(false),
      }),
    }),
    skeleton,
    accumulated,
    range,
    z.object({ kind: z.literal("pong"), hasBinaryPayload: z.literal(false) }),
    z.object({
      kind: z.literal("located"),
      hasBinaryPayload: z.literal(false),
      requestId: chatLoadRangeRequestSchema.shape.requestId,
      answer: chatLocateRowResponseSchema,
    }),
    openViewConfirmationSchema,
  ]);
});

export const chatBoundAtRestV10 = defineStreamRpcContract({
  method: "chat.boundAtRest",
  schemaVersion: { major: 1, minor: 0 },
  openRequestSchema,
  clientFrameSchema,
  serverFrameSchema,
});
