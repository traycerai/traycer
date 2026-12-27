/**
 * What a chat's tab last saw of the chat's own model, saved on its tile. The
 * message box shows it until the computer's lists have answered; it is never
 * offered, sent or saved as a setting.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  guiAgentModelMaxModeSchema,
  guiAgentModelOptionSchema,
  guiAgentModelUltracodeSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";

const MAX_KEY_LENGTH = 4096;
const MAX_LABEL_LENGTH = 256;
const MAX_MARKS_LENGTH = 8192;

const labelSchema = z
  .string()
  .max(MAX_LABEL_LENGTH)
  .refine((label) => label.trim().length > 0);

const chatModelNameSchema = lazySchema(() =>
  z.object({
    key: z.string().max(MAX_KEY_LENGTH),
    /** None where the computer's list no longer has the model. */
    label: labelSchema.optional(),
  }),
);

const chatModelMarksSchema = lazySchema(() =>
  z.object({
    /** The catalog's row, down to what the model chip is drawn from. */
    model: guiAgentModelOptionSchema
      .extend({
        description: z.null().catch(null),
        deprecationNotice: z.null().catch(null),
        metadata: guiAgentModelUltracodeSchema.extend({
          maxMode: guiAgentModelMaxModeSchema.optional(),
        }),
      })
      .optional(),
    /** The account's mark on the chip. */
    account: z
      .object({
        profileId: z.string(),
        accentColor: z.string().nullable(),
        label: labelSchema,
      })
      .optional(),
  }),
);

export type ChatModelLook = z.infer<typeof chatModelNameSchema> &
  z.infer<typeof chatModelMarksSchema>;

/** Marks this build cannot read, or too long to keep, leave the name alone. */
export function parseChatModelLook(value: unknown): ChatModelLook | null {
  const name = chatModelNameSchema.safeParse(value);
  if (!name.success) return null;
  const marks = chatModelMarksSchema.safeParse(value);
  return marks.success && JSON.stringify(marks.data).length <= MAX_MARKS_LENGTH
    ? { ...name.data, ...marks.data }
    : name.data;
}

export function sameChatModelLook(
  a: ChatModelLook | undefined,
  b: ChatModelLook | undefined,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
