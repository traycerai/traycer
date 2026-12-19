/**
 * Docs: see ../SETTINGS.md (Hosts).
 * Update that file whenever this settings surface changes.
 */
import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  DEFAULT_HOST_OVERVIEW_TAB,
  hostOverviewTabForAnchor,
  hostOverviewTabForIntent,
  type HostOverviewTab,
} from "@/components/settings/panels/host-overview.definitions";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  acknowledgeSettingsOpenIntent,
  settingsOpenIntentHostId,
  useSettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";

/**
 * Carries the Hosts tab a retired section id (`worktrees` or `diagnostics`)
 * mapped onto when `SettingsPanelForSection` rendered it directly.
 */
export const SettingsRetiredHostTabContext =
  createContext<HostOverviewTab | null>(null);

/** Selects one of the host's tabs. */
export type HostOverviewSelectTab = (tab: HostOverviewTab) => void;

/**
 * What each tab's trigger (and its phone Select item) carries after its label,
 * or `null` for nothing.
 */
export type HostOverviewTabBadges = Readonly<
  Record<HostOverviewTab, ReactNode>
>;

export const NO_HOST_OVERVIEW_TAB_BADGES: HostOverviewTabBadges = {
  overview: null,
  providers: null,
  variables: null,
  worktrees: null,
  ports: null,
  simulators: null,
  data: null,
  diagnostics: null,
};

/** The tab bodies, one per tab, rendered by `HostOverviewTabs`. */
export type HostOverviewTabBodies = Readonly<
  Record<HostOverviewTab, ReactNode>
>;

export interface HostOverviewTabSelection {
  readonly tab: HostOverviewTab;
  readonly selectTab: HostOverviewSelectTab;
  /**
   * An open intent names a machine the Settings scope has not moved to yet.
   * The page renders nothing for that one pre-paint pass, so no read starts
   * against the machine it is about to leave.
   */
  readonly scopePending: boolean;
}

function useSyncHostTabSelection(
  scope: HostScope,
  tab: HostOverviewTab,
  selectTab: HostOverviewSelectTab,
): HostOverviewTabSelection {
  const intent = useSettingsOpenIntent("host");
  const retiredTab = useContext(SettingsRetiredHostTabContext);
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const [appliedIntentId, setAppliedIntentId] = useState<number | null>(null);
  const [appliedRevealAt, setAppliedRevealAt] = useState<number | null>(null);
  const [appliedRetiredTab, setAppliedRetiredTab] =
    useState<HostOverviewTab | null>(null);

  let effectiveTab = tab;

  if (retiredTab !== appliedRetiredTab) {
    setAppliedRetiredTab(retiredTab);
    if (retiredTab !== null && effectiveTab !== retiredTab) {
      effectiveTab = retiredTab;
      selectTab(retiredTab);
    }
  }

  // A tab this page does not have is ignored; the intent is still spent.
  if (intent !== null && intent.id !== appliedIntentId) {
    setAppliedIntentId(intent.id);
    const intentTab = hostOverviewTabForIntent(intent.tab);
    if (intentTab !== null && effectiveTab !== intentTab) {
      effectiveTab = intentTab;
      selectTab(intentTab);
    }
  }
  // A page result (`anchor: null`) names no tab and moves nothing.
  if (
    pendingReveal !== null &&
    pendingReveal.section === "host" &&
    pendingReveal.requestedAt !== appliedRevealAt
  ) {
    setAppliedRevealAt(pendingReveal.requestedAt);
    const revealTab = hostOverviewTabForAnchor(pendingReveal.anchor);
    if (revealTab !== null && effectiveTab !== revealTab) {
      effectiveTab = revealTab;
      selectTab(revealTab);
    }
  }
  // The intent's machine becomes the Settings scope before paint, and the
  // intent is spent. LAYOUT, so the page never paints a frame of the previous
  // machine under an intent that named another.
  useLayoutEffect(() => {
    if (intent === null) return;
    carryViewedHostIntoSettingsScope(settingsOpenIntentHostId(intent));
    acknowledgeSettingsOpenIntent(intent.id);
  }, [intent]);

  // Compared with the machine the scope RESOLVES to, not the pin: an intent
  // naming the machine Settings already shows moves nothing, and holding
  // would unmount the page for a frame.
  const scopePending =
    intent !== null && intent.hostId !== null && intent.hostId !== scope.hostId;
  return {
    tab: effectiveTab,
    selectTab,
    scopePending,
  };
}

/**
 * Component-local host tab state for standalone `HostSettingsPanel` mounts.
 */
export function useHostOverviewTabSelection(
  scope: HostScope,
): HostOverviewTabSelection {
  const [tab, setTab] = useState<HostOverviewTab>(DEFAULT_HOST_OVERVIEW_TAB);
  return useSyncHostTabSelection(scope, tab, setTab);
}

/**
 * Zustand-backed host tab state for `HostsPage`, surviving modal→tab promotion
 * (`#6570`) and host switches.
 */
export function useHostsPageTabSelection(
  scope: HostScope,
): HostOverviewTabSelection {
  const tab = useHostsPageStore((state) => state.tab);
  const selectTab = useHostsPageStore((state) => state.selectTab);
  return useSyncHostTabSelection(scope, tab, selectTab);
}
