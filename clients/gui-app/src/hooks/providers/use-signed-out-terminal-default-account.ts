import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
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

export const ACCOUNTS_LOADING_HINT = "Loading accounts";

export function useRememberedDefaultProfileId(
  hostId: string | null,
  harnessId: GuiHarnessId,
): string | null {
  return useComposerHarnessMemoryStore((state) =>
    Object.hasOwn(state.lastExplicitProfileByHarness, harnessId)
      ? (state.lastExplicitProfileByHarness[harnessId] ?? null)
      : state.resolveLastProfile(hostId, harnessId),
  );
}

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
  const rememberedProfileId = useRememberedDefaultProfileId(hostId, harnessId);
  const followsDefault = useStore(
    toolbarStore,
    (state) =>
      state.catalog.defaultsSignedOutAccount === true && !state.accountChosen,
  );
  const providerId = providerCliIdForHarness(harnessId);
  const shouldResolve =
    followsDefault && client !== null && providerId !== null;
  const enabled = active && shouldResolve;
  const { data } = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  const provider = shouldResolve
    ? data?.providers.find((entry) => entry.providerId === providerId)
    : undefined;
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
  // The provider query already retries an initial failure. Keep waiting for
  // that first result while the composer still needs an automatic account.
  return !shouldResolve || data !== undefined;
}
