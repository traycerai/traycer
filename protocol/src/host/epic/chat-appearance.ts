import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * A chat's mascot: the icon a bot's chat is drawn with.
 *
 * Every value is a NAME the GUI draws from, never pixels, and every name is an
 * open string rather than an enum: a client draws the names it has art for and
 * takes any other as no choice, so a newer client adding a shape, colour or
 * accessory never makes an older reader refuse the row the appearance rides in.
 * Bounded so a row stays small; the host stores the value as written.
 */
export const chatAppearanceMarkSchema = lazySchema(() =>
  z.object({
    kind: z.literal("mascot"),
    shape: z.string().min(1).max(64),
  }),
);
export type ChatAppearanceMark = z.infer<typeof chatAppearanceMarkSchema>;

/**
 * One icon of a sprite sheet in the chat's environment
 * (`host/environment/sprite-sheets.ts`): the sheet's file name and the cell,
 * counted from 0 in reading order. A name, as every other part is: a client
 * that cannot read the sheet, or finds no such cell in it, draws the mascot.
 */
export const chatAppearanceSpriteSchema = lazySchema(() =>
  z.object({
    sheet: z.string().min(1).max(255),
    cell: z.number().int().min(0).max(63),
  }),
);
export type ChatAppearanceSprite = z.infer<typeof chatAppearanceSpriteSchema>;

/**
 * A mark, eyewear or accessory is `null` for the default the GUI derives from
 * the chat's id. `createdColor` is the colour the chat was given at creation,
 * which clearing `color` brings back. `sprite`, when set, is drawn in place
 * of the mascot, on the chat's colour.
 */
export const chatAppearanceSchema = lazySchema(() =>
  z.object({
    mark: chatAppearanceMarkSchema.nullable(),
    color: z.string().min(1).max(32).nullable(),
    eyewear: z.string().min(1).max(64).nullable().optional(),
    accessory: z.string().min(1).max(64).nullable().optional(),
    createdColor: z.string().min(1).max(32).nullable().optional(),
    sprite: chatAppearanceSpriteSchema.nullable().optional(),
  }),
);
export type ChatAppearance = z.infer<typeof chatAppearanceSchema>;

/**
 * `epic.setChatAppearance@1.0`: replaces one chat's appearance; `null` clears
 * it. Owner only: a chat the caller does not own answers `updated: false`,
 * the same answer as a chat this host does not hold.
 */
export const setChatAppearanceRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    appearance: chatAppearanceSchema.nullable(),
  }),
);
export type SetChatAppearanceRequest = z.infer<
  typeof setChatAppearanceRequestSchema
>;

export const setChatAppearanceResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type SetChatAppearanceResponse = z.infer<
  typeof setChatAppearanceResponseSchema
>;
