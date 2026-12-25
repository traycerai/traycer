/**
 * An environment's sprite sheets: the images in its `sprite-sheets/` folder
 * that bots' icons are cut from. A sheet is one image of equal square cells,
 * one icon per cell in reading order, and its file name says how it is cut:
 * `<name>.avatars-<columns>x<rows>.<png|webp|jpg|jpeg>`. A file in the folder
 * whose name does not say so is no sheet.
 *
 * `environment.configuration.spriteSheets.list` - the sheets the serving
 * computer holds. `environment.configuration.spriteSheets.read` - one sheet's
 * image. `environment.configuration.spriteSheets.setDefault` - which sheet
 * new bots are given. `environment.configuration.spriteSheets.add` - adds a
 * sheet, or replaces one. `environment.configuration.spriteSheets.remove` -
 * removes one. Optional capabilities with `degrade: { kind: "unsupported" }`.
 *
 * The environment's synced files are the authority: the folder on a computer
 * is a copy of them, and a change made in the folder itself is no change.
 * The defaults are a file of the same folder, `defaults.json`, so they reach
 * every computer of the environment the way the sheets do.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The most cells a sheet may be cut into. */
export const SPRITE_SHEET_MAX_CELLS = 64;
/** The largest sheet image a computer serves. */
export const SPRITE_SHEET_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The colours a computer gives a bot it hands a sheet icon to, as `#rrggbb`:
 * the ones a bot's settings offer. A bot saves the colour itself, never its
 * place here, so this list can grow without recolouring a saved bot.
 */
export const SPRITE_ICON_COLORS = [
  "#6aa7f5",
  "#e3ad55",
  "#a78bf0",
  "#63c58e",
  "#ee7fb6",
  "#4fc3c8",
  "#f08a7a",
  "#a3d65c",
  "#4a6fe3",
  "#d47ee6",
  "#8d9bb0",
  "#94529c",
] as const;

const SPRITE_SHEET_FILE_NAME_PATTERN =
  /^(.+)\.avatars-([1-9]\d?)x([1-9]\d?)\.(png|webp|jpe?g)$/i;

export interface SpriteSheetGrid {
  /** The sheet's name as a person reads it: the file name before `.avatars-`. */
  readonly title: string;
  readonly columns: number;
  readonly rows: number;
  readonly mediaType: "image/png" | "image/webp" | "image/jpeg";
}

/**
 * How the file named `fileName` (no directory) is cut, or `null` when the
 * name is not a sheet's: it does not follow the grammar, or it asks for fewer
 * than two cells or more than {@link SPRITE_SHEET_MAX_CELLS}.
 */
export function spriteSheetGridOf(fileName: string): SpriteSheetGrid | null {
  const match = SPRITE_SHEET_FILE_NAME_PATTERN.exec(fileName);
  if (match === null) return null;
  const columns = Number(match[2]);
  const rows = Number(match[3]);
  const cells = columns * rows;
  if (cells < 2 || cells > SPRITE_SHEET_MAX_CELLS) return null;
  const extension = match[4].toLowerCase();
  return {
    title: match[1],
    columns,
    rows,
    mediaType:
      extension === "png"
        ? "image/png"
        : extension === "webp"
          ? "image/webp"
          : "image/jpeg",
  };
}

const environmentIdSchema = lazySchema(() => z.string().min(1));
/** A sheet's file name inside `sprite-sheets/`: one path segment. */
export const spriteSheetFileNameSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(255)
    .refine((name) => spriteSheetGridOf(name) !== null && !/[/\\]/.test(name), {
      message: "not a sprite sheet file name",
    }),
);

export const environmentSpriteSheetSchema = lazySchema(() =>
  z.object({
    fileName: z.string().min(1).max(255),
    columns: z.number().int().positive(),
    rows: z.number().int().positive(),
    /** Lowercase hex SHA-256 of the image, so a changed sheet is read again. */
    sha256: z.string().length(64),
    byteLength: z.number().int().nonnegative(),
  }),
);
export type EnvironmentSpriteSheet = z.infer<
  typeof environmentSpriteSheetSchema
>;

/**
 * Which sheet a new bot's icon is cut from: `tasks[taskId]` for a task with
 * an entry of its own, else `environment`. Each is a sheet's file name, and
 * may name a sheet the folder no longer holds.
 */
export const spriteSheetDefaultsSchema = lazySchema(() =>
  z.object({
    environment: z.string().min(1).max(255).nullable(),
    tasks: z.record(z.string().min(1), z.string().min(1).max(255)),
  }),
);
export type SpriteSheetDefaults = z.infer<typeof spriteSheetDefaultsSchema>;

const storedSpriteSheetDefaultsSchema = lazySchema(() =>
  z.object({
    environment: z.string().min(1).max(255).nullable().catch(null),
    tasks: z
      .record(z.string(), z.unknown())
      .catch({})
      .transform((tasks) => {
        const kept: Record<string, string> = {};
        for (const [taskId, fileName] of Object.entries(tasks)) {
          if (
            taskId.length > 0 &&
            typeof fileName === "string" &&
            fileName.length > 0 &&
            fileName.length <= 255
          ) {
            kept[taskId] = fileName;
          }
        }
        return kept;
      }),
  }),
);

/**
 * The defaults `text` (the content of `defaults.json`) holds. Text that is
 * no JSON object holds none; an entry that is no file name is left out.
 */
export function parseSpriteSheetDefaults(
  text: string | null,
): SpriteSheetDefaults {
  const none: SpriteSheetDefaults = { environment: null, tasks: {} };
  if (text === null) return none;
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    return none;
  }
  return storedSpriteSheetDefaultsSchema.safeParse(stored).data ?? none;
}

/**
 * `environment.configuration.spriteSheets.list@1.0`: the sheets in the
 * environment's folder on the computer that answers, by file name, and its
 * defaults as stored. `not_served` when that computer does not hold the
 * environment's folder.
 */
export const environmentSpriteSheetsListRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export const environmentSpriteSheetsListResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("listed"),
      sheets: z.array(environmentSpriteSheetSchema),
      defaults: spriteSheetDefaultsSchema,
    }),
    z.object({ outcome: z.literal("not_served") }),
  ]),
);
export type EnvironmentSpriteSheetsListResponse = z.infer<
  typeof environmentSpriteSheetsListResponseSchema
>;

export const environmentConfigurationSpriteSheetsListV10 = defineRpcContract({
  method: "environment.configuration.spriteSheets.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentSpriteSheetsListRequestSchema,
  responseSchema: environmentSpriteSheetsListResponseSchema,
});

/**
 * `environment.configuration.spriteSheets.read@1.0`: one sheet's image, from
 * the environment's folder on the computer that answers, or, when that
 * computer does not hold the folder, from the environment's synced files as
 * the person asking. `not_found` when there is no sheet of that name, it is
 * over {@link SPRITE_SHEET_MAX_BYTES}, or the person may not read the
 * environment. `not_served` when the computer neither holds the folder nor
 * can ask for the synced file.
 */
export const environmentSpriteSheetsReadRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    fileName: spriteSheetFileNameSchema,
  }),
);
export const environmentSpriteSheetsReadResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("read"),
      mediaType: z.enum(["image/png", "image/webp", "image/jpeg"]),
      sha256: z.string().length(64),
      bytesBase64: z.string(),
    }),
    z.object({ outcome: z.literal("not_found") }),
    z.object({ outcome: z.literal("not_served") }),
  ]),
);
export type EnvironmentSpriteSheetsReadResponse = z.infer<
  typeof environmentSpriteSheetsReadResponseSchema
>;

export const environmentConfigurationSpriteSheetsReadV10 = defineRpcContract({
  method: "environment.configuration.spriteSheets.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentSpriteSheetsReadRequestSchema,
  responseSchema: environmentSpriteSheetsReadResponseSchema,
});

/**
 * `environment.configuration.spriteSheets.setDefault@1.0`: names the sheet
 * new bots are given, for one task (`taskId`) or for every task with no
 * entry of its own (`taskId: null`). `fileName: null` clears that entry.
 * `not_found` when the environment has no sheet of that name. `not_saved`
 * when the environment's synced files did not take the change.
 */
export const environmentSpriteSheetsSetDefaultRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    taskId: z.string().min(1).nullable(),
    fileName: spriteSheetFileNameSchema.nullable(),
  }),
);
export const environmentSpriteSheetsSetDefaultResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("saved") }),
    z.object({ outcome: z.literal("not_found") }),
    z.object({ outcome: z.literal("not_served") }),
    z.object({ outcome: z.literal("not_saved") }),
  ]),
);
export type EnvironmentSpriteSheetsSetDefaultResponse = z.infer<
  typeof environmentSpriteSheetsSetDefaultResponseSchema
>;

export const environmentConfigurationSpriteSheetsSetDefaultV10 =
  defineRpcContract({
    method: "environment.configuration.spriteSheets.setDefault",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: environmentSpriteSheetsSetDefaultRequestSchema,
    responseSchema: environmentSpriteSheetsSetDefaultResponseSchema,
  });

/**
 * `environment.configuration.spriteSheets.add@1.0`: saves `bytesBase64` as
 * the sheet `fileName` in the environment's synced files. `exists` when the
 * environment has a sheet of that name and `replace` is false, with nothing
 * changed. `invalid` when the bytes are over {@link SPRITE_SHEET_MAX_BYTES}
 * or are no image of the kind the name says. `not_saved` when the synced
 * files did not take the change.
 */
export const environmentSpriteSheetsAddRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    fileName: spriteSheetFileNameSchema,
    bytesBase64: z.string().min(1),
    replace: z.boolean(),
  }),
);
export const environmentSpriteSheetsAddResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("saved") }),
    z.object({ outcome: z.literal("exists") }),
    z.object({ outcome: z.literal("invalid") }),
    z.object({ outcome: z.literal("not_served") }),
    z.object({ outcome: z.literal("not_saved") }),
  ]),
);
export type EnvironmentSpriteSheetsAddResponse = z.infer<
  typeof environmentSpriteSheetsAddResponseSchema
>;

export const environmentConfigurationSpriteSheetsAddV10 = defineRpcContract({
  method: "environment.configuration.spriteSheets.add",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentSpriteSheetsAddRequestSchema,
  responseSchema: environmentSpriteSheetsAddResponseSchema,
});

/**
 * `environment.configuration.spriteSheets.remove@1.0`: removes the sheet
 * `fileName` from the environment's synced files, and every default that
 * names it. `not_found` when the environment has no sheet of that name.
 * `not_saved` when the synced files did not take the change.
 */
export const environmentSpriteSheetsRemoveRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    fileName: spriteSheetFileNameSchema,
  }),
);
export const environmentSpriteSheetsRemoveResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("removed") }),
    z.object({ outcome: z.literal("not_found") }),
    z.object({ outcome: z.literal("not_served") }),
    z.object({ outcome: z.literal("not_saved") }),
  ]),
);
export type EnvironmentSpriteSheetsRemoveResponse = z.infer<
  typeof environmentSpriteSheetsRemoveResponseSchema
>;

export const environmentConfigurationSpriteSheetsRemoveV10 = defineRpcContract({
  method: "environment.configuration.spriteSheets.remove",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentSpriteSheetsRemoveRequestSchema,
  responseSchema: environmentSpriteSheetsRemoveResponseSchema,
});
