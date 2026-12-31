import type { ReactNode } from "react";
import { Rows2 } from "lucide-react";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import type { SortableListItem } from "@/components/layout-editor/inspector/sortable-list";
import { writeArrangement } from "@/lib/layout/arrangement-gestures";
import { regionFacts } from "@/components/layout-editor/regions/region-facts";
import {
  railPanelToStackBelow,
  removeRailDivider,
  stackRailPanelWithBelow,
  unstackRail,
  unstackRailPanel,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import {
  isRailStackDrawn,
  leftPanelIdForRailRegion,
  railStackMembers,
} from "@/lib/layout/rail";
import {
  LIVE,
  type ShownRowAvailability,
} from "@/components/layout-editor/regions/row-availability";
import { expandJoinedPanelSections } from "@/stores/epics/left-panel-store";
import {
  regionValuesHidden,
  type LayoutValues,
} from "@/lib/layout/layout-values";
import type { RailRegionId, RegionId } from "@/lib/layout/region-id";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";

// Order groups and surface cards share row builders and BARE_ROW even
// where the list has no drag gesture.

/**
 * What the area form adds to a row of one of these lists: its one display
 * control, its revert, and a disclosure that opens its details
 * in place (L-95, L-89). One seam rather than five props, so the form
 * decorates a row without the list learning what an area is.
 */
export interface SortableRowDecoration {
  readonly hint: string | null;
  readonly control: ReactNode;
  /** The row's revert, drawn after its name. */
  readonly revert: ReactNode;
  readonly detail: ReactNode;
  readonly open: boolean;
  readonly onToggleOpen: (() => void) | null;
  /**
   * What the row depends on (P1), drawn by the same row shell a form row
   * uses: the reason or note under its name, the control disabled with it.
   */
  readonly availability: ShownRowAvailability;
}

export type SortableRowDecorator = (id: string) => SortableRowDecoration;

/**
 * An undecorated row: what a host that decorates nothing leaves behind.
 *
 * Every builder below spreads the decoration FIRST and sets its own fields
 * after it. The two key sets are disjoint today, so the order is
 * invisible - which is the point: a field added to
 * {@link SortableRowDecoration} that happens to share a builder's name would
 * otherwise overwrite what the builder had just decided, silently.
 */
export const BARE_ROW: SortableRowDecoration = {
  hint: null,
  control: null,
  revert: null,
  detail: null,
  open: false,
  onToggleOpen: null,
  availability: LIVE,
};

const PLAIN_ROW = {
  glyph: null,
  divider: false,
  movable: true,
  onRemove: null,
  removeLabel: null,
  onStack: null,
  stackMembers: null,
} as const;

/**
 * Regions as rows, for a caller that has a list of them rather than an order
 * group - the Top bar, Chat and Status bar cards, whose regions sit in no list
 * a drag can reorder but are still rows of the same shape (L-95).
 */
export function regionRowItems<Id extends RegionId>(
  regionIds: ReadonlyArray<Id>,
  values: LayoutValues,
  decorate: SortableRowDecorator | null,
): ReadonlyArray<SortableListItem<Id>> {
  return regionIds.map((regionId) => regionRowItem(regionId, values, decorate));
}

export function regionRowItem<Id extends RegionId>(
  regionId: Id,
  values: LayoutValues,
  decorate: SortableRowDecorator | null,
): SortableListItem<Id> {
  const facts = regionFacts(regionId);
  const decoration = decorate === null ? BARE_ROW : decorate(regionId);
  return {
    ...decoration,
    ...PLAIN_ROW,
    id: regionId,
    label: facts.name,
    icon: facts.icon,
    // A row something else switches off reads as off, as a hidden one does:
    // the microphone while Voice input is off (C4).
    dimmed:
      regionValuesHidden(values[regionId]) ||
      decoration.availability.kind === "disabled",
  };
}

/**
 * Offer a join only from a standalone panel or the end of a stack to an
 * adjacent panel below, within the combined stack cap. Preserve panel order.
 */
export function railPanelOrderItem(
  regionId: RailRegionId,
  arrangement: LayoutArrangement,
  values: LayoutValues,
  decorate: SortableRowDecorator | null,
): SortableListItem<string> {
  const row = regionRowItem<RegionId>(regionId, values, decorate);
  const below = railPanelToStackBelow(arrangement.rail, regionId);
  return {
    ...row,
    onStack:
      below === null
        ? null
        : () => {
            writeArrangement(stackRailPanelWithBelow(arrangement, regionId));
            // A member joining a stack opens with its section showing (L-170),
            // even where the user had collapsed it before the join.
            expandJoinedPanelSections(
              leftPanelIdForRailRegion(regionId),
              leftPanelIdForRailRegion(below),
            );
          },
  };
}

/**
 * Unstack one member or remove the whole stack in one undo step per action.
 * Only the panels move, so the stack has no drag gesture. Dim it when fewer
 * than two members show because the rail then draws no stack.
 */
export function stackOrderItem(
  entryId: string,
  arrangement: LayoutArrangement,
  values: LayoutValues,
): SortableListItem<string> {
  return {
    ...BARE_ROW,
    ...PLAIN_ROW,
    id: entryId,
    label: "Stack",
    icon: Rows2,
    movable: false,
    dimmed: !isRailStackDrawn(
      entryId,
      (regionId) => values[regionId].shown !== "hidden",
    ),
    onRemove: () => {
      writeArrangement(unstackRail(arrangement, entryId));
    },
    removeLabel: "Remove stack",
    stackMembers: (railStackMembers(entryId) ?? []).map((member) => ({
      id: member,
      label: regionFacts(member).name,
      onUnstack: () => {
        writeArrangement(unstackRailPanel(arrangement, member));
      },
    })),
  };
}

/** The Remove button takes its accessible name from the Divider label. */
export function dividerOrderItem(
  entryId: string,
  arrangement: LayoutArrangement,
): SortableListItem<string> {
  return {
    ...BARE_ROW,
    ...PLAIN_ROW,
    id: entryId,
    label: "Divider",
    icon: null,
    divider: true,
    dimmed: false,
    onRemove: () => {
      writeArrangement(removeRailDivider(arrangement, entryId));
    },
  };
}

/**
 * Usage providers as list rows, in the order given, each with its own logo.
 *
 * One builder for both of the Providers card's lists: the configured ones a
 * drag reorders, and the rest under Show all providers.
 */
export function providerOrderItems(
  providerIds: ReadonlyArray<RateLimitProviderId>,
  arrangement: LayoutArrangement,
  decorate: SortableRowDecorator | null,
): ReadonlyArray<SortableListItem<RateLimitProviderId>> {
  return providerIds.map((providerId) => ({
    ...(decorate === null ? BARE_ROW : decorate(providerId)),
    ...PLAIN_ROW,
    id: providerId,
    label: providerDisplayName(providerId),
    icon: null,
    glyph: <HarnessIcon harnessId={providerIdToGuiHarnessId(providerId)} />,
    dimmed: arrangement.hiddenProviders.includes(providerId),
  }));
}
