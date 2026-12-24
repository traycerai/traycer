import { useState } from "react";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { sandboxSettingsRowAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

const SANDBOXES_TABS = ["list", "setup", "defaults"] as const;

type SandboxesTab = (typeof SANDBOXES_TABS)[number];

/** The search entry each tab's trigger carries. */
export const SANDBOXES_TAB_GROUPS = {
  list: SANDBOXES.definitions.listTab,
  setup: SANDBOXES.definitions.setupTab,
  defaults: SANDBOXES.definitions.defaultsTab,
} as const;

/** Opens the Setup tab, which holds what the retired Machine setup page did. */
export function revealSandboxesSetup(): void {
  useSettingsSearchStore
    .getState()
    .requestReveal("sandboxes", SANDBOXES_TAB_GROUPS.setup.anchor);
}

/** The tab a link into the page lands on; `null` for the page itself. */
function tabForAnchor(anchor: string | null): SandboxesTab | null {
  if (anchor === null) return null;
  if (anchor.startsWith(sandboxSettingsRowAnchor(""))) return "list";
  return (
    SANDBOXES_TABS.find((tab) => SANDBOXES_TAB_GROUPS[tab].anchor === anchor) ??
    null
  );
}

/** The page's tab, moved by a link into the page. */
export function useSandboxesTab(): {
  readonly tab: SandboxesTab;
  readonly selectTab: (value: string) => void;
} {
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const [tab, setTab] = useState<SandboxesTab>("list");
  const [appliedReveal, setAppliedReveal] =
    useState<SettingsRevealRequest | null>(null);
  // Applied once per request during render, so the tab that holds the target
  // is drawn before the reveal looks for it.
  if (
    pendingReveal !== null &&
    pendingReveal.section === "sandboxes" &&
    pendingReveal !== appliedReveal
  ) {
    setAppliedReveal(pendingReveal);
    const revealTab = tabForAnchor(pendingReveal.anchor);
    if (revealTab !== null) setTab(revealTab);
  }
  return {
    tab,
    selectTab: (value) => {
      const selected = SANDBOXES_TABS.find((entry) => entry === value);
      if (selected !== undefined) setTab(selected);
    },
  };
}
