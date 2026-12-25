import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";

/** A reference row's own words and search anchor, for `Row` and its kin. */
export function rowOf(definition: SettingsRowDefinition) {
  return {
    label: definition.label,
    detail: definition.description ?? undefined,
    anchor: definition.anchor,
  };
}
