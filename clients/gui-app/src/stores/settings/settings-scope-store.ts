import { useLayoutEffect, useRef } from "react";
import { useSettingsHostScopeStore } from "./settings-host-scope-store";
import { useSettingsEnvironmentPickStore } from "./settings-environment-pick-store";
import type { CreditsVisit } from "@/hooks/sandboxes/use-payer-credits";
import type { AccountContext } from "@/stores/auth/account-context-store";
import type { CreditsDestination } from "@/stores/tabs/system-overlay-types";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import { create } from "zustand";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { ProviderTabKey } from "@/components/settings/panels/provider-settings-tabs";
import type { HostProviderSegment } from "@/stores/settings/hosts-page-store";

export type ScopedSettingsSection = "providers" | "shell";

export interface ScopedProviderLocation {
  readonly providerId: ProviderId;
  readonly focusKey?: string | null;
  readonly segment: HostProviderSegment | null;
  /** The Environment view's tab; null once a host view chose the segment. */
  readonly environmentTab: ProviderTabKey | null;
}

/** Navigation is independent of the host selection. */
interface SettingsScopeState {
  readonly credits: CreditsDestination | null;
  readonly location: {
    readonly key: string;
    readonly provider: ScopedProviderLocation;
  } | null;
  readonly save: (key: string, provider: ScopedProviderLocation) => void;
  readonly handoffPending: boolean;
  readonly opens: Readonly<Record<ScopedSettingsSection, number>>;
  readonly open: (section: ScopedSettingsSection) => void;
  readonly beginHandoff: () => void;
  readonly endHandoff: () => void;
  /** A hand-over that never lands: the page it left is gone. */
  readonly reset: () => void;
}

export const useSettingsScopeStore = create<SettingsScopeState>()((set) => ({
  credits: null,
  location: null,
  handoffPending: false,
  opens: { providers: 0, shell: 0 },
  save: (key, provider) => set({ location: { key, provider } }),
  open: (section) =>
    set((state) => ({
      location: null,
      opens: { ...state.opens, [section]: state.opens[section] + 1 },
    })),
  beginHandoff: () => set({ handoffPending: true }),
  endHandoff: () => set({ handoffPending: false }),
  reset: () => {
    useSettingsHostScopeStore.getState().editEnvironment();
    set({ credits: null, location: null, handoffPending: false });
  },
}));

/**
 * Counts the person's act of opening Settings ▸ Billing for `payer`. The page
 * moves the Environment pick to that account once it knows its environment.
 */
export function creditsDestination(
  payer: AccountContext,
  visit: CreditsVisit | null,
): CreditsDestination {
  useSettingsHostScopeStore.getState().editEnvironment();
  return {
    payer,
    act: useSettingsEnvironmentPickStore.getState().startFollow(),
    visit,
  };
}

// Signing out removes the shell before its visit hook can observe the change.
clearOnAccountChange(() => useSettingsScopeStore.setState({ credits: null }));

/** Only the window knows when a visit ends. A retained pane can outlive
 * a phone route, and an evicted pane can die before its desktop tab. */
export function useSettingsVisit(
  surface: "modal" | "tab" | "route" | null,
): void {
  const previous = useRef(surface);
  useLayoutEffect(() => {
    const store = useSettingsScopeStore.getState();
    if (surface !== null) store.endHandoff();
    else if (previous.current !== null && !store.handoffPending) store.reset();
    previous.current = surface;
  }, [surface]);
}

export function hostSegmentOfTab(
  tab: ProviderTabKey,
): HostProviderSegment | null {
  switch (tab) {
    case "mcp":
      return "connectors";
    case "plugins":
      return "plugins";
    case "account":
    case "usage":
      return "sign-in";
    case "general":
      return "cli";
    case "env":
      return "env";
    case "permissions":
      return "permissions";
    case "modelProviders":
      return "model-providers";
    default:
      return null;
  }
}
