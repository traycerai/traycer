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

/** What an address opened Settings ▸ Connectors on. */
export interface ConnectorsDestination {
  /** The person's act of opening it. Any later one drops what is left of it. */
  readonly act: number;
  /** The account the page picks, or `null` to stay on the one picked. */
  readonly account: {
    readonly payer: AccountContext;
    readonly act: number;
  } | null;
  /** The service whose row the page goes to, until it has gone there. */
  readonly catalogueId: string | null;
}

/** Navigation is independent of the host selection. */
interface SettingsScopeState {
  readonly credits: CreditsDestination | null;
  readonly connectors: ConnectorsDestination | null;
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
  connectors: null,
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
    set({
      credits: null,
      connectors: null,
      location: null,
      handoffPending: false,
    });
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
  return { payer, act: startPageFollow(), visit };
}

/** Counts the person's act of opening Settings ▸ Connectors by an address. */
export function connectorsDestination(
  payer: AccountContext | null,
  catalogueId: string | null,
): ConnectorsDestination {
  const act = startPageFollow();
  return { act, account: payer === null ? null : { payer, act }, catalogueId };
}

/**
 * A step through the history leaves the page an account was asked for, also for
 * an entry of the same page. A page on its way to the modal is not left.
 */
export function retireAskedAccount(): void {
  const { credits, connectors, handoffPending } =
    useSettingsScopeStore.getState();
  if (handoffPending || (credits === null && connectors === null)) return;
  useSettingsScopeStore.setState({ credits: null, connectors: null });
}

/** The service whose row the open page was asked for. Answers it once. */
export function takeAskedConnector(): string | null {
  const { connectors } = useSettingsScopeStore.getState();
  if (connectors === null || connectors.catalogueId === null) return null;
  useSettingsScopeStore.setState({
    connectors: { ...connectors, catalogueId: null },
  });
  return connectors.act === useSettingsEnvironmentPickStore.getState().acts
    ? connectors.catalogueId
    : null;
}

function startPageFollow(): number {
  useSettingsHostScopeStore.getState().editEnvironment();
  return useSettingsEnvironmentPickStore.getState().startFollow();
}

// Signing out removes the shell before its visit hook can observe the change.
clearOnAccountChange(() =>
  useSettingsScopeStore.setState({ credits: null, connectors: null }),
);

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
