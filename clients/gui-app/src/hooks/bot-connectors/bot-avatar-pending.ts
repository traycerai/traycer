import { z } from "zod";
import {
  connectorBotKeySchema,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { botAvatarPendingKey } from "@/lib/persist";
import {
  MASCOT_ACCESSORIES,
  MASCOT_EYEWEAR,
  MASCOT_SHAPES,
} from "@/lib/task-bots/mascot-mark";

/** Pictures kept for one account at most; the one kept longest goes first. */
const MAX_KEPT_PICTURES = 32;

const keptPictureSchema = z.strictObject({
  bot: connectorBotKeySchema,
  look: z.strictObject({
    shape: z.enum(MASCOT_SHAPES),
    ramp: z.strictObject({
      hue: z.number(),
      tones: z
        .tuple([z.string(), z.string(), z.string(), z.string(), z.string()])
        .readonly(),
      eye: z.string(),
      white: z.string(),
    }),
    eyewear: z.enum(MASCOT_EYEWEAR),
    accessory: z.enum(MASCOT_ACCESSORIES),
  }),
  /** The settings version the look was saved against: once staged, the staged token. */
  revision: z.string().nullable(),
  staged: z
    .strictObject({
      pictureId: z.string(),
      expectedUpdatedAt: z.string().nullable(),
    })
    .nullable(),
});

const keptPicturesSchema = z.strictObject({
  version: z.literal(1),
  pictures: z.array(keptPictureSchema),
});

/** A bot's picture on its way to the server, as kept across a reload. */
export type KeptBotPicture = z.infer<typeof keptPictureSchema>;

function sameBot(a: ConnectorBotKey, b: ConnectorBotKey): boolean {
  return (
    a.taskId === b.taskId &&
    a.botOwnerKey === b.botOwnerKey &&
    a.botChatId === b.botChatId
  );
}

/** The pictures kept for `identity`; none when the storage holds nothing readable. */
export function keptBotPictures(identity: string): readonly KeptBotPicture[] {
  try {
    const raw = window.localStorage.getItem(botAvatarPendingKey(identity));
    if (raw === null) return [];
    const kept = keptPicturesSchema.safeParse(JSON.parse(raw));
    return kept.success ? kept.data.pictures : [];
  } catch {
    return [];
  }
}

function writeKept(
  identity: string,
  pictures: readonly KeptBotPicture[],
): void {
  const key = botAvatarPendingKey(identity);
  try {
    if (pictures.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify({ version: 1, pictures }));
  } catch {
    // Storage that is full or refused keeps the picture for this run only.
  }
}

/** Keeps `picture` as its bot's one picture for `identity`. */
export function keepBotPicture(
  identity: string,
  picture: KeptBotPicture,
): void {
  const others = keptBotPictures(identity).filter(
    (kept) => !sameBot(kept.bot, picture.bot),
  );
  writeKept(identity, [...others, picture].slice(-MAX_KEPT_PICTURES));
}

export function forgetBotPicture(identity: string, bot: ConnectorBotKey): void {
  const kept = keptBotPictures(identity);
  const rest = kept.filter((picture) => !sameBot(picture.bot, bot));
  if (rest.length !== kept.length) writeKept(identity, rest);
}

/** Forgets every picture kept for `identity`, once that sign-in has ended. */
export function forgetBotPictures(identity: string): void {
  writeKept(identity, []);
}
