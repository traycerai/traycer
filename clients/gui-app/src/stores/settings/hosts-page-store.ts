import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  type ScopedProviderLocation,
  type ScopedSettingsSection,
} from "@/stores/settings/settings-scope-store";
import { create } from "zustand";
import type { ResolvedEnvironmentPick } from "@/components/settings/environments/environments-page-model";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
/** The segments on Providers when editing one host. */
export type HostProviderSegment =
  | "sign-in"
  | "cli"
  | "env"
  | "permissions"
  | "model-providers"
  | "connectors"
  | "plugins";

/** The way back shown on the Hosts subtitle line, e.g. "← Sandboxes". */
export interface HostPageReturn {
  readonly section: SettingsSectionId;
  readonly label: string;
}

export interface HostPageTarget {
  readonly hostId: string;
  readonly tab: HostOverviewTab;
  readonly returnTo: HostPageReturn | null;
}

/** The list's two segments when the environment has sandboxes. */
export type HostsListSegment = "computers" | "sandboxes";

/** The list's groups that start folded, each with a way to fold it again. */
export type HostsListFold = "suspended" | "offline-sandboxes" | "local-offline";

/** How many offline sandboxes one "Show 12 more" reveals. */
export const OFFLINE_SANDBOXES_PAGE = 12;

/**
 * What the Hosts page shows beyond the host itself, which the Settings host
 * scope holds (`settings-host-scope-store`).
 */
export interface HostsPageState {
  readonly tab: HostOverviewTab;
  readonly returnTo: HostPageReturn | null;
  readonly ownOnly: boolean;
  readonly query: string;
  readonly listSegment: HostsListSegment;
  readonly suspendedExpanded: boolean;
  /** Offline sandboxes revealed, in pages of {@link OFFLINE_SANDBOXES_PAGE}. */
  readonly offlineShown: number;
  /** Still-local computers that are offline are listed. */
  readonly localOfflineShown: boolean;
  /** On a phone, the host's detail replaces the list. */
  readonly mobileDetailOpen: boolean;
  /** The host the list should bring into view, counted so asking twice scrolls twice. */
  readonly reveal: { readonly hostId: string; readonly at: number } | null;
  readonly openTarget: (target: HostPageTarget) => void;
  readonly selectTab: (tab: HostOverviewTab) => void;
  readonly setOwnOnly: (ownOnly: boolean) => void;
  readonly setQuery: (query: string) => void;
  readonly selectListSegment: (segment: HostsListSegment) => void;
  readonly expandSuspended: () => void;
  readonly showMoreOffline: (atLeast: number) => void;
  readonly showLocalOffline: () => void;
  /** Folds a group back to what it showed at first. */
  readonly foldGroup: (group: HostsListFold) => void;
  readonly openMobileDetail: () => void;
  readonly closeMobileDetail: () => void;
  readonly revealHost: (hostId: string) => void;
  readonly clearReturn: () => void;
  readonly reset: () => void;
}

const INITIAL_STATE = {
  tab: "overview",
  returnTo: null,
  ownOnly: false,
  query: "",
  listSegment: "computers",
  suspendedExpanded: false,
  offlineShown: 0,
  localOfflineShown: false,
  mobileDetailOpen: false,
  reveal: null,
} as const;

const FOLDED = {
  suspended: { suspendedExpanded: false },
  "offline-sandboxes": { offlineShown: 0 },
  "local-offline": { localOfflineShown: false },
} as const satisfies Record<HostsListFold, Partial<HostsPageState>>;

export const useHostsPageStore = create<HostsPageState>((set) => ({
  ...INITIAL_STATE,
  openTarget: (target) =>
    set({
      tab: target.tab,
      returnTo: target.returnTo,
      ownOnly: false,
      query: "",
      mobileDetailOpen: true,
      reveal: { hostId: target.hostId, at: Date.now() },
    }),
  selectTab: (tab) => set({ tab }),
  setOwnOnly: (ownOnly) => set({ ownOnly }),
  setQuery: (query) => set({ query }),
  selectListSegment: (listSegment) => set({ listSegment, ownOnly: false }),
  expandSuspended: () => set({ suspendedExpanded: true }),
  showMoreOffline: (atLeast) =>
    set((state) => ({
      offlineShown: Math.max(
        state.offlineShown + OFFLINE_SANDBOXES_PAGE,
        Math.ceil(atLeast / OFFLINE_SANDBOXES_PAGE) * OFFLINE_SANDBOXES_PAGE,
      ),
    })),
  showLocalOffline: () => set({ localOfflineShown: true }),
  foldGroup: (group) => set(FOLDED[group]),
  openMobileDetail: () => set({ mobileDetailOpen: true }),
  closeMobileDetail: () => set({ mobileDetailOpen: false }),
  revealHost: (hostId) => set({ reveal: { hostId, at: Date.now() } }),
  clearReturn: () => set({ returnTo: null }),
  reset: () => set({ ...INITIAL_STATE }),
}));

export function openHostSettings(input: {
  readonly scopeKey: string;
  readonly hostName: string;
  readonly section: ScopedSettingsSection;
  readonly hostId: string;
  readonly hostField?: ScopedProviderLocation;
}): void {
  const opts = {
    section: input.section,
    hostId: input.hostId,
    placement: { scopeKey: input.scopeKey, hostName: input.hostName },
    provider: input.hostField && {
      harnessId: providerIdToGuiHarnessId(input.hostField.providerId),
      field: input.hostField,
    },
    tab: null,
    draft: null,
    resetToGeneral: false,
  };
  const api = getSystemTabModalApi();
  if (api !== null) {
    api.openSettings(opts);
  } else {
    armSettingsOpenIntent(opts);
    useSettingsSectionStore.getState().setSection(input.section);
  }
}

/** Opens Settings ▸ Hosts (section id "host") on this target. */
export function openHostPage(
  target: HostPageTarget & {
    readonly followInPlace?: boolean;
    readonly confirmedPlacement?: {
      readonly configuration: ResolvedEnvironmentPick;
      readonly hostName: string;
    };
  },
): void {
  const { confirmedPlacement } = target;
  if (confirmedPlacement !== undefined) {
    // A confirmed transfer already placed this computer. A named open would
    // ask again and could restore the cached source while the host restarts.
    useSettingsHostScopeStore
      .getState()
      .selectHost(confirmedPlacement.configuration, {
        hostId: target.hostId,
        name: confirmedPlacement.hostName,
      });
  }
  useHostsPageStore.getState().openTarget(target);
  const api = getSystemTabModalApi();
  if (
    target.followInPlace &&
    !(api?.isSettingsVisible?.() ?? api?.isOverlayActive("settings"))
  )
    return;
  api?.openSettings({
    section: "host",
    resetToGeneral: false,
    tab: target.tab,
    draft: null,
    hostId: confirmedPlacement === undefined ? target.hostId : null,
  });
}
