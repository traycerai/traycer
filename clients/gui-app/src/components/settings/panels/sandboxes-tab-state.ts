import { useLayoutEffect, useRef } from "react";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import {
  sandboxSettingsRowAnchor,
  selectSandboxesTab,
  useSandboxesPageView,
  type SandboxesTab,
} from "@/stores/sandboxes/sandboxes-page-store";
import {
  takeAskedPart,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

const SANDBOXES_TABS: readonly SandboxesTab[] = [
  "list",
  "setup",
  "defaults",
  "network",
];

/** The search entry each tab's trigger carries. */
export const SANDBOXES_TAB_GROUPS = {
  list: SANDBOXES.definitions.listTab,
  setup: SANDBOXES.definitions.setupTab,
  defaults: SANDBOXES.definitions.defaultsTab,
  network: SANDBOXES.definitions.networkTab,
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

/** The configuration's tab, moved by a link into the page or its address. */
export function useSandboxesTab(configurationKey: string): {
  readonly tab: SandboxesTab;
  readonly selectTab: (value: string) => void;
} {
  const { tab } = useSandboxesPageView(configurationKey);
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const applied = useRef<SettingsRevealRequest | null>(null);
  // Before paint, so the tab that holds the target is drawn by the time the
  // reveal looks for it. Once a request: one still waiting for its row must
  // not move the tab of a configuration the person picks meanwhile.
  useLayoutEffect(() => {
    if (pendingReveal?.section !== "sandboxes") return;
    if (applied.current === pendingReveal) return;
    applied.current = pendingReveal;
    const revealTab = tabForAnchor(pendingReveal.anchor);
    if (revealTab !== null) selectSandboxesTab(configurationKey, revealTab);
  }, [pendingReveal, configurationKey]);
  const asked = useSettingsScopeStore(
    (state) =>
      state.asked?.section === "sandboxes" && state.asked.part !== null,
  );
  useLayoutEffect(() => {
    if (asked && takeAskedPart("sandboxes") === "network")
      selectSandboxesTab(configurationKey, "network");
  }, [asked, configurationKey]);
  return {
    tab,
    selectTab: (value) => {
      const selected = SANDBOXES_TABS.find((entry) => entry === value);
      if (selected !== undefined)
        selectSandboxesTab(configurationKey, selected);
    },
  };
}
