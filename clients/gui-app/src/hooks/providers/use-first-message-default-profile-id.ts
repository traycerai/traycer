import {
  markAccountDecision,
  watchAccountQuery,
} from "@/lib/sandboxes/account-delivery-timing";
import { accountArrival } from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  useQueryClient,
  type QueryCache,
  type RefetchOptions,
} from "@tanstack/react-query";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  isProfileEnabled,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useLayoutEffect, useRef, useState } from "react";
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
  accountEvidence,
  newerCatalogReportsLocalSignOut,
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

export interface PendingOpeningScope {
  readonly environmentId: string;
  readonly identity: string;
  readonly current: () => boolean;
}

interface FirstMessageAccountInput extends DeferredDefaultProfileInput {
  /** Only a held sandbox chat can repeat its priority hint. */
  readonly pendingSandbox?: {
    readonly fullEntryHash: string;
    readonly fullActive?: boolean;
    readonly opening: PendingOpeningScope | null;
    readonly hintBuilt: (attempt: 1 | 2) => void;
  };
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

/** A priority retry needs the exact listed account, never an alias or just a pending auth probe. */
function stillNeedsFolder(
  list: FirstMessageAccountInput["providers"],
  providerId: string | null,
  id: string,
  environment: string,
): boolean {
  if (list?.profileRecordsEnvironmentId !== environment) return false;
  const provider = list.providers.find((row) => row.providerId === providerId);
  if (!provider?.enabled) return false;
  const profile = resolvedProfileRow(
    provider.profiles,
    removedProfilesForProvider(list, providerId),
    id,
  );
  return (
    profile?.kind === "managed" &&
    profile.profileId === id &&
    profile.environmentProfileId === id &&
    isProfileEnabled(profile) &&
    profile.presence?.kind === "no-home" &&
    profile.auth.status === "unknown"
  );
}

// A cache success can trigger another read before React commits the answer.
// Compare both the value (including same-ms changes) and its ordering stamp.
function stillCurrent(
  cache: QueryCache,
  hash: string,
  data: FirstMessageAccountInput["providers"],
  updatedAt: number,
): boolean {
  const state = cache.get(hash)?.state;
  return state?.dataUpdatedAt === updatedAt && state.data === data;
}

function useScopedRead(input: FirstMessageAccountInput, expired: boolean) {
  const { client, requestId } = input;
  const { onlyProvider, waitingProfileId, arriving } =
    useFirstMessageScope(input);
  const opening = input.pendingSandbox?.opening;
  const episode = opening?.identity;
  const hint = useRef<{
    episode: string | undefined;
    requestId: string;
    client: FirstMessageAccountInput["client"];
    hostId: string | null;
    provider: string;
    profile: string;
    environment: string | undefined;
    repeated: boolean;
  } | null>(null);
  const cache = useQueryClient().getQueryCache();
  const mayRepeat = useRef<() => boolean>(() => false);
  const environment = input.providers?.profileRecordsEnvironmentId;
  const notify = input.pendingSandbox?.hintBuilt;
  const scoped = useHostQuery<HostRpcRegistry, "providers.list">({
    client: onlyProvider === null ? null : client,
    method: "providers.list",
    params:
      onlyProvider === null
        ? { native: null }
        : {
            native: null,
            onlyProvider,
            ...(opening && { expectedEnvironmentId: opening.environmentId }),
          },
    ...(opening && { dispatchIsCurrent: opening.current }),
    cacheKeyIdentity: [
      "first-message",
      onlyProvider === null ? null : requestId,
      ...(opening ? [opening.identity, input.profileId] : []),
    ],
    // A concurrent registry write can invalidate the first hint. Reuse one
    // later read, keeping the priority field out of the query key.
    buildRequest: (params) => {
      if (
        waitingProfileId === null ||
        requestId === null ||
        onlyProvider === null ||
        expired
      )
        return params;
      const first = hint.current;
      if (first?.requestId === requestId && first.episode === episode) {
        if (
          !notify ||
          first.repeated ||
          !mayRepeat.current() ||
          first.client !== client ||
          first.hostId !== input.hostId ||
          first.provider !== onlyProvider ||
          first.profile !== waitingProfileId
        )
          return params;
        first.repeated = true;
        notify(2);
      } else {
        hint.current = {
          episode,
          requestId,
          client,
          hostId: input.hostId,
          provider: onlyProvider,
          profile: waitingProfileId,
          environment,
          repeated: false,
        };
        notify?.(1);
      }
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
  const scopedEnvironment = scoped.data?.profileRecordsEnvironmentId;
  // Use the last committed answers even when an invalidation dispatches the read.
  useLayoutEffect(() => {
    // A hint can precede the first list. Pin the first observed environment.
    const first = hint.current;
    if (first?.requestId === requestId && first.environment === undefined)
      first.environment = environment ?? scopedEnvironment;
    const sandbox = input.pendingSandbox;
    mayRepeat.current = () => false;
    if (
      !sandbox ||
      !input.active ||
      expired ||
      waitingProfileId === null ||
      arriving !== waitingProfileId ||
      environment === undefined ||
      first?.environment !== environment ||
      !stillNeedsFolder(
        input.providers,
        onlyProvider,
        waitingProfileId,
        environment,
      )
    )
      return;
    // Ties still favor the full list for selection. A priority hint needs
    // agreement from any equally recent scoped answer as well.
    const { data, dataUpdatedAt, entryHash } = scoped;
    if (
      dataUpdatedAt >= input.providerUpdatedAt &&
      !stillNeedsFolder(data, onlyProvider, waitingProfileId, environment)
    )
      return;
    mayRepeat.current = () =>
      stillCurrent(
        cache,
        sandbox.fullEntryHash,
        input.providers,
        input.providerUpdatedAt,
      ) && stillCurrent(cache, entryHash, data, dataUpdatedAt);
  });
  return { scoped, onlyProvider, arriving, opening, scopedEnvironment };
}

function useScopedProvider(input: FirstMessageAccountInput, expired: boolean) {
  const { scoped, onlyProvider, arriving, opening, scopedEnvironment } =
    useScopedRead(input, expired);
  const scopeEnabled = onlyProvider !== null;
  // A missing row in a partial answer says nothing about the carried account.
  // Keep the last answer visible to the disabled-login guard even after
  // the timer has stopped this query from refetching.
  const provider =
    scoped.isEnabled || (expired && onlyProvider !== null)
      ? scoped.data?.providers.find((row) => row.providerId === onlyProvider)
      : undefined;
  if (
    opening &&
    (!opening.current() ||
      (scopedEnvironment !== undefined &&
        scopedEnvironment !== opening.environmentId))
  )
    return { provider: undefined, scoped, scopeEnabled };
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
      return { provider: undefined, scoped, scopeEnabled };
  }
  return { provider, scoped, scopeEnabled };
}

/**
 * A pending opening may ask while settings apply. Only the account decision can use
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
  const { provider, scoped, scopeEnabled } = useScopedProvider(
    input,
    input.requestId !== null && input.requestId === expiration[0],
  );
  const chosen = provider === undefined ? input.providers : scoped.data;
  const chosenAt =
    provider === undefined ? input.providerUpdatedAt : scoped.dataUpdatedAt;
  const account = useDeferredDefaultProfileId(
    {
      ...input,
      providers: chosen,
      providerUpdatedAt: chosenAt,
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
  const cache = useQueryClient().getQueryCache();
  const { pendingSandbox, hostId, harnessId, profileId } = input;
  const traceId = accountTraceId(input);
  const fullHash = pendingSandbox?.fullEntryHash;
  const fullActive = pendingSandbox?.fullActive ?? input.active;
  const scopedHash = scopeEnabled ? scoped.entryHash : null;
  useLayoutEffect(() => {
    if (!traceId || !fullHash || !fullActive) return;
    return watchAccountQuery(
      cache,
      traceId,
      { scope: "full", hash: fullHash },
      (list) =>
        accountEvidence(
          { hostId, harnessId, profileId },
          list,
          false,
          undefined,
        ),
    );
  }, [cache, traceId, fullHash, fullActive, hostId, harnessId, profileId]);
  useLayoutEffect(() => {
    if (!traceId || !scopedHash) return;
    return watchAccountQuery(
      cache,
      traceId,
      { scope: "scoped", hash: scopedHash },
      (list) =>
        accountEvidence(
          { hostId, harnessId, profileId },
          list,
          false,
          undefined,
        ),
    );
  }, [cache, traceId, scopedHash, hostId, harnessId, profileId]);
  useLayoutEffect(() => {
    if (!traceId || !input.active || !accountArrival(traceId)) return;
    const hash = provider === undefined ? fullHash : scopedHash;
    if (!hash) return;
    const catalogVeto = newerCatalogReportsLocalSignOut(
      { ...input, providerUpdatedAt: chosenAt },
      harnessId,
    );
    const evidence = accountEvidence(
      { hostId, harnessId, profileId },
      chosen,
      catalogVeto,
      account.profileId,
    );
    markAccountDecision(
      cache,
      traceId,
      { scope: provider === undefined ? "full" : "scoped", hash },
      {
        list: chosen,
        result: disabled ? "waiting" : account.decision,
        evidence,
      },
    );
  });
  const waiting = account.waiting || disabled;
  return {
    profileId: account.profileId,
    decision: disabled ? "waiting" : account.decision,
    waiting,
    refetchScopedProvider: waiting && scoped.isEnabled ? scoped.refetch : null,
  };
}

function accountTraceId(input: FirstMessageAccountInput) {
  return input.pendingSandbox && input.accountFollowsDefault && input.client
    ? input.requestId
    : null;
}
