import { describe, expect, it } from "vitest";
import { upgradeRequestToVersion } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  antigravityLoginMethodSchema,
  PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_MIN_VERSION,
  PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR,
  providerProfileProjectionSchema,
  providersStartLoginRequestSchemaV18,
} from "@traycer/protocol/host/provider-schemas";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";

const startRegistry = hostRpcRegistry["providers.startLogin"];
const startV17 = { major: 1, minor: 7 } as const;
const startV18 = { major: 1, minor: 8 } as const;

const baseRequest = {
  providerId: "antigravity" as const,
  profileId: "profile-antigravity-1",
  createProfile: null,
  holderId: "holder-fixture",
  target: null,
};

describe("providers.startLogin@1.8 antigravityMethod contract", () => {
  it("exposes latestMinor 8 and matching version gate constants", () => {
    expect(startRegistry[1].latestMinor).toBe(8);
    expect(PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR).toBe(8);
    expect(PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_MIN_VERSION).toEqual({
      major: 1,
      minor: 8,
    });
  });

  it.each(["oauth-personal", "agent-platform", null] as const)(
    "accepts antigravityMethod=%j on providers.startLogin@1.8",
    (antigravityMethod) => {
      const candidate = { ...baseRequest, antigravityMethod };
      expect(providersStartLoginRequestSchemaV18.parse(candidate)).toEqual(
        candidate,
      );
      expect(
        startRegistry[1].versions[8].contract.requestSchema.parse(candidate),
      ).toEqual(candidate);
      expect(
        prepareRequestPayload(
          startRegistry,
          startV18,
          startV18,
          candidate,
          "req-1",
          "providers.startLogin",
        ),
      ).toEqual({
        onWireVersion: startV18,
        onWirePayload: candidate,
      });
    },
  );

  it("accepts omitted antigravityMethod on providers.startLogin@1.8", () => {
    expect(providersStartLoginRequestSchemaV18.parse(baseRequest)).toEqual(
      baseRequest,
    );
    expect(
      startRegistry[1].versions[8].contract.requestSchema.parse(baseRequest),
    ).toEqual(baseRequest);
  });

  it.each([
    "gemini-api-key",
    "oauth-business",
    "oauth-enterprise",
    "unknown",
    123,
  ] as const)("rejects unknown antigravityMethod=%j", (invalidMethod) => {
    expect(() => antigravityLoginMethodSchema.parse(invalidMethod)).toThrow();
    expect(() =>
      providersStartLoginRequestSchemaV18.parse({
        ...baseRequest,
        antigravityMethod: invalidMethod,
      }),
    ).toThrow();
    expect(() =>
      startRegistry[1].versions[8].contract.requestSchema.parse({
        ...baseRequest,
        antigravityMethod: invalidMethod,
      }),
    ).toThrow();
  });

  it("upgrades providers.startLogin@1.7 requests to 1.8 with antigravityMethod: null", () => {
    const parsedV17 =
      startRegistry[1].versions[7].contract.requestSchema.parse(baseRequest);
    const upgraded = upgradeRequestToVersion(
      startRegistry,
      startV17,
      startV18,
      parsedV17,
    );
    expect(upgraded).toEqual({
      ...baseRequest,
      antigravityMethod: null,
    });
  });
});

describe("providers.list profile antigravityAuthMethod", () => {
  const profile = {
    profileId: "profile-antigravity-1",
    enabled: true,
    kind: "managed",
    authType: "oauth",
    label: "Antigravity",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: { email: null, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  } as const;

  it("drops a retired oauth-business method from an older host and keeps the row readable", () => {
    expect(
      providerProfileProjectionSchema.parse({
        ...profile,
        antigravityAuthMethod: "oauth-business",
      }),
    ).toEqual({ ...profile, antigravityAuthMethod: undefined });
  });
});
