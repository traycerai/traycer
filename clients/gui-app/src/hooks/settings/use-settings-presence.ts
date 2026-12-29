import { useRouterState } from "@tanstack/react-router";
import { useSettingsHandingOver } from "@/components/settings/panels/permissions/rules-edit-store";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import { useTabsStore } from "@/stores/tabs/store";

/** `behind`: a tab the person opened, with another tab in front of it. */
export type SettingsPresence = "shown" | "behind" | "closed";

/** Whether this window shows Settings, as its modal, its tab or the phone's page. */
export function useSettingsPresence(): SettingsPresence {
  const shown = useRouterState({
    select: ({ location }) =>
      isSettingsPath(location.pathname) ||
      parseSystemTabOverlayView(location.search).settingsOverlay,
  });
  const heldAsTab = useTabsStore(
    (state) => state.systemTabs.settings?.openedAsTab === true,
  );
  const handingOver = useSettingsHandingOver();
  if (shown || handingOver) return "shown";
  return heldAsTab ? "behind" : "closed";
}
