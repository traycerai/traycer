import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderCliState,
  ProviderEnvOverride,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import type { HostRpcRegistry } from "@/lib/host";
import { withVariable, type KeptChange } from "@/lib/environment/kept-saves";

type ProviderId = ProviderCliState["providerId"];
type ProviderChange = KeptChange<ProvidersListResponse>;

function withProvider(
  list: ProvidersListResponse,
  providerId: ProviderId,
  change: (provider: ProviderCliState) => Partial<ProviderCliState>,
): ProvidersListResponse {
  return {
    ...list,
    providers: list.providers.map((provider) =>
      provider.providerId === providerId
        ? { ...provider, ...change(provider) }
        : provider,
    ),
  };
}

/** What the switch, the name and the colour of a profile are each kept under. */
export function keptProfileRow(
  providerId: string | null,
  profileId: string,
  field: "enabled" | "label" | "accentColor" | "removed",
): string {
  return JSON.stringify([providerId, profileId, field]);
}

function profileChange(
  providerId: ProviderId,
  profileId: string,
  field: "enabled" | "label" | "accentColor",
  value: Partial<Pick<ProviderProfile, "enabled" | "label" | "accentColor">>,
): ProviderChange {
  return {
    row: keptProfileRow(providerId, profileId, field),
    show: (list) =>
      withProvider(list, providerId, (provider) => ({
        profiles: provider.profiles.map((profile) =>
          profile.profileId === profileId ? { ...profile, ...value } : profile,
        ),
      })),
    alsoRead: [],
  };
}

export function profileEnabledChange(
  providerId: ProviderId,
  profileId: string,
  enabled: boolean,
): ProviderChange {
  return profileChange(providerId, profileId, "enabled", { enabled });
}

export function profileNameChange(
  providerId: ProviderId,
  profileId: string,
  label: string,
): ProviderChange {
  return profileChange(providerId, profileId, "label", { label });
}

export function profileColorChange(
  providerId: ProviderId,
  profileId: string,
  accentColor: ProviderProfile["accentColor"],
): ProviderChange {
  return profileChange(providerId, profileId, "accentColor", { accentColor });
}

export function profileRemovedChange(
  providerId: ProviderId,
  profileId: string,
): ProviderChange {
  return {
    row: keptProfileRow(providerId, profileId, "removed"),
    show: (list) =>
      withProvider(list, providerId, (provider) => ({
        profiles: provider.profiles.filter(
          (profile) => profile.profileId !== profileId,
        ),
      })),
    alsoRead: PROVIDER_INVALIDATIONS,
  };
}

/** Null for a request that acts on no profile. */
export function profileActionChange({
  providerId,
  profileAction,
}: RequestOfMethod<
  HostRpcRegistry,
  "providers.setEnabled"
>): ProviderChange | null {
  switch (profileAction?.type) {
    case "rename":
      return profileNameChange(
        providerId,
        profileAction.profileId,
        profileAction.label,
      );
    case "recolor":
      return profileColorChange(
        providerId,
        profileAction.profileId,
        profileAction.accentColor,
      );
    case "remove":
      return profileRemovedChange(providerId, profileAction.profileId);
    default:
      return null;
  }
}

export function keptVariableRow(providerId: ProviderId, key: string): string {
  return JSON.stringify([providerId, "variable", key]);
}

/** Null for a variable that was removed. */
export function providerVariableChange(
  providerId: ProviderId,
  key: string,
  entry: ProviderEnvOverride | null,
): ProviderChange {
  return {
    row: keptVariableRow(providerId, key),
    show: (list) =>
      withProvider(list, providerId, (provider) => ({
        envOverrides: withVariable(provider.envOverrides, key, entry),
      })),
    alsoRead: PROVIDER_INVALIDATIONS,
  };
}
