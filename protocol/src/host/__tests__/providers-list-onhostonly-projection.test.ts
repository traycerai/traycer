import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

/**
 * `onHostOnly` (and `scope`) sit on the `providers.list` ENVELOPE rather than on
 * the profile row (`providerProfileSchema`), so an `onHostOnly` key on a
 * profile row is stripped while the envelope fields survive on the `10.18`
 * floor contract.
 */
const providersListLine = hostRpcRegistry["providers.list"][10];
const parse1018 = (response: unknown) =>
  providersListLine.versions[18].contract.responseSchema.parse(response);

const profileBase = {
  enabled: true,
  authType: "oauth",
  auth: { status: "authenticated", badgeText: null, label: null, detail: null },
  identity: null,
  usageUpdatedAt: null,
  rateLimitStatus: "ok",
  rateLimitLimitedScopes: null,
  duplicateOfProfileId: null,
  accentColor: null,
  ambientDriftNotice: null,
};

function floorResponse() {
  return {
    providers: [
      {
        providerId: "claude-code",
        enabled: true,
        disabledBy: null,
        selected: { kind: "bundled" },
        candidates: [],
        auth: {
          status: "unknown",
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
        profiles: [
          {
            ...profileBase,
            profileId: "ambient",
            kind: "ambient",
            label: "Terminal account",
          },
          {
            ...profileBase,
            profileId: "p1",
            kind: "managed",
            label: "Work",
            onHostOnly: true,
          },
        ],
      },
    ],
    native: null,
    scope: "personal",
    onHostOnly: [{ providerId: "claude-code", profileId: "p1" }],
  };
}

/** Every key name anywhere under `value`, to prove a key is gone at any depth. */
function keysAtAnyDepth(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysAtAnyDepth);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    key,
    ...keysAtAnyDepth(child),
  ]);
}

describe("providers.list@10.18 onHostOnly envelope vs profile row", () => {
  it("keeps the envelope's onHostOnly and scope on the 10.18 floor contract", () => {
    const live = parse1018(floorResponse());
    expect(live).toHaveProperty("scope", "personal");
    expect(live).toHaveProperty("onHostOnly", [
      { providerId: "claude-code", profileId: "p1" },
    ]);
  });

  it("does not model onHostOnly on the profile row", () => {
    const live = parse1018(floorResponse());
    expect(keysAtAnyDepth(live.providers)).not.toContain("onHostOnly");
  });
});
