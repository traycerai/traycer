import { LAYOUT_REGION_LIST } from "@/components/layout-editor/regions/region-facts";
import { surfaceGroupLabel } from "@/components/layout-editor/regions/region-grammar";
import type { RegionId } from "@/lib/layout/region-id";
import type { SettingsSearchEntry } from "@/lib/settings-search/settings-definitions";

/**
 * One settings-search result per layout region, generated from the registry.
 *
 * Generated rather than written out, because the registry already IS the one
 * description of a region's name, the surface it lives on and the words a
 * reader reaches for - a second copy in a `*.definitions.ts` collection could
 * only drift from it, and a region added without one would be unfindable.
 *
 * Every entry has `anchor: null` and carries the region instead: its row is
 * found by {@link layoutRegionRowSelector}, and is opened as well as landed on.
 *
 * A region its shell gate leaves out of this shell is left out here too, by
 * that same declared gate (`shellGate`): the Microphone where dictation is
 * refused, the Minimap where its rail is never drawn.
 */
export const LAYOUT_REGION_ENTRIES: ReadonlyArray<SettingsSearchEntry> =
  LAYOUT_REGION_LIST.map((region) => ({
    section: "appearance",
    anchor: null,
    region: region.id,
    kind: "setting",
    availableWhen: region.shellGate,
    label: region.name,
    description: region.where,
    group: surfaceGroupLabel(region.surface),
    keywords: [...region.keywords],
  }));

/**
 * The one way to find a region's ROW on the full-width page.
 *
 * A region is a row of its surface card's list now (L-95), and every list row
 * already carries its own id - so the row a result or the width-gate redirect
 * has to land on is `[data-sortable-id="<regionId>"]`, which is stable because
 * the registry's ids are. The two readings of Usage and resources are sections
 * rather than list rows, and carry `data-region-section` instead. It is NOT a
 * `data-settings-anchor`: those are the `*.definitions.ts` collections' own
 * tokens, and a region's row comes from the registry.
 *
 * Scoped by the caller to the panel it is looking inside, because the docked
 * inspector draws the same row ids for whichever region is selected and the
 * two can be on screen together in a split.
 */
export function layoutRegionRowSelector(regionId: RegionId): string {
  return `[data-sortable-id="${regionId}"], [data-region-section="${regionId}"]`;
}
