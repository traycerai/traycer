import { create } from "zustand";
import type { z } from "zod";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import { useAccountSettingsSyncStore } from "@/stores/settings/account-settings-sync-store";

/**
 * An agent and model, with how hard and how fast it runs. No sign-in and no
 * permission: those belong to one computer.
 */
export const runPickSchema = chatRunSettingsSchema.pick({
  harnessId: true,
  model: true,
  reasoningEffort: true,
  serviceTier: true,
});
export type RunPick = z.infer<typeof runPickSchema>;

export const LAST_PICK_SETTING = "model.lastPick";

interface AccountLastPickState {
  readonly pick: RunPick | null;
}

/**
 * What the signed-in person last picked in a message box or sent with, on any
 * device: what a new one starts on where nothing nearer is remembered. In
 * memory only; the record of the settings that follow the account keeps it.
 *
 * Not a field of `useComposerRunSettingsStore`: that store is put back to its
 * defaults whenever another window writes its record.
 */
export const useAccountLastPickStore = create<AccountLastPickState>()(() => ({
  pick: null,
}));

clearOnAccountChange(() => {
  useAccountLastPickStore.setState({ pick: null });
});

/**
 * The person chose this agent or model themselves, or sent a message with it.
 * Never for a box that was only filled. Without Traycer cloud in the build
 * nothing could carry it to another device, and nothing is noted.
 */
export function recordAccountLastPick(settings: ChatRunSettings): void {
  if (settings.model.length === 0) return;
  if (readProcessHostRpcTierPlan().pool === null) return;
  const pick: RunPick = {
    harnessId: settings.harnessId,
    model: settings.model,
    reasoningEffort: settings.reasoningEffort,
    serviceTier: settings.serviceTier,
  };
  if (jsonValuesEqual(useAccountLastPickStore.getState().pick, pick)) return;
  useAccountLastPickStore.setState({ pick });
  const { accountId, unsent } = useAccountSettingsSyncStore.getState();
  // Until the record is the person's own, the sync notes it as it starts.
  if (accountId !== useAuthStore.getState().contextMetadata?.userId) return;
  useAccountSettingsSyncStore.setState({
    unsent: { ...unsent, [LAST_PICK_SETTING]: pick },
  });
}
