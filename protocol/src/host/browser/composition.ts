import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { z } from "zod";

export const BROWSER_COMPOSITION_TEXT_LIMIT = 16_384;

const browserCompositionTextSchema = lazySchema(() =>
  z.string().max(BROWSER_COMPOSITION_TEXT_LIMIT),
);

const browserCompositionUpdateSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("update"),
      text: browserCompositionTextSchema,
      selectionStart: z.number().int().nonnegative(),
      selectionEnd: z.number().int().nonnegative(),
    })
    .strict()
    .refine(
      ({ text, selectionStart, selectionEnd }) =>
        selectionStart <= selectionEnd && selectionEnd <= text.length,
      {
        path: ["selectionEnd"],
        message:
          "The selection must be an ordered range within the marked text.",
      },
    ),
);

const browserCompositionCancelSchema = lazySchema(() =>
  z.object({ kind: z.literal("cancel") }).strict(),
);

export const browserMarkedCompositionOperationSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCompositionUpdateSchema,
    browserCompositionCancelSchema,
  ]),
);

export const browserCompositionOperationSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    browserCompositionUpdateSchema,
    z
      .object({
        kind: z.literal("commit"),
        text: browserCompositionTextSchema.min(1),
      })
      .strict(),
    browserCompositionCancelSchema,
  ]),
);

export type BrowserCompositionOperation = z.infer<
  typeof browserCompositionOperationSchema
>;
