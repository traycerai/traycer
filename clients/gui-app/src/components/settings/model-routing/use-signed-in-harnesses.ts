import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { railEntryDegraded } from "@/components/home/pickers/harness-rail-providers";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";

/** The providers whose local sign-in is signed out. */
export function ambientSignedOutHarnessIds(
  providers: ReadonlyArray<ProviderCliState>,
): ReadonlySet<GuiHarnessId> {
  return new Set(
    providers.flatMap((provider) =>
      provider.enabled && isProviderAmbientSignedOut(provider)
        ? [providerIdToGuiHarnessId(provider.providerId)]
        : [],
    ),
  );
}

/**
 * The enabled providers on `client`'s computer with at least one account
 * signed in: the local sign-in or any other. Model routing dims every other
 * provider and says it has no account signed in. `null` while the computer
 * has not answered, and with no computer online.
 */
export function useSignedInHarnesses(
  client: HostClient<HostRpcRegistry> | null,
): ReadonlySet<GuiHarnessId> | null {
  const activity = { enabled: client !== null, subscribed: client !== null };
  const harnesses = useGuiHarnessesQueryForClient(client, activity).data;
  const providers = useProvidersListForClient(client, activity).data;
  return useMemo(() => {
    if (client === null || harnesses === undefined || providers === undefined)
      return null;
    const ambientSignedOut = ambientSignedOutHarnessIds(providers.providers);
    return new Set(
      harnesses.harnesses.flatMap((harness) => {
        const profiles =
          providers.providers.find(
            (provider) =>
              providerIdToGuiHarnessId(provider.providerId) === harness.id,
          )?.profiles ?? [];
        return harness.enabled &&
          !railEntryDegraded(harness, ambientSignedOut, profiles)
          ? [harness.id]
          : [];
      }),
    );
  }, [client, harnesses, providers]);
}

const NONE_TURNED_OFF: ReadonlySet<GuiHarnessId> = new Set();

/** The providers turned off on `client`'s computer; none until it answers. */
export function useTurnedOffHarnesses(
  client: HostClient<HostRpcRegistry> | null,
): ReadonlySet<GuiHarnessId> {
  const providers = useProvidersListForClient(client, {
    enabled: client !== null,
    subscribed: client !== null,
  }).data;
  return useMemo(() => {
    if (client === null || providers === undefined) return NONE_TURNED_OFF;
    return new Set(
      providers.providers.flatMap((provider) =>
        provider.enabled ? [] : [providerIdToGuiHarnessId(provider.providerId)],
      ),
    );
  }, [client, providers]);
}
