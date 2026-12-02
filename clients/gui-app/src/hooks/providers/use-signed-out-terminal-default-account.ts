import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  defaultProfileForSignedOutTerminal,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@traycer-clients/shared/providers/provider-ambient-auth";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

/**
 * The list decides only while current: last fetch succeeded, not stale, nothing
 * fetching. TanStack keeps old data through a failed fetch, which may no longer fit the host.
 */
export function useSignedOutTerminalDefaultAccount(
  toolbarStore: ComposerToolbarStore,
  active: boolean,
  client: HostClient<HostRpcRegistry> | null,
): boolean {
  const harnessId = useStore(
    toolbarStore,
    (state) => state.values.selection.harnessId,
  );
  const hostId = useStore(toolbarStore, (state) => state.catalog.hostId);
  const lastNamedProfileId = useComposerHarnessMemoryStore(
    (state) => state.lastExplicitProfileByHarness[harnessId] ?? null,
  );
  const targetProfileId = useComposerHarnessMemoryStore((state) =>
    state.resolveLastProfile(hostId, harnessId),
  );
  const accountChosen = useStore(toolbarStore, (state) => state.accountChosen);
  const enabled = active && !accountChosen && client !== null;
  const providersQuery = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  const current =
    enabled &&
    providersQuery.status === "success" &&
    !providersQuery.isStale &&
    providersQuery.fetchStatus === "idle";
  const providerId = providerCliIdForHarness(harnessId);
  const provider =
    current && providerId !== null
      ? providersQuery.data.providers.find(
          (entry) => entry.providerId === providerId,
        )
      : undefined;
  const profileId =
    provider === undefined
      ? null
      : defaultProfileForSignedOutTerminal(provider, [
          lastNamedProfileId,
          targetProfileId,
        ]);
  // A layout effect, like the seed's: a Send right after the list lands must
  // read the account the chip shows.
  useLayoutEffect(() => {
    toolbarStore
      .getState()
      .setDefaultAccount(profileId === null ? null : { harnessId, profileId });
  }, [harnessId, profileId, toolbarStore]);
  return (
    provider !== undefined &&
    (isProviderAmbientSignedOut(provider) ||
      isProviderAmbientAuthenticated(provider))
  );
}
