// The one definition of the copy a settings editor was shown. Every read an
// editor shows its values from carries it through this file, and so does the
// receipt of a save, so the two are compared as the same thing.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  environmentOsSchema,
  type EnvironmentOs,
} from "@traycer/protocol/host/environment/environment-os";

/**
 * The computer's copy of the configuration that a read answered from: the
 * copy it received, once every item of it is in place on the computer,
 * unchanged from the read's start to its end, named by the binding it was
 * received under and its revision. Null when the read answered from anything
 * else, or the copy moved while it ran. A save made from an editor that could
 * not read the service is applied by itself only when the copy at the save is
 * this same copy.
 */
export const settingsShownCopySchema = lazySchema(() =>
  z
    .object({
      environmentId: z.string().min(1),
      bindingGeneration: z.number().int().nonnegative(),
      sharingGeneration: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
    })
    .nullable(),
);

export type SettingsShownCopy = {
  readonly environmentId: string;
  readonly bindingGeneration: number;
  readonly sharingGeneration: number;
  readonly revision: number;
} | null;

/** Whether two named copies are the same one; a copy nobody named is no one's. */
export function sameShownCopy(
  left: SettingsShownCopy,
  right: SettingsShownCopy,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.environmentId === right.environmentId &&
    left.bindingGeneration === right.bindingGeneration &&
    left.sharingGeneration === right.sharingGeneration &&
    left.revision === right.revision
  );
}

/**
 * A read an editor shows at its next minor: the same fields, and the copy they
 * came from. Built from the definition, as `withSettingsSaveProposalId` is.
 */
export function withSettingsShownCopy<Shape extends z.ZodRawShape>(
  response: z.ZodObject<Shape>,
) {
  return z.object({
    ...response._zod.def.shape,
    shownCopy: settingsShownCopySchema,
  });
}

/** An older computer's answer names no copy. */
export function withNoShownCopy<Response extends object>(
  response: Response,
): Response & { readonly shownCopy: null } {
  return { ...response, shownCopy: null };
}

/**
 * For a read that shows per-OS items whose save names no OS: the OS of the row
 * the shown copy holds for each item, one entry per item key. An item the copy
 * holds no row for is absent. Null whenever `shownCopy` is. A list rather than
 * a map, because an item key is any name a person chose, `__proto__` included.
 */
export const settingsShownRowsSchema = lazySchema(() =>
  z
    .array(z.strictObject({ key: z.string(), os: environmentOsSchema }))
    .nullable(),
);

export type SettingsShownRows = { key: string; os: EnvironmentOs }[] | null;

/** A read of per-OS items at its next minor: the copy, and the row each item came from. */
export function withSettingsShownRows<Shape extends z.ZodRawShape>(
  response: z.ZodObject<Shape>,
) {
  return z.object({
    ...response._zod.def.shape,
    shownCopy: settingsShownCopySchema,
    shownRows: settingsShownRowsSchema,
  });
}

/** An older computer's answer names no copy, so no rows. */
export function withNoShownRows<Response extends object>(
  response: Response,
): Response & { readonly shownCopy: null; readonly shownRows: null } {
  return { ...response, shownCopy: null, shownRows: null };
}
