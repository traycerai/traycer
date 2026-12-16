/**
 * The profile-sync shapes a host still stores: the sign-in a conversion
 * carries, its byte bound, and the closed sets its link records use.
 */
import { describe, expect, it } from "vitest";
import {
  PROFILE_SYNC_MAX_CREDENTIAL_BYTES,
  profileSyncCredentialSchema,
  profileSyncReasonSchema,
  profileSyncStatusSchema,
} from "@traycer/protocol/host/profile-sync-link-schemas";

describe("closed sets", () => {
  it("includes account-mismatch and removed-on-device among the reasons", () => {
    expect(profileSyncReasonSchema.options).toEqual(
      expect.arrayContaining(["account-mismatch", "removed-on-device"]),
    );
  });

  it("has exactly the six statuses", () => {
    expect([...profileSyncStatusSchema.options].sort()).toEqual(
      [
        "cannot-sync",
        "device-offline",
        "sign-in-needed",
        "synced",
        "syncing",
        "update-needed",
      ].sort(),
    );
  });
});

describe("bounds and strictness", () => {
  it("refuses a sign-in above the byte limit", () => {
    const oversized = {
      kind: "grok-auth-file",
      document: { blob: "x".repeat(PROFILE_SYNC_MAX_CREDENTIAL_BYTES) },
    };
    expect(profileSyncCredentialSchema.safeParse(oversized).success).toBe(
      false,
    );
    expect(
      profileSyncCredentialSchema.safeParse({
        kind: "grok-auth-file",
        document: { key: "k" },
      }).success,
    ).toBe(true);
  });

  it("refuses an unknown key on a credential", () => {
    expect(
      profileSyncCredentialSchema.safeParse({
        kind: "antigravity-api-key",
        apiKey: "key",
        extra: true,
      }).success,
    ).toBe(false);
  });
});

describe("credential kinds", () => {
  it.each([
    {
      kind: "claude-oauth",
      document: { accessToken: "t" },
      account: { accountUuid: "a" },
    },
    { kind: "claude-api-key", apiKey: "synthetic-key" },
    { kind: "codex-auth-file", document: { tokens: {} } },
    { kind: "grok-api-key", apiKey: "synthetic-key" },
    { kind: "grok-auth-file", document: { key: "k" } },
    { kind: "antigravity-oauth", document: { token: "t" } },
    { kind: "antigravity-api-key", apiKey: "key" },
  ])("accepts a $kind sign-in", (credential) => {
    expect(profileSyncCredentialSchema.safeParse(credential).success).toBe(
      true,
    );
  });
});
