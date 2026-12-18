import { describe, expect, it } from "vitest";
import {
  providerLoginCapabilitySchema,
  providerMutationCliStateSchemaV21,
  providersListResponseSchema,
} from "@traycer/protocol/host/provider-schemas";

/**
 * The two major-9 login-capability markers (`remoteSafe` and
 * `selfOpensBrowser`) on the live login capability schema and `providers.list`
 * response, and stripped from `@2.1` mutation state echoes.
 */

function providerState(providerId: string) {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" as const },
    candidates: [],
    auth: {
      status: "unknown" as const,
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
  };
}

// What a host at or below `providers.list@8.0` actually serializes: the four
// keys v7.0 froze, and no `remoteSafe` at all. Deliberately NOT built by
// omitting a key from a live capability - the premise is a payload that
// predates the field.
const OLD_HOST_CAPABILITY = {
  oauthArgs: ["auth", "login"],
  token: null,
  codePaste: null,
  terminalLogin: null,
};

const REMOTE_SAFE_CAPABILITY = {
  ...OLD_HOST_CAPABILITY,
  remoteSafe: {},
  selfOpensBrowser: {},
};

describe("remoteSafe is a major-9 login capability", () => {
  it("the live capability keeps both markers and catches present-but-unrecognized values to null", () => {
    const parsed = providerLoginCapabilitySchema.parse(REMOTE_SAFE_CAPABILITY);
    expect(parsed.remoteSafe).toEqual({});
    expect(parsed.selfOpensBrowser).toEqual({});

    // `.catch(null)` is the mid-rollout guard: a host sending something else
    // must not break `providers.list` for every provider on the client.
    for (const garbage of ["yes", 1, true] as const) {
      const coerced = providerLoginCapabilitySchema.parse({
        ...OLD_HOST_CAPABILITY,
        remoteSafe: garbage,
        selfOpensBrowser: garbage,
      });
      expect(coerced.remoteSafe).toBeNull();
      expect(coerced.selfOpensBrowser).toBeNull();
    }
  });

  it("the @2.1 mutation state echo strips it", () => {
    // Ten released echoes share this shape, and a login cannot change whether
    // a provider's flow needs a loopback callback anyway.
    const parsed = providerMutationCliStateSchemaV21.parse({
      ...providerState("kimi"),
      loginCapability: REMOTE_SAFE_CAPABILITY,
    });
    expect(parsed.loginCapability).not.toHaveProperty("remoteSafe");
    expect(parsed.loginCapability).not.toHaveProperty("selfOpensBrowser");
  });

  it("the live providers.list response keeps it", () => {
    const parsed = providersListResponseSchema.parse({
      providers: [
        { ...providerState("kimi"), loginCapability: REMOTE_SAFE_CAPABILITY },
      ],
      native: null,
    });
    expect(parsed.providers[0].loginCapability?.remoteSafe).toEqual({});
    expect(parsed.providers[0].loginCapability?.selfOpensBrowser).toEqual({});
  });
});
