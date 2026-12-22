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
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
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
  updates: null,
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
  setTab: HostOverviewSelectTab,
): HostOverviewTabSelection {
  const intent = useSettingsOpenIntent("host");
  const retiredTab = useContext(SettingsRetiredHostTabContext);
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const [appliedIntentId, setAppliedIntentId] = useState<number | null>(null);
  const [appliedRevealAt, setAppliedRevealAt] = useState<number | null>(null);
  const [appliedRetiredTab, setAppliedRetiredTab] =
    useState<HostOverviewTab | null>(null);

  let requested: HostOverviewTab | null = null;
  if (retiredTab !== appliedRetiredTab) {
    setAppliedRetiredTab(retiredTab);
    requested = retiredTab;
  }
  // A tab this page does not have is ignored; the intent is still spent.
  if (intent !== null && intent.id !== appliedIntentId) {
    setAppliedIntentId(intent.id);
    requested = hostOverviewTabForIntent(intent.tab) ?? requested;
  }
  // A page result (`anchor: null`) names no tab and moves nothing.
  if (
    pendingReveal !== null &&
    pendingReveal.section === "host" &&
    pendingReveal.requestedAt !== appliedRevealAt
  ) {
    setAppliedRevealAt(pendingReveal.requestedAt);
    requested = hostOverviewTabForAnchor(pendingReveal.anchor) ?? requested;
  }
  if (requested !== null) setTab(requested);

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
    tab: requested ?? tab,
    selectTab: setTab,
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
  const isMobile = useIsMobileViewport();
  const detailOpen = useHostsPageStore((state) => state.mobileDetailOpen);
  const [pending, setPending] = useState<HostOverviewTab | null>(null);
  const needsDetail = isMobile && !detailOpen;
  if (pending === tab && !needsDetail) setPending(null);

  // A suspended render can choose its body, but only a committed one can
  // change the shared selection or clear a provider's focus key.
  const selection = useSyncHostTabSelection(scope, pending ?? tab, setPending);
  useLayoutEffect(() => {
    if (pending === null) return;
    if (pending !== tab) selectTab(pending);
    if (needsDetail) useHostsPageStore.getState().openMobileDetail();
  }, [pending, tab, selectTab, needsDetail]);
  return { ...selection, selectTab };
}
