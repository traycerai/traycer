import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providerProfileSchema,
  providersSetProfileEnabledRequestSchema,
  providersSetProfileEnabledResponseSchema,
} from "@traycer/protocol/host/provider-schemas";

function profileRow(
  enabled: boolean | undefined,
  launchCommand: {
    readonly command: string;
    readonly shell: "posix";
  } | null,
) {
  return {
    profileId: enabled === false ? "disabled" : "enabled",
    kind: "managed" as const,
    authType: "oauth" as const,
    label: enabled === false ? "Disabled" : "Enabled",
    auth: {
      status: "authenticated" as const,
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown" as const,
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    launchCommand,
    ...(enabled === undefined ? {} : { enabled }),
  };
}

describe("profile eligibility protocol compatibility", () => {
  it("defaults omitted profile eligibility to enabled", () => {
    expect(
      providerProfileSchema.parse(profileRow(undefined, null)).enabled,
    ).toBe(true);
    expect(
      providerProfileSchema.safeParse(profileRow(false, null)).success,
    ).toBe(true);
  });

  it("normalizes a malformed present profile eligibility value to enabled", () => {
    const malformed = { ...profileRow(undefined, null), enabled: "yes" };

    expect(providerProfileSchema.parse(malformed).enabled).toBe(true);
  });

  it("registers profile enablement on its dedicated optional RPC", () => {
    expect(
      providersSetProfileEnabledRequestSchema.parse({
        providerId: "claude-code",
        profileId: "managed",
        enabled: false,
      }),
    ).toEqual({
      providerId: "claude-code",
      profileId: "managed",
      enabled: false,
    });
    expect(
      providersSetProfileEnabledResponseSchema.parse({
        profileId: "managed",
        enabled: false,
      }),
    ).toEqual({ profileId: "managed", enabled: false });
    expect(hostRpcRegistry["providers.setProfileEnabled"]).toBeDefined();
  });
});
