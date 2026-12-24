import { describe, expect, it } from "vitest";
import {
  SANDBOX_SECRET_ACCESS_CONFLICT_CODES,
  sandboxSecretAccessConflictSchema,
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretAccessPutResponseSchema,
  sandboxSecretNameTakenConflictSchema,
  sandboxSecretsAccessListSchema,
  sandboxSecretsCapabilitiesResponseSchema,
  sandboxSecretValueCreateRequestSchema,
  sandboxSecretValueCreateResponseSchema,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";

const SECRET_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";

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

  it("reads capabilities as { environmentSecretsWrite, environmentSecretsEnabled when sent, networkPolicy | null }", () => {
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

  it.each([
    ["environmentSecretsEnabled", true],
    ["environmentSecretsEnabled", false],
    ["environmentSecretsReachComputers", true],
    ["environmentSecretsReachComputers", false],
  ])(
    "carries %s %s when the server sends it, and leaves it out when it does not",
    (field, value) => {
      const base = { environmentSecretsWrite: false, networkPolicy: null };
      expect(
        sandboxSecretsCapabilitiesResponseSchema.parse({
          ...base,
          [field]: value,
        }),
      ).toEqual({ ...base, [field]: value });
      expect(
        sandboxSecretsCapabilitiesResponseSchema.parse(base),
      ).toStrictEqual(base);
      expect(
        sandboxSecretsCapabilitiesResponseSchema.safeParse({
          ...base,
          [field]: "yes",
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretsCapabilitiesResponseSchema.safeParse({
          ...base,
          [field]: value,
          extra: 1,
        }).success,
      ).toBe(false);
    },
  );

  describe("PUT access request", () => {
    const put = { accessRevision: 2, destinationPatterns: [] };

    it("accepts an empty destinationPatterns list", () => {
      expect(sandboxSecretAccessPutRequestSchema.safeParse(put).success).toBe(
        true,
      );
    });

    it("is strict { accessRevision, destinationPatterns }: a versionId is refused", () => {
      expect(
        sandboxSecretAccessPutRequestSchema.safeParse({
          ...put,
          versionId: VERSION_ID,
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretAccessPutRequestSchema.safeParse({
          destinationPatterns: [],
        }).success,
      ).toBe(false);
    });
  });

  describe("delivery", () => {
    const create = {
      secretId: SECRET_ID,
      delivery: { sandboxes: 3, failed: 1 },
    };

    it("is required on the create response { secretId, delivery } and on the PUT response { delivery }", () => {
      expect(
        sandboxSecretValueCreateResponseSchema.safeParse(create).success,
      ).toBe(true);
      expect(
        sandboxSecretValueCreateResponseSchema.safeParse({
          secretId: SECRET_ID,
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretValueCreateResponseSchema.safeParse({
          ...create,
          name: "API_KEY",
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretAccessPutResponseSchema.safeParse({
          delivery: { sandboxes: 0, failed: 0 },
        }).success,
      ).toBe(true);
      expect(sandboxSecretAccessPutResponseSchema.safeParse({}).success).toBe(
        false,
      );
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
        sandboxSecretAccessPutResponseSchema.safeParse({ delivery }).success,
      ).toBe(false);
    });
  });

  describe("name-taken conflict", () => {
    const fixed = {
      code: "secret_name_taken",
      message: "taken",
      accessMode: "fixed",
    };
    const environment = {
      code: "secret_name_taken",
      message: "taken",
      accessMode: "environment",
      secretId: SECRET_ID,
      versionId: VERSION_ID,
    };

    it("identifies only an environment key", () => {
      expect(
        sandboxSecretNameTakenConflictSchema.safeParse(fixed).success,
      ).toBe(true);
      expect(
        sandboxSecretNameTakenConflictSchema.safeParse(environment).success,
      ).toBe(true);
    });

    it("refuses a fixed body that names a secret and an environment body that does not", () => {
      expect(
        sandboxSecretNameTakenConflictSchema.safeParse({
          ...fixed,
          secretId: SECRET_ID,
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretNameTakenConflictSchema.safeParse({
          ...environment,
          secretId: undefined,
        }).success,
      ).toBe(false);
    });
  });

  describe("limits conflict", () => {
    const conflict = {
      code: "secret_access_stale",
      message: "stale",
      accessRevision: 3,
      versionId: VERSION_ID,
    };

    it("is { code, message, accessRevision, versionId } with two codes", () => {
      expect(SANDBOX_SECRET_ACCESS_CONFLICT_CODES).toEqual([
        "secret_access_stale",
        "access_mode_fixed",
      ]);
      for (const code of SANDBOX_SECRET_ACCESS_CONFLICT_CODES) {
        expect(
          sandboxSecretAccessConflictSchema.safeParse({ ...conflict, code })
            .success,
        ).toBe(true);
      }
    });

    it("refuses the retired version-stale code and a missing revision", () => {
      expect(
        sandboxSecretAccessConflictSchema.safeParse({
          ...conflict,
          code: "secret_version_stale",
        }).success,
      ).toBe(false);
      expect(
        sandboxSecretAccessConflictSchema.safeParse({
          code: "secret_access_stale",
          message: "stale",
          versionId: VERSION_ID,
        }).success,
      ).toBe(false);
    });
  });

  describe("access list", () => {
    it("is not strict: a full row with extra keys parses and the extras are dropped", () => {
      const parsed = sandboxSecretsAccessListSchema.parse({
        secrets: [
          {
            id: SECRET_ID,
            name: "API_KEY",
            kind: "api_key",
            hosts: [],
            accessMode: "environment",
            destinationPatterns: ["*.example.com"],
            accessRevision: 3,
          },
        ],
        extra: true,
      });
      expect(parsed).toEqual({
        secrets: [
          {
            id: SECRET_ID,
            accessMode: "environment",
            destinationPatterns: ["*.example.com"],
            accessRevision: 3,
          },
        ],
      });
    });

    it("parses a bare row with only an id", () => {
      expect(
        sandboxSecretsAccessListSchema.parse({ secrets: [{ id: SECRET_ID }] }),
      ).toStrictEqual({ secrets: [{ id: SECRET_ID }] });
    });

    it("carries each computerRelease word and the computers that received a value", () => {
      const list = {
        secrets: [
          { id: SECRET_ID, computerRelease: "released" },
          { id: SECRET_ID, computerRelease: "login_in_parts" },
          { id: SECRET_ID, computerRelease: "not_a_variable" },
          { id: SECRET_ID, computerRelease: "reserved_name" },
          { id: SECRET_ID, receivedByComputers: [] },
          {
            id: SECRET_ID,
            receivedByComputers: [
              { hostId: "host-1", name: "Build box", current: true },
              { hostId: "host-2", name: null, current: false },
            ],
          },
        ],
      };
      expect(sandboxSecretsAccessListSchema.parse(list)).toStrictEqual(list);
    });

    it("reads a reason it doesn't know as withheld, and still reads the other rows", () => {
      expect(
        sandboxSecretsAccessListSchema.parse({
          secrets: [
            { id: SECRET_ID, computerRelease: "a_newer_reason" },
            { id: SECRET_ID, computerRelease: "released" },
          ],
        }),
      ).toStrictEqual({
        secrets: [
          { id: SECRET_ID, computerRelease: "withheld" },
          { id: SECRET_ID, computerRelease: "released" },
        ],
      });
    });

    it("reads computers it can't read as left out, and still reads the other rows", () => {
      const readable = {
        id: SECRET_ID,
        receivedByComputers: [{ hostId: "host-2", name: null, current: false }],
      };
      expect(
        sandboxSecretsAccessListSchema.parse({
          secrets: [
            {
              id: SECRET_ID,
              computerRelease: "released",
              receivedByComputers: [{ hostId: "host-1", name: "Build box" }],
            },
            readable,
          ],
        }),
      ).toStrictEqual({
        secrets: [
          {
            id: SECRET_ID,
            computerRelease: "released",
            receivedByComputers: undefined,
          },
          readable,
        ],
      });
    });

    it("keeps no secret value from a row, a computer entry or computerRelease", () => {
      const value = "not-a-real-value";
      const parsed = sandboxSecretsAccessListSchema.parse({
        secrets: [
          {
            id: SECRET_ID,
            value,
            computerRelease: value,
            receivedByComputers: [
              { hostId: "host-1", name: null, current: true, value },
            ],
          },
        ],
      });
      expect(parsed.secrets[0]?.computerRelease).toBe("withheld");
      expect(JSON.stringify(parsed)).not.toContain(value);
    });
  });
});
