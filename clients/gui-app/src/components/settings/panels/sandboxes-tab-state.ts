import { useLayoutEffect } from "react";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import {
  sandboxSettingsRowAnchor,
  selectSandboxesTab,
  useSandboxesPageView,
  type SandboxesTab,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

const SANDBOXES_TABS: readonly SandboxesTab[] = ["list", "setup", "defaults"];

/** The search entry each tab's trigger carries. */
export const SANDBOXES_TAB_GROUPS = {
  list: SANDBOXES.definitions.listTab,
  setup: SANDBOXES.definitions.setupTab,
  defaults: SANDBOXES.definitions.defaultsTab,
} as const;

/** The tab a link into the page lands on; `null` for the page itself. */
function tabForAnchor(anchor: string | null): SandboxesTab | null {
  if (anchor === null) return null;
  if (anchor.startsWith(sandboxSettingsRowAnchor(""))) return "list";
  return (
    SANDBOXES_TABS.find((tab) => SANDBOXES_TAB_GROUPS[tab].anchor === anchor) ??
    null
  );
}

/** The configuration's tab, moved by a link into the page. */
export function useSandboxesTab(configurationKey: string): {
  readonly tab: SandboxesTab;
  readonly selectTab: (value: string) => void;
} {
  const { tab } = useSandboxesPageView(configurationKey);
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  // Before paint, so the tab that holds the target is drawn by the time the
  // reveal looks for it.
  useLayoutEffect(() => {
    if (pendingReveal?.section !== "sandboxes") return;
    const revealTab = tabForAnchor(pendingReveal.anchor);
    if (revealTab !== null) selectSandboxesTab(configurationKey, revealTab);
  }, [pendingReveal, configurationKey]);
  return {
    tab,
    selectTab: (value) => {
      const selected = SANDBOXES_TABS.find((entry) => entry === value);
      if (selected !== undefined)
        selectSandboxesTab(configurationKey, selected);
    },
  };
}
