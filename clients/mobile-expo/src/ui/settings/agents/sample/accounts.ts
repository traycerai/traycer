import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";

/** A signed-in account of a provider. */
export function account(
  profileId: string,
  kind: ProviderProfile["kind"],
  label: string,
  more: Partial<ProviderProfile>,
): ProviderProfile {
  return {
    profileId,
    kind,
    label,
    enabled: true,
    authType: "oauth",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: {
      email: `${profileId}@example.com`,
      tier: "Max",
      accountUuid: null,
    },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    ...more,
  };
}
