import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";

/**
 * `assistant` is a person's one personal-assistant task (`assistantTaskIdFor`).
 * It is set at creation and never by `epic.setTaskKind`, and no list returns it.
 */
export const taskKindSchema = lazySchema(() =>
  z.enum(["task", "factory", "assistant"]),
);
export type TaskKind = z.infer<typeof taskKindSchema>;

/**
 * A task's or factory's look: a JSON object that only the GUI interprets. The
 * host and the cloud store and carry it as written, every key kept; a GUI
 * draws the names it has art for (its `color` and `mascot`) and takes any
 * other value as unset.
 */
export const taskAppearanceSchema = lazySchema(() =>
  z.record(z.string(), z.unknown()),
);
export type TaskAppearance = z.infer<typeof taskAppearanceSchema>;

/**
 * The longest look a write may carry, serialized: far above any look a GUI
 * draws, and inside the cloud's text column.
 */
const TASK_APPEARANCE_MAX_JSON_LENGTH = 4096;

/**
 * A task's kind and look as one answer carries them. `appearance` is absent
 * where the answer says nothing about the look.
 */
export const taskKindFactsSchema = lazySchema(() =>
  z.object({
    kind: taskKindSchema,
    appearance: taskAppearanceSchema.nullable().optional(),
  }),
);
export type TaskKindFacts = z.infer<typeof taskKindFactsSchema>;

/**
 * `epic.setTaskKind@1.0`: sets a cloud task's kind. A task that becomes a
 * factory takes the look sent with it; asking a factory to be a factory again
 * changes nothing, so this method never changes a factory's look afterwards.
 */
export const setTaskKindRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    kind: taskKindSchema,
    appearance: taskAppearanceSchema
      .refine(
        (look) =>
          JSON.stringify(look).length <= TASK_APPEARANCE_MAX_JSON_LENGTH,
        {
          message: `appearance is over ${String(TASK_APPEARANCE_MAX_JSON_LENGTH)} characters`,
        },
      )
      .nullable(),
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
