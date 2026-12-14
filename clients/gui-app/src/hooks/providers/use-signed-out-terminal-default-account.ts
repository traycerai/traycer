import { useLayoutEffect } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  defaultProfileForSignedOutTerminal,
  isDefinitiveProviderAuthStatus,
  isProviderAmbientAuthenticated,
  usableNamedProfileId,
} from "@traycer-clients/shared/providers/provider-ambient-auth";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import {
  providerCliIdForHarness,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

export const ACCOUNTS_LOADING_HINT = "Loading accounts";

function defaultProfileId(
  provider: ProviderCliState,
  seededProfileId: string | null,
  local: string | null,
  explicit: string | null | undefined,
): string | null {
  // Only a profile click updates the explicit pick. Editing a different
  // chat's permissions can change the local record without choosing a login.
  if (explicit === null && isProviderAmbientAuthenticated(provider))
    return null;
  const picked = usableNamedProfileId(provider, explicit ?? null);
  if (picked !== null) return picked;

  // A pick from another computer may be unavailable here.
  const saved = usableNamedProfileId(provider, seededProfileId);
  const remembered =
    explicit === null ? null : usableNamedProfileId(provider, local);
  return (
    saved ?? remembered ?? defaultProfileForSignedOutTerminal(provider, null)
  );
}

export function useComposerDefaultProfileId(
  hostId: string | null,
  harnessId: GuiHarnessId,
  provider: ProviderCliState | undefined,
  seededProfileId: string | null,
): string | null {
  return useComposerHarnessMemoryStore((state) =>
    provider === undefined
      ? null
      : defaultProfileId(
          provider,
          seededProfileId,
          state.resolveLastProfile(hostId, harnessId),
          state.lastExplicitProfileByHarness[harnessId],
        ),
  );
}

/** The palette must read the model cache of the account a provider switch will use. */
export function useOtherComposerProfiles(
  hostId: string | null,
  current: GuiHarnessId,
  list: ProvidersListResponse | undefined,
  enabled: boolean,
): Partial<Record<GuiHarnessId, string>> | null {
  return useComposerHarnessMemoryStore(
    useShallow((state) => {
      const profiles: Partial<Record<GuiHarnessId, string>> = {};
      if (!enabled) return profiles;
      if (hostId === null || list === undefined) return null;
      for (const provider of list.providers) {
        const harnessId = providerIdToGuiHarnessId(provider.providerId);
        if (
          current === harnessId ||
          providerCliIdForHarness(harnessId) === null
        )
          continue;
        const id = defaultProfileId(
          provider,
          null,
          state.resolveLastProfile(hostId, harnessId),
          state.lastExplicitProfileByHarness[harnessId],
        );
        if (id !== null) profiles[harnessId] = id;
      }
      return profiles;
    }),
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
  const seededProfileId = useStore(toolbarStore, (state) =>
    state.values.selection.harnessId === harnessId
      ? state.values.selection.profileId
      : null,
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
  const { data } = useProvidersListForClient(client, {
    enabled,
    subscribed: enabled,
  });
  const provider = shouldResolve
    ? data?.providers.find((entry) => entry.providerId === providerId)
    : undefined;
  // Removed picks need the existing replacement prompt. A pending probe
  // also gives us no reason to move a named account onto another login.
  const pin =
    seededProfileId !== null && provider !== undefined
      ? resolveProfilePin(
          provider.profiles,
          removedProfilesForProvider(data, providerId),
          seededProfileId,
        )
      : null;
  const holdSeed =
    pin?.kind === "removed" ||
    (pin?.kind === "row" &&
      !isDefinitiveProviderAuthStatus(pin.profile.auth.status));
  const profileId = useComposerDefaultProfileId(
    hostId,
    harnessId,
    provider,
    seededProfileId,
  );
  const hasDefault =
    !holdSeed &&
    (profileId !== null ||
      (provider !== undefined && isProviderAmbientAuthenticated(provider)));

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
