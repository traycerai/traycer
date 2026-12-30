import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";

// Older windows only understand provider strings. A separate account must
// never look like a request to restart the default sign-in to those readers.
// A damaged managed record still identifies a sign-in, but cannot restart it.
export type ProviderLoginTarget =
  | ProviderId
  | { readonly kiroProfileId: string | null };

export function kiroLoginTarget(profileId: unknown) {
  return {
    kiroProfileId:
      typeof profileId === "string" &&
      profileId.length > 0 &&
      profileId.trim() === profileId &&
      profileId !== "ambient"
        ? profileId
        : null,
  };
}

export function providerLoginTabFields(target: ProviderLoginTarget) {
  const providerId = typeof target === "string" ? target : "kiro";
  const tab = {
    name: `${PROVIDER_DISPLAY_NAMES[providerId]} sign-in`,
    titleSource: "manual" as const,
    origin: "provider-login" as const,
  };
  if (typeof target === "string") return { ...tab, originProviderId: target };
  if (target.kiroProfileId === null) return tab;
  return { ...tab, originProfileId: target.kiroProfileId };
}
