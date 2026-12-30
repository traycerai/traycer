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
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  DEFAULT_HOST_OVERVIEW_TAB,
  hostOverviewTabForAnchor,
  hostOverviewTabForIntent,
  type HostOverviewTab,
} from "@/components/settings/panels/host-overview.definitions";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  acknowledgeSettingsOpenIntent,
  useSettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";

/**
 * Carries the Hosts tab a retired section id (`diagnostics`) mapped onto when
 * `SettingsPanelForSection` rendered it directly.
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
  running: null,
  updates: null,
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
  /** A named Updates request could not be placed. Only a row choice can open detail. */
  readonly unplacedUpdate: number | null;
}

function useHostTabIntent(scope: HostScope) {
  const intent = useSettingsOpenIntent("host");
  const pendingHostId = useSettingsHostScopeStore(
    (state) => state.pendingHostId,
  );
  const acts = useSettingsEnvironmentPickStore((state) => state.acts);
  // The scope may still be showing its previous computer when placement fails.
  const namedUpdate = intent?.tab === "updates" && intent.hostId !== null;
  const differentHost =
    intent !== null && intent.hostId !== null && intent.hostId !== scope.hostId;
  const superseded = namedUpdate && intent.act !== acts;
  const held =
    namedUpdate && !superseded && (pendingHostId !== null || differentHost);
  const unplacedUpdate =
    held && pendingHostId === null && !scope.isLoading ? intent.id : null;

  useLayoutEffect(() => {
    if (intent === null || held) return;
    acknowledgeSettingsOpenIntent(intent.id);
  }, [intent, held]);

  // Keep the scope's loading and retry states available while it has no host.
  const scopePending = differentHost && (!held || scope.hostId !== null);
  return {
    intent: held || superseded ? null : intent,
    scopePending,
    unplacedUpdate,
  };
}

function useSyncHostTabSelection(
  scope: HostScope,
  tab: HostOverviewTab,
  setTab: HostOverviewSelectTab,
): HostOverviewTabSelection {
  const { intent, scopePending, unplacedUpdate } = useHostTabIntent(scope);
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

  return {
    tab: requested ?? tab,
    selectTab: setTab,
    scopePending,
    unplacedUpdate,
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
  // change the shared selection.
  const selection = useSyncHostTabSelection(scope, pending ?? tab, setPending);
  useLayoutEffect(() => {
    if (pending === null) return;
    if (pending !== tab) selectTab(pending);
    if (needsDetail) useHostsPageStore.getState().openMobileDetail();
  }, [pending, tab, selectTab, needsDetail]);
  return { ...selection, selectTab };
}
