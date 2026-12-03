import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  defaultProfileForSignedOutTerminal,
  isProviderAmbientAuthenticated,
} from "@traycer-clients/shared/providers/provider-ambient-auth";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

/**
 * Use the target host's last provider list through refreshes and retry errors.
 * The same cached rows supply the picker and the default account.
 */
export function useSignedOutTerminalDefaultAccount(
  toolbarStore: ComposerToolbarStore,
  active: boolean,
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): boolean {
  const harnessId = useStore(
    toolbarStore,
    (state) => state.selection.harnessId,
  );
  const rememberedProfileId = useComposerHarnessMemoryStore((state) =>
    Object.hasOwn(state.lastExplicitProfileByHarness, harnessId)
      ? (state.lastExplicitProfileByHarness[harnessId] ?? null)
      : state.resolveLastProfile(hostId, harnessId),
  );
  const followsDefault = useStore(
    toolbarStore,
    (state) =>
      state.catalog.defaultsSignedOutAccount === true && !state.accountChosen,
  );
  const providerId = providerCliIdForHarness(harnessId);
  const shouldResolve =
    followsDefault && client !== null && providerId !== null;
  const enabled = active && shouldResolve;
  const { data, status } = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  const provider = data?.providers.find(
    (entry) => entry.providerId === providerId,
  );
  const profileId =
    provider === undefined
      ? null
      : defaultProfileForSignedOutTerminal(provider, rememberedProfileId);
  const hasDefault =
    profileId !== null ||
    (provider !== undefined && isProviderAmbientAuthenticated(provider));

  // Synchronize the imperative Send source before the picker paints.
  useLayoutEffect(() => {
    toolbarStore
      .getState()
      .setDefaultAccount(
        hostId !== null && hasDefault ? { hostId, harnessId, profileId } : null,
      );
  }, [harnessId, hasDefault, hostId, profileId, toolbarStore]);
  return !shouldResolve || data !== undefined || status !== "pending";
}
