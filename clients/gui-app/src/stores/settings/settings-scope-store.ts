import { useEffect } from "react";
import { useSettingsHostScopeStore } from "./settings-host-scope-store";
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
    set({ location: null, handoffPending: false });
  },
}));

// A change of page (including the phone's section list) keeps the choice.
// A tab being promoted from the modal may overlap the outgoing surface.
let visits = 0;
function startSettingsVisit(): () => void {
  visits++;
  useSettingsScopeStore.getState().endHandoff();
  return () => {
    visits--;
    queueMicrotask(() => {
      const store = useSettingsScopeStore.getState();
      if (visits === 0 && !store.handoffPending) store.reset();
    });
  };
}

export function useSettingsVisit(): void {
  useEffect(startSettingsVisit, []);
}
