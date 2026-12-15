import { describe, expect, it } from "vitest";
import {
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretAccessPutResponseSchema,
  sandboxSecretsCapabilitiesResponseSchema,
  sandboxSecretsListResponseSchema,
  sandboxSecretValueCreateRequestSchema,
  sandboxSecretValueCreateResponseSchema,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";

const SECRET_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";

const access = {
  secretId: SECRET_ID,
  name: "API_KEY",
  versionId: VERSION_ID,
  accessMode: "environment",
  accessRevision: 2,
  editable: true,
  destinationPatterns: ["*.example.com"],
};

const row = {
  id: SECRET_ID,
  name: "API_KEY",
  kind: "api_key",
  protocol: "https",
  hosts: [],
  port: null,
  connector: null,
  identity: null,
  database: null,
  variables: [],
  sandboxesByDefault: true,
  plaintextConsent: false,
  currentVersionId: VERSION_ID,
  heldBy: [],
  defaultGrantedBy: null,
  createdAt: 1,
  updatedAt: 2,
};

describe("environment secrets human routes", () => {
  describe("create request", () => {
    const request = { name: "API_KEY", value: "v", destinationPatterns: [] };

    it("takes { name, value, destinationPatterns } with at most 16 patterns", () => {
      expect(
        sandboxSecretValueCreateRequestSchema.safeParse(request).success,
      ).toBe(true);
      expect(
        sandboxSecretValueCreateRequestSchema.safeParse({
          ...request,
          destinationPatterns: Array.from(
            { length: 16 },
            (_, i) => `s${i}.example.com`,
          ),
        }).success,
      ).toBe(true);
      expect(
        sandboxSecretValueCreateRequestSchema.safeParse({
          ...request,
          destinationPatterns: Array.from(
            { length: 17 },
            (_, i) => `s${i}.example.com`,
          ),
        }).success,
      ).toBe(false);
    });

    it("refuses a stray field and a missing destinationPatterns", () => {
      expect(
        sandboxSecretValueCreateRequestSchema.safeParse({
          ...request,
          extra: 1,
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretValueCreateRequestSchema.safeParse({
          name: "API_KEY",
          value: "v",
        }).success,
      ).toBe(false);
    });
  });

  it("reads capabilities as { environmentSecretsWrite, networkPolicy | null }", () => {
    expect(
      sandboxSecretsCapabilitiesResponseSchema.parse({
        environmentSecretsWrite: true,
        networkPolicy: null,
      }),
    ).toEqual({ environmentSecretsWrite: true, networkPolicy: null });
    expect(
      sandboxSecretsCapabilitiesResponseSchema.parse({
        environmentSecretsWrite: false,
        networkPolicy: { mode: "enforce", allow: ["api.example.com"] },
      }).networkPolicy,
    ).toEqual({ mode: "enforce", allow: ["api.example.com"] });
    expect(
      sandboxSecretsCapabilitiesResponseSchema.safeParse({
        environmentSecretsWrite: true,
        networkPolicy: null,
        version: 2,
      }).success,
    ).toBe(false);
  });

  it("accepts an empty destinationPatterns list in a PUT access request", () => {
    expect(
      sandboxSecretAccessPutRequestSchema.safeParse({
        versionId: VERSION_ID,
        accessRevision: 2,
        destinationPatterns: [],
      }).success,
    ).toBe(true);
  });

  describe("delivery", () => {
    const create = {
      secretId: SECRET_ID,
      name: "API_KEY",
      versionId: VERSION_ID,
      accessRevision: 1,
      destinationPatterns: [],
      delivery: { sandboxes: 3, failed: 1 },
    };

    it("is required on the create response and on the PUT response", () => {
      expect(
        sandboxSecretValueCreateResponseSchema.safeParse(create).success,
      ).toBe(true);
      expect(
        sandboxSecretValueCreateResponseSchema.safeParse({
          ...create,
          delivery: undefined,
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretAccessPutResponseSchema.safeParse({
          access,
          delivery: { sandboxes: 0, failed: 0 },
        }).success,
      ).toBe(true);
      expect(
        sandboxSecretAccessPutResponseSchema.safeParse({ access }).success,
      ).toBe(false);
    });

    it("refuses more failed sandboxes than delivered to", () => {
      const delivery = { sandboxes: 1, failed: 2 };
      expect(
        sandboxSecretValueCreateResponseSchema.safeParse({
          ...create,
          delivery,
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretAccessPutResponseSchema.safeParse({ access, delivery })
          .success,
      ).toBe(false);
    });
  });

  describe("list row", () => {
    it("parses without the three access fields", () => {
      expect(
        sandboxSecretsListResponseSchema.parse({ secrets: [row], removed: [] })
          .secrets[0]?.destinationPatterns,
      ).toBeUndefined();
    });

    it("refuses a non-canonical destinationPatterns entry", () => {
      const withPatterns = (destinationPatterns: string[]) =>
        sandboxSecretsListResponseSchema.safeParse({
          secrets: [
            {
              ...row,
              accessMode: "environment",
              accessRevision: 1,
              destinationPatterns,
            },
          ],
          removed: [],
        }).success;
      expect(withPatterns(["*.example.com", "api.example.com"])).toBe(true);
      expect(withPatterns(["API.Example.com"])).toBe(false);
      expect(withPatterns(["localhost"])).toBe(false);
    });
  });
});
