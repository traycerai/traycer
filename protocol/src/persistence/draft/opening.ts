import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  createChatForkSourceSchemaV11,
  createChatThreadSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import { worktreeIntentSchema } from "@traycer/protocol/host/worktree-schemas";

/**
 * Fork facts a New thread draft freezes for its first Send. Matches the
 * app's `ThreadFork`: the fork source, the worktree the new chat should
 * open on, and the title prefix. Independently nullable from `thread`.
 */
export const draftOpeningForkSchema = lazySchema(() =>
  z.strictObject({
    forkSource: createChatForkSourceSchemaV11,
    worktreeIntent: worktreeIntentSchema.nullable(),
    titlePrefix: z.string().nullable(),
  }),
);
export type DraftOpeningFork = z.infer<typeof draftOpeningForkSchema>;

/**
 * The fact that makes an ordinary chat-composer draft the unsent text of a
 * New bot or a New thread. Fixed by the row's first write.
 *
 * `messageId` and `clientActionId` are the ids the first Send freezes into
 * `createChat`. They are non-empty strings, not uuids, so a later id format
 * does not break this wire.
 *
 * `thread` and `fork` are independently nullable. A new bot names neither.
 * A new thread names `thread`. A forked thread names both.
 */
export const draftOpeningSchema = lazySchema(() =>
  z.strictObject({
    messageId: z.string().min(1),
    clientActionId: z.string().min(1),
    thread: createChatThreadSchema.nullable(),
    // The derived title of an anchored thread. Older openings omit it.
    anchorTitle: z.string().min(1).optional(),
    fork: draftOpeningForkSchema.nullable(),
  }),
);
export type DraftOpening = z.infer<typeof draftOpeningSchema>;
