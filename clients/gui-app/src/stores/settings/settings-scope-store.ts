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
  /** The viewer, environment and section the choice was made in. */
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
  readonly clear: (section: ScopedSettingsSection) => void;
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
    set((state) => ({ entries: { ...state.entries, [section]: entry } })),
  clear: (section) =>
    set((state) => ({ entries: { ...state.entries, [section]: null } })),
  open: (section) =>
    set((state) => ({
      entries: { ...state.entries, [section]: null },
      opens: { ...state.opens, [section]: state.opens[section] + 1 },
    })),
  beginHandoff: () => set({ handoffPending: true }),
  endHandoff: () => set({ handoffPending: false }),
  reset: () =>
    set({ entries: { providers: null, shell: null }, handoffPending: false }),
}));
