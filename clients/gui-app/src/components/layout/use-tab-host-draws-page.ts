import { useShallow } from "zustand/react/shallow";
import { useRegionShown } from "@/lib/layout-overrides";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { selectHostActiveSurfaceRefs } from "@/stores/tabs/selectors";
import { tabRefKey } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { useHeaderTabs } from "@/stores/tabs/use-header-tabs";

/**
 * Whether `TopLevelTabHost` draws a page of this window's own: its tabs are
 * known, and in front is Home or a tab that still has its record. An active
 * tab without a record draws nothing there.
 *
 * What a route returns lies over that page and takes its clicks, so a route
 * with only a progress sign to show draws no element while this holds.
 */
export function useTabHostDrawsPage(): boolean {
  const hydrated = useWindowsBridgeHydrated();
  const homeShown = useRegionShown("homeTab");
  const homeInFront = useTabsStore((state) => state.activeItemId === null);
  const activeRefs = useTabsStore(useShallow(selectHostActiveSurfaceRefs));
  const tabs = useHeaderTabs();
  if (!hydrated) return false;
  if (homeInFront) return homeShown;
  const activeKeys = activeRefs.map(tabRefKey);
  return tabs.some((tab) => activeKeys.includes(tabRefKey(tab)));
}
