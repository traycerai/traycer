/**
 * WHICH OFFICES EXIST, and what a person can choose - the names alone, with no
 * way to draw any of them.
 *
 * A LEAF ON PURPOSE: this module imports nothing, and nothing that imports it
 * pays for a renderer. The registry in `views/office-view.ts` pulls in every
 * planner, measurer and painter for all six views, so a module that only needs
 * to know the NAMES - the settings store validating a persisted default, the
 * tile schema parsing a saved choice, a `Select` listing its options - used to
 * evaluate that whole graph to read one array of strings.
 *
 * `Record<OfficeViewId, OfficeView>` requires a registry entry for every id.
 * The registry vocabulary test checks that the ids match the keys in order.
 */

export type OfficeViewId =
  | "floor"
  | "towers"
  | "building"
  | "mission-control"
  | "campus"
  | "city";

/** Registry order, including retired layouts excluded from the picker. */
export const OFFICE_VIEW_IDS: ReadonlyArray<OfficeViewId> = [
  "floor",
  "towers",
  "building",
  "mission-control",
  "campus",
  "city",
];

/**
 * The display name for each view, HERE rather than only on the registry's
 * `OfficeView.label`, for the same reason the ids are: a control that offers
 * the choice - the Appearance default's `Select` - needs the words without
 * evaluating `views/office-view.ts` and every planner, measurer and painter it
 * statically pulls in. The registry's `label` is pinned equal to this entry by
 * `office-view-registry-vocabulary.test.ts`, so the two cannot drift.
 */
export const OFFICE_VIEW_LABELS: Readonly<Record<OfficeViewId, string>> = {
  floor: "Floor",
  towers: "Towers",
  building: "Building",
  "mission-control": "Mission control",
  campus: "Campus",
  city: "City",
};

/** Views offered in the app. Retired layout ids remain readable for migration. */
export type OfficeViewChoice =
  | "floor"
  | "building"
  | "mission-control"
  | "campus";

export const OFFICE_VIEW_CHOICES: ReadonlyArray<OfficeViewChoice> = [
  "floor",
  "building",
  "mission-control",
  "campus",
];

/** Narrow raw strings from both the tile picker and Appearance settings. */
export function isOfficeViewChoice(value: string): value is OfficeViewChoice {
  return OFFICE_VIEW_CHOICES.some((choice) => choice === value);
}
