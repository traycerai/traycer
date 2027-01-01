import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";

/** An account near its limit, and one with room to switch to. */
export const LOW_USAGE_PROVIDERS = {
  providers: [
    providerState({
      providerId: "claude-code",
      authStatus: "authenticated",
      profiles: [
        {
          ...legacyProfile({
            profileId: "ambient",
            label: "Filler account",
            kind: "ambient",
            enabled: true,
            authStatus: "authenticated",
          }),
          rateLimitStatus: "near_limit",
        },
        {
          ...legacyProfile({
            profileId: "filler-second",
            label: "Second account",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
          rateLimitStatus: "ok",
        },
      ],
    }),
  ],
  native: null,
};
