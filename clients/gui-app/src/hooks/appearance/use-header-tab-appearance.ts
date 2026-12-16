import { useTaskLabelColors } from "@/hooks/organization/organization-context";
import { useTabsStore } from "@/stores/tabs/store";
import { tabRefKey } from "@/stores/tabs/layout";
import { drawnTabGroup, effectiveTabColors } from "@/stores/tabs/tab-groups";
import { NO_TAB_COLORS, type HeaderTab } from "@/stores/tabs/types";

/**
 * The tab as the strip paints it: what the user marked it with, over what its
 * kind ships.
 *
 * Three tiers, and the order is the whole of it. A group's colour wins,
 * because joining a group is the later and more deliberate choice; then the
 * colours of the task's labels; then the appearance the KIND was built with.
 * That last tier is what the layout editor's own amber tab rides on (L-87) -
 * it is a fact about the tab kind rather than something a user picked, and a
 * hook that overwrote it would leave the kind's field silently dead.
 *
 * The first colour this returns is what an active tab paints in
 * (`header-tab-visual.tsx`): any tab outlines itself in it over the ordinary
 * fill, while the editor's own tab is the WHOLE of that colour, its
 * silhouette filled and its edge left to the ordinary border (L-138, L-163).
 * So the ordering above is load-bearing for the editor and not only for
 * user colours: a tier that displaced the kind's colour would not merely
 * retint this tab, it would replace the signal that says the window is in an
 * editing mode.
 */
export function useHeaderTabAppearance(
  tab: HeaderTab | null,
): HeaderTab | null {
  const groupId = useTabsStore((state) =>
    tab === null
      ? null
      : (state.customizations?.[tabRefKey(tab)]?.groupId ?? null),
  );
  const group = useTabsStore((state) => drawnTabGroup(state.groups, groupId));
  const labelColors = useTaskLabelColors(
    tab?.kind === "epic" ? tab.epicId : null,
  );
  if (tab === null) return null;
  const ownColors =
    labelColors.length > 0
      ? labelColors
      : (tab.appearance?.colors ?? NO_TAB_COLORS);
  return {
    ...tab,
    appearance: { colors: effectiveTabColors(group, ownColors) },
  };
}
