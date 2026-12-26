import { environmentProfileAccentColor } from "@traycer/protocol/host/provider-profile-accent-color";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { profileIdOf } from "./account-profile-rows";

/** Configuration profiles have no live auth or usage standing. */
export function configurationProfile(item: ConfigurationItem): ProviderProfile {
  const value = configurationProfileValueSchema.parse(item.value);
  return {
    profileId: item.key,
    kind: "managed",
    label: value.name,
    accentColor: environmentProfileAccentColor(
      profileIdOf(item.key),
      value.color,
    ),
    enabled: value.enabled,
    authType: "oauth",
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  };
}
