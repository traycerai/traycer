import { describe, expect, it } from "vitest";
import { profileSyncCredentialSchema } from "@traycer/protocol/host/profile-sync-link-schemas";

const GROK_KEY = {
  kind: "grok-api-key",
  apiKey: "synthetic-grok-key",
} as const;

describe("Grok API-key profile-sync protocol leaf", () => {
  it("accepts the current leaf", () => {
    expect(profileSyncCredentialSchema.safeParse(GROK_KEY).success).toBe(true);
  });

  it("preserves future provider document fields while keeping the credential root strict", () => {
    const credential = {
      kind: "grok-auth-file",
      document: {
        refresh_token: "synthetic-refresh",
        providerAddedLater: { nested: true },
      },
    };
    expect(profileSyncCredentialSchema.parse(credential)).toEqual(credential);
    expect(
      profileSyncCredentialSchema.safeParse({ ...GROK_KEY, extra: true })
        .success,
    ).toBe(false);
  });
});
