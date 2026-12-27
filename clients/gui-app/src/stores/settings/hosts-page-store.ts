import { create } from "zustand";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/** A host's nine tabs, in the order the Hosts page draws them. */
export type HostPageTab =
  | "overview"
  | "running"
  | "updates"
  | "providers"
  | "variables"
  | "ports"
  | "simulators"
  | "data"
  | "diagnostics";

export const HOST_PAGE_TABS: readonly HostPageTab[] = [
  "overview",
  "running",
  "updates",
  "providers",
  "variables",
  "ports",
  "simulators",
  "data",
  "diagnostics",
];

export function isHostPageTab(value: string | null): value is HostPageTab {
  return HOST_PAGE_TABS.some((tab) => tab === value);
}

/** The segments of a host's Providers tab. */
export type HostProviderSegment =
  | "sign-in"
  | "cli"
  | "env"
  | "permissions"
  | "model-providers"
  | "connectors"
  | "plugins"
  | "skills";

/** The way back shown on the Hosts subtitle line, e.g. "← Providers · Codex". */
export interface HostPageReturn {
  readonly section: SettingsSectionId;
  readonly label: string;
}

type FilteredProviderTargets = ReadonlyMap<
  string,
  { readonly providerId: string | null; readonly focusKey: string | null }
>;

export interface HostPageTarget {
  /** Cross-provider links can land on a different override for each host. */
  readonly filteredProviderTargets?: FilteredProviderTargets;
  readonly hostId: string;
  readonly tab: HostPageTab;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  /** The row to bring into view and focus on the host, or null. */
  readonly focusKey: string | null;
  readonly returnTo: HostPageReturn | null;
  /** "Differs on 11 hosts ›" shows only these hosts. A null target filter clears the list filter and turns Differs off. */
  readonly hostFilter: readonly string[] | null;
  /** The narrowed list's heading, e.g. "Codex · CLI path"; read only when `hostFilter` is not null, and null shows "Differs from <Env>". */
  readonly hostFilterLabel: string | null;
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
 *
 * Zustand rather than component state so promoting the Settings modal to a
 * tab (`#6570`) keeps the tab, the Differs filter, the way back and the
 * advance a Save and next started, though the modal's page unmounts.
 */
export interface HostsPageState {
  readonly tab: HostPageTab;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly returnTo: HostPageReturn | null;
  /** The hosts a "Differs on … ›" count named; null when the list is not narrowed to them. */
  readonly hostFilter: readonly string[] | null;
  readonly hostFilterLabel: string | null;
  readonly filteredProviderTargets: FilteredProviderTargets | null;
  /** The list shows only hosts that differ from the environment. */
  readonly differs: boolean;
  /** A host kept in the Differs list after its last difference was undone. */
  readonly stickHostId: string | null;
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
  /**
   * The host the detail pane shows, written when it is chosen and read when
   * a save settles. Nothing draws this; a selector would repaint on the note.
   */
  readonly notedDetailHostId: string | null;
  readonly noteDetailHost: (hostId: string | null) => void;
  readonly openTarget: (target: HostPageTarget) => void;
  readonly selectTab: (tab: HostPageTab) => void;
  readonly selectProvider: (
    providerId: string,
    segment: HostProviderSegment,
  ) => void;
  readonly clearFocusKey: () => void;
  readonly toggleDiffers: () => void;
  readonly clearHostFilter: () => void;
  readonly setStickHostId: (hostId: string | null) => void;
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
  providerId: null,
  segment: null,
  focusKey: null,
  returnTo: null,
  hostFilter: null,
  hostFilterLabel: null,
  filteredProviderTargets: null,
  differs: false,
  stickHostId: null,
  query: "",
  listSegment: "computers",
  suspendedExpanded: false,
  offlineShown: 0,
  localOfflineShown: false,
  mobileDetailOpen: false,
  reveal: null,
  notedDetailHostId: null,
} as const;

const FOLDED = {
  suspended: { suspendedExpanded: false },
  "offline-sandboxes": { offlineShown: 0 },
  "local-offline": { localOfflineShown: false },
} as const satisfies Record<HostsListFold, Partial<HostsPageState>>;

function retireFilteredTargets(state: HostsPageState) {
  return state.filteredProviderTargets === null
    ? {}
    : { filteredProviderTargets: null, providerId: null, focusKey: null };
}

export const useHostsPageStore = create<HostsPageState>((set) => ({
  ...INITIAL_STATE,
  openTarget: (target) =>
    set({
      tab: target.tab,
      providerId: target.providerId,
      segment: target.segment,
      focusKey: target.focusKey,
      returnTo: target.returnTo,
      hostFilter: target.hostFilter,
      filteredProviderTargets:
        target.hostFilter === null
          ? null
          : (target.filteredProviderTargets ?? null),
      hostFilterLabel:
        target.hostFilter === null ? null : target.hostFilterLabel,
      differs: target.hostFilter !== null,
      stickHostId: null,
      query: "",
      mobileDetailOpen: true,
      reveal: { hostId: target.hostId, at: Date.now() },
      notedDetailHostId: target.hostId,
    }),
  noteDetailHost: (notedDetailHostId) =>
    set((state) => {
      if (state.notedDetailHostId === notedDetailHostId) return state;
      if (
        notedDetailHostId === null ||
        state.filteredProviderTargets === null
      ) {
        return { notedDetailHostId };
      }
      const landing = state.hostFilter?.includes(notedDetailHostId)
        ? state.filteredProviderTargets.get(notedDetailHostId)
        : undefined;
      return {
        notedDetailHostId,
        ...(landing ?? retireFilteredTargets(state)),
      };
    }),
  selectTab: (tab) =>
    set((state) => ({ ...retireFilteredTargets(state), tab, focusKey: null })),
  selectProvider: (providerId, segment) =>
    set({ providerId, segment, focusKey: null, filteredProviderTargets: null }),
  clearFocusKey: () => set({ focusKey: null }),
  // Differs pressed while a count narrowed the list widens it to every host
  // that differs, and stays on.
  toggleDiffers: () =>
    set((state) => ({
      differs: !state.differs || state.hostFilter !== null,
      hostFilter: null,
      hostFilterLabel: null,
      ...retireFilteredTargets(state),
      stickHostId: null,
    })),
  clearHostFilter: () =>
    set((state) => ({
      hostFilter: null,
      hostFilterLabel: null,
      ...retireFilteredTargets(state),
      query: "",
    })),
  setStickHostId: (stickHostId) => set({ stickHostId }),
  setQuery: (query) => set({ query }),
  selectListSegment: (listSegment) =>
    set((state) => ({
      listSegment,
      differs: false,
      hostFilter: null,
      hostFilterLabel: null,
      ...retireFilteredTargets(state),
      stickHostId: null,
    })),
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
  clearReturn: () =>
    set((state) => ({ ...retireFilteredTargets(state), returnTo: null })),
  reset: () => set({ ...INITIAL_STATE }),
}));

/** The host the detail pane shows now, including a click that has not painted. */
export function readNotedDetailHostId(): string | null {
  return useHostsPageStore.getState().notedDetailHostId;
}

/** Opens Settings ▸ Hosts (section id "host") on this target. */
export function openHostPage(
  target: HostPageTarget & {
    readonly confirmedPlacement?: {
      readonly configuration: ConfigurationPick;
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
  getSystemTabModalApi()?.openSettings({
    section: "host",
    resetToGeneral: false,
    tab: target.tab,
    draft: null,
    hostId: confirmedPlacement === undefined ? target.hostId : null,
  });
}
