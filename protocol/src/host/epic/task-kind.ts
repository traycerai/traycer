import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import { chatAppearanceMarkSchema } from "./chat-appearance";

export const taskKindSchema = z.enum(["task", "factory"]);
export type TaskKind = z.infer<typeof taskKindSchema>;

/**
 * A task's or factory's look: the colour its tile is drawn in and the mascot
 * it carries.
 *
 * Every value is a NAME the GUI draws from, and every name is an open bounded
 * string rather than an enum, so a newer client adding a colour or a mascot
 * shape never makes an older reader refuse the row the look rides in. A
 * client draws the names it has art for and takes any other as unset. The
 * server stores the value as written.
 */
export const taskAppearanceSchema = lazySchema(() =>
  z.object({
    color: z.string().min(1).max(32).nullable(),
    mascot: chatAppearanceMarkSchema.nullable(),
  }),
);
export type TaskAppearance = z.infer<typeof taskAppearanceSchema>;

/**
 * `epic.setTaskKind@1.0`: sets a cloud task's kind and its look together;
 * `appearance: null` clears the look.
 */
export const setTaskKindRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    kind: taskKindSchema,
    appearance: taskAppearanceSchema.nullable(),
  }),
);
export type SetTaskKindRequest = z.infer<typeof setTaskKindRequestSchema>;
const setTaskKindResponseSchema = lazySchema(() => z.object({}));
export const epicSetTaskKindV10 = defineRpcContract({
  method: "epic.setTaskKind",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setTaskKindRequestSchema,
  responseSchema: setTaskKindResponseSchema,
});
