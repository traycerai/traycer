import type { RefetchOptions } from "@tanstack/react-query";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  isProfileEnabled,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useRef, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { negotiatedVersionMeetsRequirement } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  providersListV1023,
  providersListV1024,
} from "@traycer/protocol/host/registry";
import {
  removedProfilesForProvider,
  resolvedProfileRow,
} from "@/components/providers/provider-profile-model";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  useDeferredDefaultProfileId,
  type DeferredDefaultProfileInput,
  type DeferredDefaultProfileResult,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";

const ONLY_PROVIDER_REQUIREMENT = {
  method: providersListV1023.method,
  version: providersListV1023.schemaVersion,
};

const WAITING_PROFILE_REQUIREMENT = {
  method: providersListV1024.method,
  version: providersListV1024.schemaVersion,
};

interface FirstMessageAccountInput extends DeferredDefaultProfileInput {
  readonly client: HostClient<HostRpcRegistry> | null;
}

// Once the catalog answers, only a named account still waiting for its
// folder or first sign-in check needs the filtered poll.
// A different pick stays with the catalog.
function arrivingProfileId(
  input: FirstMessageAccountInput,
  target: string | null,
  explicit: string | null | undefined,
): string | null {
  const { providers, profileId } = input;
  if (!profileId || (explicit !== undefined && explicit !== profileId))
    return null;
  const row = providers?.providers.find((entry) => entry.providerId === target);
  if (!row?.enabled) return null;
  const selected = resolvedProfileRow(
    row.profiles,
    removedProfilesForProvider(providers, target),
    profileId,
  );
  return selected?.kind === "managed" &&
    isProfileEnabled(selected) &&
    (selected.presence?.kind === "no-home" ||
      (selected.presence?.kind === "admitted" &&
        row.authPending &&
        selected.auth.status === "unknown"))
    ? selected.profileId
    : null;
}

function confirmsArrival(
  profile: ProviderProfile | null,
  arriving: string | null,
): boolean {
  return (
    profile?.kind === "managed" &&
    profile.profileId === arriving &&
    isProfileEnabled(profile) &&
    profile.auth.status === "authenticated" &&
    (profile.presence === undefined || profile.presence.kind === "admitted")
  );
}

function useFirstMessageScope(input: FirstMessageAccountInput) {
  const { client, hostId, requestId, harnessId, providers } = input;
  const version = useHostMethodSchemaVersion(hostId, "providers.list");
  const explicit = useComposerHarnessMemoryStore(
    (state) => state.lastExplicitProfileByHarness[harnessId],
  );
  const target = providerCliIdForHarness(harnessId);
  const arriving = arrivingProfileId(input, target, explicit);
  const onlyProvider =
    client !== null &&
    requestId !== null &&
    input.accountFollowsDefault &&
    (providers === undefined || arriving !== null) &&
    negotiatedVersionMeetsRequirement(
      version ?? undefined,
      ONLY_PROVIDER_REQUIREMENT,
    )
      ? target
      : null;
  const waitingProfileId =
    onlyProvider !== null &&
    input.profileId !== null &&
    input.profileId.length > 0 &&
    negotiatedVersionMeetsRequirement(
      version ?? undefined,
      WAITING_PROFILE_REQUIREMENT,
    )
      ? input.profileId
      : null;
  return { onlyProvider, waitingProfileId, arriving };
}

function useScopedProvider(input: FirstMessageAccountInput, expired: boolean) {
  const { client, requestId } = input;
  const { onlyProvider, waitingProfileId, arriving } =
    useFirstMessageScope(input);
  const hintedRequest = useRef<string | null>(null);
  const scoped = useHostQuery<HostRpcRegistry, "providers.list">({
    client: onlyProvider === null ? null : client,
    method: "providers.list",
    params:
      onlyProvider === null ? { native: null } : { native: null, onlyProvider },
    cacheKeyIdentity: [
      "first-message",
      onlyProvider === null ? null : requestId,
    ],
    // The hint only changes install priority. Keep it out of the cache key
    // and off subsequent polls for the same first message.
    buildRequest: (params) => {
      if (waitingProfileId === null || hintedRequest.current === requestId)
        return params;
      hintedRequest.current = requestId;
      return { ...params, waitingProfileId };
    },
    requiredHostMethodVersion: () =>
      waitingProfileId === null
        ? ONLY_PROVIDER_REQUIREMENT
        : WAITING_PROFILE_REQUIREMENT,
    options: {
      enabled: onlyProvider !== null && !expired,
      subscribed: onlyProvider !== null,
      gcTime: 0,
      // The caller's wait poll also covers account folders still arriving.
      poll: false,
    },
  });
  // A missing row in a partial answer says nothing about the carried account.
  // Keep the last answer visible to the disabled-login guard even after
  // the timer has stopped this query from refetching.
  const provider =
    scoped.isEnabled || (expired && onlyProvider !== null)
      ? scoped.data?.providers.find((row) => row.providerId === onlyProvider)
      : undefined;
  if (input.providers !== undefined && provider !== undefined) {
    // A filtered answer can settle this one login only. Keep the full
    // answer on ties, alias changes, removals and incomplete probes.
    const ready = resolvedProfileRow(
      provider.profiles,
      removedProfilesForProvider(scoped.data, provider.providerId),
      input.profileId,
    );
    if (
      scoped.dataUpdatedAt <= input.providerUpdatedAt ||
      !provider.enabled ||
      !confirmsArrival(ready, arriving)
    )
      return { provider: undefined, scoped };
  }
  return { provider, scoped };
}

/**
 * Ask alongside the catalog at handoff. Only the account decision can use
 * this answer. The caller still decides when launch is ready to start the
 * message's wait, using the full list and the catalog as before.
 */
export function useFirstMessageDefaultProfileId(
  input: FirstMessageAccountInput,
): DeferredDefaultProfileResult & {
  readonly refetchScopedProvider:
    | ((options: RefetchOptions) => Promise<unknown>)
    | null;
} {
  // A failed handoff can stay mounted after the account deadline. Stop
  // refetching on provider invalidations once this message has timed out.
  const expiration = useState<string | null>(null);
  const { provider, scoped } = useScopedProvider(
    input,
    input.requestId !== null && input.requestId === expiration[0],
  );
  const account = useDeferredDefaultProfileId(
    {
      ...input,
      providers: provider === undefined ? input.providers : scoped.data,
      providerUpdatedAt:
        provider === undefined ? input.providerUpdatedAt : scoped.dataUpdatedAt,
    },
    expiration,
  );
  // The composer's eligibility gate observes the full list. Until it arrives,
  // a scoped answer must not release a disabled login, even after the timeout.
  const disabled =
    input.active &&
    provider !== undefined &&
    resolvedProfileRow(
      provider.profiles,
      removedProfilesForProvider(scoped.data, provider.providerId),
      account.profileId,
    )?.enabled === false;
  const waiting = account.waiting || disabled;
  return {
    profileId: account.profileId,
    waiting,
    refetchScopedProvider: waiting && scoped.isEnabled ? scoped.refetch : null,
  };
}
