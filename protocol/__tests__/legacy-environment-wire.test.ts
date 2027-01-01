import { describe, expect, it } from "vitest";
import legacyWire from "./fixtures/legacy-environment-wire.json";
import {
  authenticatedUserResponseRecordV100,
  authenticatedUserResponseRecordV200,
  authenticatedUserResponseRecordV300,
} from "@traycer/protocol/auth/registry";
import { epicCreateV17 } from "@traycer/protocol/host/epic/contracts";

describe("legacy environment wire compatibility", () => {
  it("authenticated-user-response@1.0 drops the injected environments field", () => {
    const decoded = authenticatedUserResponseRecordV100.schema.parse({
      ...legacyWire.v1,
      environments: legacyWire.v3.environments,
    });

    expect(decoded.user.providerType).toBe("EMAIL");
    expect(decoded).not.toHaveProperty("actingAs");
    expect(decoded).not.toHaveProperty("environments");
  });

  it("authenticated-user-response@2.0 drops the injected environments field", () => {
    const decoded = authenticatedUserResponseRecordV200.schema.parse({
      ...legacyWire.v2,
      environments: legacyWire.v3.environments,
    });

    expect(decoded.user.providerType).toBe("APPLE");
    expect(decoded).not.toHaveProperty("actingAs");
    expect(decoded).not.toHaveProperty("environments");
  });

  it("authenticated-user-response@3.0 preserves actingAs and declared environments fields", () => {
    const decoded = authenticatedUserResponseRecordV300.schema.parse({
      ...legacyWire.v3,
      environments: { ...legacyWire.v3.environments, authorized: [] },
    });

    expect(decoded.actingAs).toEqual({ environmentId: "production" });
    expect(decoded.environments).toEqual({
      personal: "personal-default",
      teams: [{ teamId: "acme", environmentId: "acme-default" }],
    });
  });

  it("epic.create@1.7 drops homeEnvironmentId", () => {
    const decoded = epicCreateV17.requestSchema.parse(legacyWire.create);

    expect(decoded.owner).toEqual(legacyWire.create.owner);
    expect(decoded).not.toHaveProperty("homeEnvironmentId");
  });
});
