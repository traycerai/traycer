import {
  deriveThemeColors,
  normalizeThemeColor,
  type ThemeDefinition,
  type ThemeToken,
} from "@/lib/themes/theme-definition";
import { themeColor, type Appearance } from "./palette";

/** The light and dark versions met while one theme is being edited. */
export type Variants = Partial<Record<Appearance, ThemeDefinition>>;

export function draftColor(theme: ThemeDefinition, token: ThemeToken): string {
  return (
    themeColor(theme.base, theme.appearance, theme.colors, token) ?? "#808080ff"
  );
}

/**
 * One color changed. A basic color, the background or the accent, sets every
 * other color again unless `single`.
 */
export function withColor(
  draft: ThemeDefinition,
  token: ThemeToken,
  value: string,
  single: boolean,
): ThemeDefinition {
  const color = normalizeThemeColor(value);
  if (color === null) return draft;
  if (single || (token !== "background" && token !== "primary"))
    return { ...draft, colors: { ...draft.colors, [token]: color } };
  return {
    ...draft,
    colors: {
      ...draft.colors,
      ...deriveThemeColors(
        token === "background" ? color : draftColor(draft, "background"),
        token === "primary" ? color : draftColor(draft, "primary"),
        draft.appearance,
      ),
    },
  };
}

export interface Switched {
  readonly draft: ThemeDefinition;
  readonly variants: Variants;
  /** The theme came from a pack, so the edit goes on in a copy of it. */
  readonly copied: boolean;
}

/**
 * The same theme in the other appearance: the version met before, the saved
 * one, or a new one from its accent. A pack holds independent themes rather
 * than a light and dark pair, so one from a pack is copied out first.
 */
export function withAppearance(
  draft: ThemeDefinition,
  appearance: Appearance,
  variants: Variants,
  saved: readonly ThemeDefinition[],
  newId: () => string,
): Switched {
  const pack = draft.collection?.id;
  const siblings =
    pack === undefined
      ? []
      : saved.filter((theme) => theme.collection?.id === pack);
  const pair =
    pack?.startsWith("custom:") === true &&
    (["light", "dark"] as const).every(
      (mode) =>
        siblings.filter((theme) => theme.appearance === mode).length < 2,
    );
  const copied = pack !== undefined && !pair;
  const current = copied
    ? { ...draft, id: newId(), collection: undefined }
    : draft;
  const collection = current.collection ?? {
    id: `custom:${current.id}`,
    name: current.name,
  };
  const kept: Variants = {
    ...(copied ? {} : variants),
    [current.appearance]: { ...current, collection },
  };
  const other =
    kept[appearance] ??
    saved.find(
      (theme) =>
        theme.collection?.id === collection.id &&
        theme.appearance === appearance,
    );
  return {
    variants: kept,
    copied,
    draft:
      other !== undefined
        ? { ...other, name: draft.name, collection }
        : {
            ...current,
            id: `${current.id}-${appearance}`,
            appearance,
            collection,
            colors: deriveThemeColors(
              appearance === "dark" ? "#18181b" : "#fafafa",
              draftColor(draft, "primary"),
              appearance,
            ),
            syntax: null,
          },
  };
}

/** What saving writes: every version edited, all under the draft's name. */
export function themesToSave(
  draft: ThemeDefinition,
  variants: Variants,
): ThemeDefinition[] {
  const name = draft.name.trim();
  return Object.values({ ...variants, [draft.appearance]: draft }).map(
    (theme) => ({
      ...theme,
      name,
      ...(theme.collection?.id.startsWith("custom:")
        ? { collection: { ...theme.collection, name } }
        : {}),
    }),
  );
}
