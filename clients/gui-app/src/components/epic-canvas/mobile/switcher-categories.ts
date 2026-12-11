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
 * Every panel the sheet has a list for is always on one of the two. Bots,
 * Threads and Skills are not among them: the task panel's drawer is where a
 * phone shows those. The desktop rail's presence rules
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

export function switcherCategories(
  rail: ReadonlyArray<RailEntry>,
  visibilityOverrideById: PanelVisibilityOverrideById,
): SwitcherCategories {
  const bar: LeftPanelMetadataDefinition[] = [];
  const more: LeftPanelMetadataDefinition[] = [];
  const listed = visibleRailPanelIds(
    rail,
    (panelId) => !TASK_PANEL_VIEW_IDS.includes(panelId),
  );
  for (const panelId of listed) {
    const definition = getLeftPanelDefinition(panelId);
    if (visibilityOverrideById[panelId] === false) more.push(definition);
    else bar.push(definition);
  }
  return { bar, more };
}
