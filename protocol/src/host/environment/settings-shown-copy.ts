// The one definition of the copy a settings editor was shown. Every read an
// editor shows its values from carries it through this file, and so does the
// receipt of a save, so the two are compared as the same thing.
import { z } from "zod";

/**
 * The revision of the computer's copy of the configuration that a read
 * answered from: the copy it received, once every item of it is in place on
 * the computer, unchanged from the read's start to its end. Null when the read
 * answered from anything else, or the copy moved while it ran. A save made
 * from an editor that could not read the service is applied by itself only
 * when the copy at the save is this same revision.
 */
export function settingsShownCopySchema() {
  return z.number().int().nonnegative().nullable();
}

/** A read an editor shows at its next minor: the same fields, and the copy they came from. */
export function withSettingsShownCopy<Shape extends z.ZodRawShape>(
  response: z.ZodObject<Shape>,
) {
  return response.extend({ shownCopy: settingsShownCopySchema() });
}

/** An older computer's answer names no copy. */
export function withNoShownCopy<Response extends object>(
  response: Response,
): Response & { readonly shownCopy: null } {
  return { ...response, shownCopy: null };
}
