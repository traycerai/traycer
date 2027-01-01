import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import { worktreeIntentSchema } from "@traycer/protocol/host/worktree-schemas";

/**
 * Only a person's own withdrawn opening has a restore copy. Keep it for
 * disconnected devices and mark it restoreClaimed on acknowledgement so
 * the composer's attachments stay reachable. The next human message
 * releases it in the same transaction as that message.
 */
export const chatMessageDeliveryRestoreSchema = lazySchema(() =>
  z.object({
    content: getRecordSchema(commonRecordRegistry, "json-content", "latest"),
  }),
);
export type ChatMessageDeliveryRestore = z.infer<
  typeof chatMessageDeliveryRestoreSchema
>;

/**
 * Execution of an already accepted conversation message, never its content.
 *
 * An opening prompt is either sent or back in the composer. `started` is the
 * commit point: once the model has it, a failure is an ordinary turn error and
 * the message stays. Anything that stops it before then - worktree setup,
 * preparation, a failed start, Stop - `withdrawn`s it: the row leaves the
 * transcript and `restore` carries the text back to the composer.
 */
export const chatMessageDeliveryStateSchema = lazySchema(() =>
  z.discriminatedUnion("phase", [
    z.object({ phase: z.literal("pending") }),
    z.object({ phase: z.literal("preparing") }),
    z.object({
      phase: z.literal("started"),
      turnId: z.string(),
      assistantMessageId: z.string(),
    }),
    z.object({
      phase: z.literal("withdrawn"),
      code: z.string(),
      reason: z.string(),
      missingHashes: z.array(z.string()),
      restore: chatMessageDeliveryRestoreSchema.nullable(),
      /**
       * A composer already has this prompt. A client that watches the
       * withdrawal happen takes it and acknowledges; one that opens the chat
       * afterwards takes it only while this is false, so reopening a chat does
       * not push an old prompt into a composer the user has moved on from.
       */
      restoreClaimed: z.boolean(),
    }),
  ]),
);
export type ChatMessageDeliveryState = z.infer<
  typeof chatMessageDeliveryStateSchema
>;

/**
 * Host-owned execution state for a row in the conversation. The revision
 * orders its changes. `messageDeliveryRestored` names the revision a client
 * restored from, and the host takes it for any revision it has reached: after
 * a withdrawal the prompt is kept whole or released, never rewritten, so an
 * acknowledgement of an earlier withdrawn revision is one of the same text.
 */
export const chatMessageDeliverySchema = lazySchema(() =>
  z.object({
    messageId: z.string(),
    revision: z.number().int().positive(),
    state: chatMessageDeliveryStateSchema,
  }),
);
export type ChatMessageDelivery = z.infer<typeof chatMessageDeliverySchema>;

/**
 * Keep 1.15–1.41 on the frozen schema above. In 1.42 a deferred epic.create
 * leaves a worktree obligation on the chat, even through withdrawal, until
 * the add lands or a send supplies its own intent. Readers decide when to
 * display it by phase. Never dispatch from this field.
 */
export const chatMessageDeliverySchemaV142 = lazySchema(() =>
  chatMessageDeliverySchema.extend({
    worktreeIntent: worktreeIntentSchema.nullable().default(null),
  }),
);
export type ChatMessageDeliveryV142 = z.infer<
  typeof chatMessageDeliverySchemaV142
>;

/**
 * The delivery as `chat.subscribe@1.69` publishes it: `senderUserId` is the
 * person who sent the opening. A chat on a Team computer belongs to the
 * computer, so its owner cannot say whose composer a withdrawn prompt returns
 * to. Absent from an older host, and for an opening whose sender the host does
 * not know; the prompt then belongs to the chat's owner.
 */
export const chatMessageDeliverySchemaV169 = lazySchema(() =>
  chatMessageDeliverySchemaV142.extend({
    senderUserId: z.string().min(1).optional(),
  }),
);
export type ChatMessageDeliveryV169 = z.infer<
  typeof chatMessageDeliverySchemaV169
>;
