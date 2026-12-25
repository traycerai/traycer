import {
  SPRITE_SHEET_MAX_BYTES,
  spriteSheetGridOf,
} from "@traycer/protocol/host/environment/sprite-sheets";

/** The largest sheet image, as a person reads it. */
export const SPRITE_SHEET_MAX_SIZE = `${String(SPRITE_SHEET_MAX_BYTES / (1024 * 1024))} MB`;

/** The folder of a task's artifacts that holds the sheets an agent drafted. */
const SPRITE_SHEET_DRAFT_FOLDER = "sprite-sheets";

/** A drafted sheet: the file's name, and the name a person reads. */
export interface SpriteSheetDraft {
  readonly fileName: string;
  readonly title: string;
}

/**
 * The sheet the file at `path` drafts, or `null` when it drafts none: its
 * name is no sheet's, or its folder is not the one drafts are saved in.
 */
export function spriteSheetDraftOf(path: string): SpriteSheetDraft | null {
  const segments = path.split(/[\\/]/u);
  const fileName = segments.at(-1) ?? "";
  if (segments.at(-2) !== SPRITE_SHEET_DRAFT_FOLDER) return null;
  const grid = spriteSheetGridOf(fileName);
  return grid === null ? null : { fileName, title: grid.title };
}
