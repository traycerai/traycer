import { useCallback } from "react";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { isProviderKeyProviderId } from "@traycer-clients/shared/host-client/provider-api-key-change";
import type { EnvironmentPlan } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import type {
  ProviderId,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { cloudProviderStanding } from "@/components/settings/environment/team-provider-state-word";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useCloudProviderKeyScope,
  useCloudProviderApiKeyQuery,
} from "@/hooks/providers/use-cloud-provider-api-key-query";
import { useEnvironmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { hasUsableCredential } from "@/lib/rate-limit-providers";

const STANDING_CACHE_IDENTITY = ["host-providers-standing"] as const;

export interface HostProviderAuthInput {
  readonly providerId: ProviderId;
  readonly items: readonly ConfigurationItem[];
  readonly itemsReady: boolean;
  readonly plans: readonly EnvironmentPlan[] | null;
  readonly secrets: readonly EnvironmentSecret[] | null;
  readonly keyRecords: EnvironmentProfileRecords | null;
  readonly liveSignedIn: boolean;
}

/**
 * The same cloud standing the environment rail uses for one provider, without
 * scanning other computers. A profile count is null until items have arrived.
 * Local sign-in counts only when this host's already-fetched providers list
 * says this provider is signed in, or lists a credential it could not check.
 */
export function hostProviderHasExistingAuth(
  input: HostProviderAuthInput,
): boolean {
  const harnessId = harnessIdOfProvider(input.providerId);
  const profileCount = profileCountFor(input, harnessId);
  const linkedPlan = linkedPlanFor(input.plans, harnessId);
  // Like the environment rail, trust a known sign-in even when a cloud key
  // read failed. A key itself already qualifies as configured.
  if (profileCount === 0 && !linkedPlan && input.liveSignedIn) return true;
  if (usesKeyRecords(input)) {
    return (
      (profileCount !== null && profileCount > 0) ||
      linkedPlan ||
      liveKeyFor(input.keyRecords, input.providerId)
    );
  }
  return (
    cloudProviderStanding({
      providerId: input.providerId,
      harnessId,
      profileCount,
      plans: input.plans,
      secrets: input.secrets,
    }) === "configured"
  );
}

/**
 * Plans, secrets, and key records for the host Providers list. Each read is
 * a cloud query with its own cache identity, so it does not dial a host or
 * fight a page that polls the same method. Unread and failed reads stay null.
 * The secrets say a key is set only where the environment has no key records.
 */
export function useHostProviderExistingAuth(args: {
  readonly environmentId: string | null;
  readonly items: readonly ConfigurationItem[];
  readonly itemsReady: boolean;
  readonly liveReadable: boolean;
  readonly liveProviders: ProvidersListResponse["providers"] | undefined;
}): {
  readonly identityGeneration: number;
  readonly hasExistingAuth: (providerId: ProviderId) => boolean;
  readonly fetchingFor: (providerId: ProviderId | null) => boolean;
} {
  const enabled = args.environmentId !== null;
  const environmentId = args.environmentId ?? "";
  const plansQuery = useEnvironmentCloudQuery({
    method: "environment.plans.list",
    params: { environmentId },
    cacheKeyIdentity: STANDING_CACHE_IDENTITY,
    mapResponse: (response) => response.plans,
    enabled,
    poll: false,
  });
  const keyScope = useCloudProviderKeyScope();
  const keyQuery = useCloudProviderApiKeyQuery({
    ...keyScope,
    environmentId,
  });
  const keyRecords = keyQuery.isSuccess ? keyQuery.data : null;
  const secretsQuery = useEnvironmentCloudQuery({
    method: "environment.secrets.list",
    params: { environmentId },
    cacheKeyIdentity: STANDING_CACHE_IDENTITY,
    mapResponse: (response) => response.secrets,
    enabled: enabled && keyRecords?.profileSyncEnabled === false,
    poll: false,
  });
  const plans = plansQuery.isSuccess ? plansQuery.data : null;
  const secrets = secretsQuery.isSuccess ? secretsQuery.data : null;
  const { items, itemsReady, liveReadable, liveProviders } = args;
  const hasExistingAuth = useCallback(
    (providerId: ProviderId) =>
      hostProviderHasExistingAuth({
        providerId,
        items,
        itemsReady,
        plans,
        secrets,
        keyRecords,
        liveSignedIn: liveSignedIn(liveReadable, liveProviders, providerId),
      }),
    [
      items,
      itemsReady,
      keyRecords,
      liveProviders,
      liveReadable,
      plans,
      secrets,
    ],
  );
  return {
    identityGeneration: keyScope.identityGeneration,
    hasExistingAuth,
    fetchingFor: (providerId) => {
      if (plansQuery.isFetching) return true;
      if (providerId !== null && !isProviderKeyProviderId(providerId)) {
        return false;
      }
      return keyQuery.isFetching || secretsQuery.isFetching;
    },
  };
}

function usesKeyRecords(input: HostProviderAuthInput): boolean {
  return (
    isProviderKeyProviderId(input.providerId) &&
    input.keyRecords?.profileSyncEnabled !== false
  );
}

function profileCountFor(
  input: HostProviderAuthInput,
  harnessId: string,
): number | null {
  if (!input.itemsReady) return null;
  let count = 0;
  for (const item of input.items) {
    if (item.kind !== "managed_profile") continue;
    const parsed = configurationProfileValueSchema.safeParse(item.value);
    if (parsed.success && parsed.data.harnessId === harnessId) count += 1;
  }
  return count;
}

function linkedPlanFor(
  plans: readonly EnvironmentPlan[] | null,
  harnessId: string,
): boolean {
  return (
    plans?.some(
      (plan) => plan.harness === harnessId && plan.status === "linked",
    ) === true
  );
}

function liveKeyFor(
  records: EnvironmentProfileRecords | null,
  providerId: ProviderId,
): boolean {
  return (
    records?.providerKeys.some(
      (record) => record.providerId === providerId && record.state === "live",
    ) === true
  );
}

function liveSignedIn(
  liveReadable: boolean,
  providers: ProvidersListResponse["providers"] | undefined,
  providerId: ProviderId,
): boolean {
  if (!liveReadable || providers === undefined) return false;
  const row = providers.find((entry) => entry.providerId === providerId);
  return (
    row?.localSignIn?.status === "signed-in" ||
    row?.profiles.some(
      (profile) =>
        profile.kind === "ambient" && hasUsableCredential(profile.auth.status),
    ) === true
  );
}
