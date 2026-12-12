import {
  getLeftPanelDefinition,
  type LeftPanelMetadataDefinition,
} from "@/components/epic-canvas/sidebar/left-panel-registry";
import { visibleRailPanelIds, type RailEntry } from "@/lib/layout/rail";
import type {
  LeftPanelId,
  PanelVisibilityOverrideById,
} from "@/lib/left-panel-ids";

/**
 * The mobile "Switch tab" sheet's categories: the desktop rail's panels, read
 * off the same layout the rail draws from, since a phone has no rail.
 *
 * - `bar` is the scrollable chip row, in the user's rail order (the order
 *   Settings > Layout > Sidebar lists and drags).
 * - `more` is every panel the user explicitly turned off there, in the same
 *   order, behind the bar's trailing "More" entry. On the desktop that switch
 *   removes the icon; on the phone it only demotes the chip.
 *
 * Every panel `listed` keeps is always on one of the two. The phone's task
 * drawer lists every panel; the pane form's sheet, which has no list for Bots,
 * Threads or Skills, keeps them out (`listedInSheet`). The desktop rail's
 * presence rules
 * (Pull requests only with PRs, Comments only with a revealed thread) do NOT
 * apply here: `Auto` reads as shown. The sheet is the only surface that lists
 * a panel's contents on a phone - the PR panel's host picker is how PRs on
 * another machine are discovered, and an anchor tap lands on Comments - so a
 * panel that came and went with presence would strand the user.
 *
 * Identity (title + icon) is the registry's, so mobile never forks the copy.
 */
export interface SwitcherCategories {
  readonly bar: ReadonlyArray<LeftPanelMetadataDefinition>;
  readonly more: ReadonlyArray<LeftPanelMetadataDefinition>;
}

const TASK_PANEL_VIEW_IDS: ReadonlyArray<LeftPanelId> = [
  "bots",
  "threads",
  "skills",
];

/** The panels the sheet has a list for: all but the task drawer's own views. */
export function listedInSheet(panelId: LeftPanelId): boolean {
  return !TASK_PANEL_VIEW_IDS.includes(panelId);
}

export function switcherCategories(
  rail: ReadonlyArray<RailEntry>,
  visibilityOverrideById: PanelVisibilityOverrideById,
  listed: (panelId: LeftPanelId) => boolean,
): SwitcherCategories {
  const bar: LeftPanelMetadataDefinition[] = [];
  const more: LeftPanelMetadataDefinition[] = [];
  for (const panelId of visibleRailPanelIds(rail, listed)) {
    const definition = getLeftPanelDefinition(panelId);
    if (visibilityOverrideById[panelId] === false) more.push(definition);
    else bar.push(definition);
  }
  return { bar, more };
}

/**
 * The category a list shows for the task's chosen panel: that panel while the
 * list has it, else the list's first. The choice itself stays as it is, so a
 * list without the chosen panel (the sheet has no Bots, Threads or Skills) or
 * one whose id this build does not know never overwrites it. `null` only for
 * a list with no category at all.
 */
export function shownCategory(
  categories: SwitcherCategories,
  chosen: LeftPanelId | null,
): LeftPanelId | null {
  const listed = [...categories.bar, ...categories.more];
  if (chosen !== null && listed.some((definition) => definition.id === chosen))
    return chosen;
  return listed.at(0)?.id ?? null;
}
