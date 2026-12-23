import { useId, type ReactNode } from "react";
import {
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  CustomizeLayoutDropdownMenuItem,
  CustomizeLayoutMenuItem,
} from "@/components/layout-editor/customize-layout-menu-item";
import { explainedMenuItemProps } from "@/components/layout-editor/explained-menu-item";
import { ExplainedMenuItemLabel } from "@/components/layout-editor/explained-menu-item-label";
import {
  getLeftPanelDefinition,
  isLeftPanelVisible,
  LEFT_PANEL_DEFINITIONS,
  type LeftPanelAvailabilityContext,
} from "@/components/epic-canvas/sidebar/left-panel-registry";
import {
  setRailVisibilityOverride,
  setSidebarSide,
  unstackRailMember,
  useLayoutRail,
} from "@/lib/layout/rail-view";
import {
  leftPanelIdForRailRegion,
  railPanelLockReason,
  railRegionForLeftPanelId,
  railPanelShownByValue,
  railStackOf,
  type RailEntry,
} from "@/lib/layout/rail";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import type { RailRegionId } from "@/lib/layout/region-id";
import { type RailPanelId } from "@/lib/left-panel-ids";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";
import { useArrangementValue } from "@/lib/layout-overrides";

/**
 * Rail context menu: every panel we have, in the rail's order, each with a
 * checkmark for whether it is in the rail right now. Unchecking hides a panel; checking one reveals it -
 * including the presence-gated `pull-requests` / `comments`, where an explicit
 * check keeps the icon there even before the thing that would reveal it exists.
 *
 * A choice is stored only when it disagrees with what the layout says without
 * it: the applied preset's value, which is the panel's own rule wherever the
 * preset leaves it on `auto`. So checking an already-auto-visible panel leaves
 * it following that rule rather than pinning today's answer forever, and
 * checking a panel the preset ships hidden (File Tree) stores the choice.
 *
 * The last SHOWN panel cannot be unchecked: the sidebar body always renders
 * some panel, so an empty rail would leave the two disagreeing with no icon to
 * click back. "Shown" is the saved value, the same input the layout form
 * reads (`railPanelLockReason`, T3), so the two never allow different things.
 *
 * It lives in a module of its own because BOTH rails draw it (L-144): the real
 * sidebar, and the sample workspace's rail, which is the one the user
 * right-clicks while customizing (L-87). Every item here writes the layout
 * store through `rail-view.ts`, which records the write as a GESTURE exactly
 * as a quick verb does - so inside a session a hide made here is an Undo step
 * and a "Discard changes" takes it back (L-18, L-150(1)), and at rest the
 * recording is a pass-through. What the sample has none of is the app
 * behaviour BESIDE the menu (switching the active panel), and that was never
 * in here.
 */
export function RailContextMenuContent(props: {
  readonly context: LeftPanelAvailabilityContext;
  /** The panel the pointer was over, or `null` for empty rail space. */
  readonly contextPanelId: RailPanelId | null;
}): ReactNode {
  return <RailMenuContent {...props} dropdown={false} />;
}

export function RailDropdownMenuContent(props: {
  readonly context: LeftPanelAvailabilityContext;
}): ReactNode {
  return <RailMenuContent {...props} contextPanelId={null} dropdown />;
}

function RailMenuContent(props: {
  readonly context: LeftPanelAvailabilityContext;
  readonly contextPanelId: RailPanelId | null;
  readonly dropdown: boolean;
}): ReactNode {
  const { context, contextPanelId } = props;
  const Content = props.dropdown ? DropdownMenuContent : ContextMenuContent;
  const Item = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  const CheckboxItem = props.dropdown
    ? DropdownMenuCheckboxItem
    : ContextMenuCheckboxItem;
  const Separator = props.dropdown
    ? DropdownMenuSeparator
    : ContextMenuSeparator;
  const CustomizeItem = props.dropdown
    ? CustomizeLayoutDropdownMenuItem
    : CustomizeLayoutMenuItem;
  const sidebarSide = useArrangementValue("sidebarSide");
  const rail = useLayoutRail();
  const snapshot = useLayoutSnapshot();
  const values = effectiveLayoutValues(snapshot.basePreset, snapshot.overrides);
  const presetValues = effectiveLayoutValues(snapshot.basePreset, {});
  const reasonIdBase = useId();
  const entries = railOrdered(LEFT_PANEL_DEFINITIONS, rail).map(
    (definition) => {
      const visible = isLeftPanelVisible(definition, context);
      const autoVisible = definition.isAutoVisible(context);
      const presetShown =
        presetValues[railRegionForLeftPanelId(definition.id)].shown;
      const unchosenVisible =
        presetShown === "auto" ? autoVisible : presetShown === "shown";
      // The last one standing stays put; see the note above. Asked of the
      // SAVED values, exactly as the layout form asks it (T3), not of what this
      // task happens to draw: the layout must hold in a task with no pull
      // requests or comments, so an `auto` panel never counts as the one left.
      const lockReason = railPanelLockReason(
        railRegionForLeftPanelId(definition.id),
        (regionId) => railPanelShownByValue(values, regionId),
      );
      const locked = lockReason !== null;
      return {
        definition,
        visible,
        unchosenVisible,
        locked,
        lockReason,
        // The forced-on hint is a fact about a live item; a locked one says
        // why it is off instead, as its description.
        hint:
          !locked && visible && !autoVisible ? definition.forcedOnHint : null,
        reasonId: `${reasonIdBase}-${definition.id}`,
      };
    },
  );
  const pointedEntry =
    entries.find((entry) => entry.definition.id === contextPanelId) ?? null;
  const pointedStack =
    pointedEntry === null
      ? null
      : railStackOf(rail, railRegionForLeftPanelId(pointedEntry.definition.id));

  return (
    <Content className="min-w-56" data-testid="epic-rail-context-menu">
      {pointedEntry !== null &&
      (!pointedEntry.locked || pointedStack !== null) ? (
        <>
          {/* A locked panel (Bots, the last one shown) offers no Hide. */}
          {pointedEntry.locked ? null : (
            <Item
              onSelect={() =>
                setRailVisibilityOverride(pointedEntry.definition.id, false)
              }
              data-testid="epic-rail-hide-pointed-panel"
            >
              {`Hide ${pointedEntry.definition.title}`}
            </Item>
          )}
          {/* Each member out of its stack (L-181), since the stack's one
              icon stands for all of them; out of a pair, the pair dissolves. */}
          {(pointedStack?.members ?? []).map((member) => {
            const panelId = leftPanelIdForRailRegion(member);
            const title = getLeftPanelDefinition(panelId).title;
            return (
              <Item
                key={member}
                onSelect={() => unstackRailMember(panelId)}
                data-testid={`epic-rail-unstack-${panelId}`}
              >
                {`Unstack ${title}`}
              </Item>
            );
          })}
          <Separator />
        </>
      ) : null}
      {entries.map((entry) => (
        <CheckboxItem
          key={entry.definition.id}
          checked={entry.visible}
          // Locked: neither Hidden nor back to Auto, since either would leave
          // no panel shown (T3). Off but focusable, so its reason is heard.
          {...explainedMenuItemProps({
            off: entry.locked,
            reasonId: entry.reasonId,
            onSelect: () => {
              const next = !entry.visible;
              setRailVisibilityOverride(
                entry.definition.id,
                next === entry.unchosenVisible ? null : next,
              );
            },
          })}
          data-testid={`epic-rail-toggle-${entry.definition.id}`}
        >
          <entry.definition.icon
            className="text-muted-foreground"
            aria-hidden
          />
          <ExplainedMenuItemLabel
            label={entry.definition.title}
            reason={entry.lockReason}
            reasonId={entry.reasonId}
          />
          {entry.hint === null ? null : (
            <span className="ml-auto pl-4 text-ui-xs text-muted-foreground">
              {entry.hint}
            </span>
          )}
        </CheckboxItem>
      ))}
      <Separator />
      {/* The sidebar's own side, beside its visibility verbs. Writes
          through the same recordGesture-wrapped path as every item above it,
          so a move made while customizing is an Undo step. */}
      <Item
        onSelect={() =>
          setSidebarSide(sidebarSide === "left" ? "right" : "left")
        }
        data-testid="epic-rail-move-sidebar"
      >
        {sidebarSide === "left"
          ? "Move task panel to right"
          : "Move task panel to left"}
      </Item>
      <Separator />
      {/* The way in (L-19), on the panel the pointer was over so the editor
          opens on that region's own section. This menu already carries its
          own placement verbs - the hide item and checkbox list for show/hide,
          and the item above for the sidebar's side (which supersedes
          L-19 / L-72 for this surface) - so there is nothing left for a quick
          verb to add. */}
      <CustomizeItem
        target={
          pointedEntry === null
            ? null
            : railRegionForLeftPanelId(pointedEntry.definition.id)
        }
      />
    </Content>
  );
}

/**
 * The panels in the order the rail draws them, so the list reads as the row
 * beside it; a panel the rail does not name keeps its registry place after
 * the rest.
 */
function railOrdered<T extends { readonly id: RailPanelId }>(
  definitions: ReadonlyArray<T>,
  rail: ReadonlyArray<RailEntry>,
): ReadonlyArray<T> {
  const position = new Map<RailRegionId, number>();
  for (const entry of rail) {
    if (entry.kind === "panel" && !position.has(entry.id)) {
      position.set(entry.id, position.size);
    }
  }
  const ranked = definitions.map((definition, registryIndex) => ({
    definition,
    rank:
      position.get(railRegionForLeftPanelId(definition.id)) ??
      position.size + registryIndex,
  }));
  return ranked
    .sort((left, right) => left.rank - right.rank)
    .map((entry) => entry.definition);
}
