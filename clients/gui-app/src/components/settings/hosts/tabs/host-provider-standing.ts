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
import {
  cloudProviderStanding,
  teamProviderStateWord,
  type CloudProviderStanding,
} from "@/components/settings/environment/team-provider-state-word";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useCloudProviderKeyScope,
  useCloudProviderApiKeyQuery,
} from "@/hooks/providers/use-cloud-provider-api-key-query";
import { useEnvironmentCloudQuery } from "@/hooks/environment/use-environment-cloud";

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
 * says this provider is signed in.
 */
export function hostProviderHasExistingAuth(
  input: HostProviderAuthInput,
): boolean {
  const harnessId = harnessIdOfProvider(input.providerId);
  const standing = standingOf(input, harnessId);
  if (standing === "configured") return true;
  if (standing !== "absent") return false;
  return localSignInPromotes(input, harnessId);
}

/**
 * Plans, secrets, and key records for the host Providers list. Each read is
 * a cloud query with its own cache identity, so it does not dial a host or
 * fight a page that polls the same method. Unread and failed reads stay null.
 */
export function useHostProviderExistingAuth(args: {
  readonly environmentId: string | null;
  readonly items: readonly ConfigurationItem[];
  readonly itemsReady: boolean;
  readonly liveReadable: boolean;
  readonly liveProviders: ProvidersListResponse["providers"] | undefined;
}): (providerId: ProviderId) => boolean {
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
  const secretsQuery = useEnvironmentCloudQuery({
    method: "environment.secrets.list",
    params: { environmentId },
    cacheKeyIdentity: STANDING_CACHE_IDENTITY,
    mapResponse: (response) => response.secrets,
    enabled,
    poll: false,
  });
  const keyScope = useCloudProviderKeyScope();
  const keyQuery = useCloudProviderApiKeyQuery({
    ...keyScope,
    environmentId,
  });
  const plans = plansQuery.isSuccess ? plansQuery.data : null;
  const secrets = secretsQuery.isSuccess ? secretsQuery.data : null;
  const keyRecords = keyQuery.isSuccess ? keyQuery.data : null;
  const { items, itemsReady, liveReadable, liveProviders } = args;
  return useCallback(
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
}

function standingOf(
  input: HostProviderAuthInput,
  harnessId: string,
): CloudProviderStanding {
  const profileCount = profileCountFor(input, harnessId);
  const linkedPlan = linkedPlanFor(input.plans, harnessId);
  const recordKey = liveKeyFor(input.keyRecords, input.providerId);
  if (usesKeyRecords(input)) {
    return keyRecordStanding({
      profileCount,
      linkedPlan,
      recordKey,
      plansKnown: input.plans !== null,
      recordsKnown: input.keyRecords !== null,
    });
  }
  return cloudProviderStanding({
    providerId: input.providerId,
    harnessId,
    profileCount,
    plans: input.plans,
    secrets: input.secrets,
  });
}

function localSignInPromotes(
  input: HostProviderAuthInput,
  harnessId: string,
): boolean {
  if (!input.liveSignedIn) return false;
  if (profileCountFor(input, harnessId) !== 0) return false;
  if (linkedPlanFor(input.plans, harnessId)) return false;
  if (usesKeyRecords(input)) {
    return !liveKeyFor(input.keyRecords, input.providerId);
  }
  const word = teamProviderStateWord({
    providerId: input.providerId,
    harnessId,
    plans: input.plans,
    secrets: input.secrets,
  });
  return word !== "key";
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

function keyRecordStanding(input: {
  readonly profileCount: number | null;
  readonly linkedPlan: boolean;
  readonly recordKey: boolean;
  readonly plansKnown: boolean;
  readonly recordsKnown: boolean;
}): CloudProviderStanding {
  if (
    (input.profileCount !== null && input.profileCount > 0) ||
    input.linkedPlan ||
    input.recordKey
  ) {
    return "configured";
  }
  if (input.profileCount === null || !input.plansKnown || !input.recordsKnown) {
    return "unknown";
  }
  return "absent";
}

function liveSignedIn(
  liveReadable: boolean,
  providers: ProvidersListResponse["providers"] | undefined,
  providerId: ProviderId,
): boolean {
  if (!liveReadable || providers === undefined) return false;
  const row = providers.find((entry) => entry.providerId === providerId);
  return row?.localSignIn?.status === "signed-in";
}
