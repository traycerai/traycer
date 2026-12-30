import { useSettingsHostScopeStore } from "./settings-host-scope-store";
import { useSettingsEnvironmentPickStore } from "./settings-environment-pick-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { create } from "zustand";
import type { GuiHarnessId } from "@traycer/protocol/host/index";

interface ProvidersFocusState {
  // The host/provider/profile intent to consume the next time Providers
  // settings mounts. Simple entry points only set `focusHarnessId`; profile
  // entry points also identify the tab host and can request that the selected
  // profile's sign-in flow start immediately.
  readonly focusHarnessId: GuiHarnessId | null;
  /** Sign-in may consume a profile only on the host it belongs to. */
  readonly focusTargetHostId: string | null;
  readonly focusProfileId: string | null;
  readonly startSignIn: boolean;
  setFocusHarnessId: (harnessId: GuiHarnessId) => void;
  // A provider on one host: Providers moves to `hostId` and only that host's
  // rail consumes the harness.
  setHostHarnessFocus: (input: {
    readonly harnessId: GuiHarnessId;
    readonly hostId: string;
  }) => void;
  setProfileFocus: (input: {
    readonly harnessId: GuiHarnessId;
    readonly hostId: string | null;
    readonly profileId: string;
    readonly startSignIn: boolean;
  }) => void;
  clearFocusHarnessId: () => void;
  // Optional tab within that provider to open (e.g. "env", "mcp"). Consumed
  // once alongside `focusHarnessId`; ignored when the target provider does not
  // advertise the tab in `nativeCapabilities.supportedTabs`.
  readonly focusTab: string | null;
  setFocusTab: (tab: string) => void;
  clearFocusTab: () => void;
}

export const useProvidersFocusStore = create<ProvidersFocusState>((set) => ({
  focusHarnessId: null,
  focusTargetHostId: null,
  focusProfileId: null,
  startSignIn: false,
  focusTab: null,
  setFocusHarnessId: (harnessId) => {
    set({
      focusHarnessId: harnessId,
      // No host in particular: "open this provider wherever Settings is
      // pointed", so any rail may consume it.
      focusTargetHostId: null,
      focusProfileId: null,
      startSignIn: false,
    });
  },
  setHostHarnessFocus: ({ harnessId, hostId }) => {
    selectProfileHost(hostId);
    set({
      focusHarnessId: harnessId,
      focusTargetHostId: hostId,
      focusProfileId: null,
      startSignIn: false,
    });
  },
  setProfileFocus: ({ harnessId, hostId, profileId, startSignIn }) => {
    selectProfileHost(hostId);
    set({
      focusHarnessId: harnessId,
      focusTargetHostId: hostId,
      focusProfileId: profileId,
      startSignIn,
    });
  },
  clearFocusHarnessId: () =>
    set({
      focusHarnessId: null,
      focusTargetHostId: null,
      focusProfileId: null,
      startSignIn: false,
    }),
  setFocusTab: (tab) => set({ focusTab: tab }),
  clearFocusTab: () => set({ focusTab: null }),
}));

function selectProfileHost(hostId: string | null): void {
  if (hostId === null || hostId === POOL_HOST_ID) return;
  const scope = useSettingsHostScopeStore.getState();
  const pick = useSettingsEnvironmentPickStore.getState().pick;
  if (
    scope.pendingHostId === null &&
    pick?.kind === "local" &&
    pick.hostId === hostId
  )
    return;
  scope.requestHost(hostId);
}
