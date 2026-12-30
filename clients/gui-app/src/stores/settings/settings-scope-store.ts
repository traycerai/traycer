import { useEffect } from "react";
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

/** The host a Providers or Variables & shells page edits, for one viewer and environment. */
export interface SettingsScopeEntry {
  /** The viewer and environment the choice was made in. */
  readonly key: string;
  readonly hostId: string | null;
  readonly provider: ScopedProviderLocation | null;
}

/**
 * Held outside the page so promoting the Settings modal to a tab keeps the
 * chosen host and provider: the modal's unmount is not a close while a
 * handoff is pending.
 */
interface SettingsScopeState {
  readonly entries: Readonly<
    Record<ScopedSettingsSection, SettingsScopeEntry | null>
  >;
  readonly handoffPending: boolean;
  /**
   * Bumped by each link into a section: the page it reaches starts over on
   * the environment, as a fresh open would, even if it stayed mounted.
   */
  readonly opens: Readonly<Record<ScopedSettingsSection, number>>;
  readonly save: (
    section: ScopedSettingsSection,
    entry: SettingsScopeEntry,
  ) => void;
  readonly clear: () => void;
  readonly open: (section: ScopedSettingsSection) => void;
  readonly beginHandoff: () => void;
  readonly endHandoff: () => void;
  /** A hand-over that never lands: the page it left is gone. */
  readonly reset: () => void;
}

export const useSettingsScopeStore = create<SettingsScopeState>()((set) => ({
  entries: { providers: null, shell: null },
  handoffPending: false,
  opens: { providers: 0, shell: 0 },
  save: (section, entry) =>
    set((state) => {
      const other = section === "providers" ? "shell" : "providers";
      const previous = state.entries[other];
      const companion = {
        key: entry.key,
        hostId: entry.hostId,
        provider: previous?.key === entry.key ? previous.provider : null,
      };
      return {
        entries: { ...state.entries, [section]: entry, [other]: companion },
      };
    }),
  clear: () => set({ entries: { providers: null, shell: null } }),
  open: (section) =>
    set((state) => ({
      entries: { providers: null, shell: null },
      opens: { ...state.opens, [section]: state.opens[section] + 1 },
    })),
  beginHandoff: () => set({ handoffPending: true }),
  endHandoff: () => set({ handoffPending: false }),
  reset: () =>
    set({ entries: { providers: null, shell: null }, handoffPending: false }),
}));

// A change of page (including the phone's section list) keeps the choice.
// A tab being promoted from the modal may overlap the outgoing surface.
let visits = 0;
function startSettingsVisit(): () => void {
  visits++;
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
