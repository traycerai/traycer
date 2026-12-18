import { describe, expect, it } from "vitest";
import {
  providersCancelLoginRequestSchemaV11,
  providersCancelLoginRequestSchemaV12,
  providersStartLoginRequestSchemaV18,
} from "@traycer/protocol/host/provider-schemas";
import { providersCancelLoginUpgradeV11ToV12 } from "@traycer/protocol/host/registry";

/**
 * Compatibility coverage for `holderId: string | null`:
 *
 *   - `providers.startLogin@1.8` accepts/defaults `holderId`
 *   - `providers.cancelLogin@1.2` adds `holderId: string | null` and bridges from `1.1`
 */

describe("providers.startLogin@1.8 — holderId", () => {
  it("the live v1.8 schema accepts an explicit holder id", () => {
    const parsed = providersStartLoginRequestSchemaV18.parse({
      providerId: "codex",
      profileId: null,
      createProfile: null,
      holderId: "holder-abc",
    });
    expect(parsed.holderId).toBe("holder-abc");
  });

  it("the live v1.8 schema defaults an absent holderId to null", () => {
    const parsed = providersStartLoginRequestSchemaV18.parse({
      providerId: "codex",
      profileId: null,
      createProfile: null,
    });
    expect(parsed.holderId).toBeNull();
  });
});

describe("providers.cancelLogin@1.2 — holderId compatibility", () => {
  it("the live v1.2 schema accepts an explicit holder id", () => {
    const parsed = providersCancelLoginRequestSchemaV12.parse({
      providerId: "codex",
      profileId: null,
      holderId: "holder-abc",
    });
    expect(parsed.holderId).toBe("holder-abc");
  });

  it("the live v1.2 schema defaults an absent holderId to null", () => {
    const parsed = providersCancelLoginRequestSchemaV12.parse({
      providerId: "codex",
      profileId: null,
    });
    expect(parsed.holderId).toBeNull();
  });

  it("upgrading a v1.1-shaped request from an older peer fills holderId with null, ending the scope's child exactly as released", () => {
    // What a v1.1 client actually sends - no `holderId` key - decoded
    // through the frozen v1.1 request shape.
    const oldRequest = providersCancelLoginRequestSchemaV11.parse({
      providerId: "codex",
      profileId: "profile-1",
    });

    const upgraded = providersCancelLoginUpgradeV11ToV12.upgradeRequest(
      oldRequest as never,
    );

    expect(upgraded).toEqual({
      providerId: "codex",
      profileId: "profile-1",
      holderId: null,
    });
    expect(() =>
      providersCancelLoginRequestSchemaV12.parse(upgraded),
    ).not.toThrow();
  });

  it("upgradeResponse is the identity - v1.2 changed only the request", () => {
    const response = { cancelled: true };
    expect(providersCancelLoginUpgradeV11ToV12.upgradeResponse(response)).toBe(
      response,
    );
  });
});
