import { describe, expect, it } from "vitest";
import {
  hostUsageSummaryDowngradeV20ToV10,
  hostUsageSummaryDowngradeV30ToV10,
  hostUsageSummaryDowngradeV30ToV20,
  hostUsageSummaryUpgradeV20ToV30,
  hostUsageSummaryDowngradeV40ToV30,
} from "@traycer/protocol/host/usage-analytics/contracts";
import {
  hostUsageSummaryRequestSchema,
  hostUsageSummaryRequestSchemaV10,
  hostUsageSummaryRequestSchemaV30,
  hostUsageSummaryRequestSchemaV40,
} from "@traycer/protocol/host/usage-analytics/schemas";

const VALID_REQUEST = {
  timezone: "UTC",
  windowDays: 7,
  epicId: null as string | null,
};

describe("host.usage.summary request compatibility", () => {
  it("has a valid v1 request fixture before proving v1 rejects the local-only selector", () => {
    const withoutPlane =
      hostUsageSummaryRequestSchemaV10.safeParse(VALID_REQUEST);
    const withPlane = hostUsageSummaryRequestSchemaV10.safeParse({
      ...VALID_REQUEST,
      plane: "local-only",
    });

    expect(withoutPlane.success).toBe(true);
    expect(withPlane.success).toBe(false);
  });

  it("refuses a 2-to-1 downgrade when the request carries local-only plane", () => {
    const request = hostUsageSummaryRequestSchema.parse({
      ...VALID_REQUEST,
      plane: "local-only",
    });

    expect(hostUsageSummaryDowngradeV20ToV10.downgradeRequest(request)).toEqual(
      {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The local-only usage plane selector has no representation in host.usage.summary@1.0",
        },
      },
    );
  });

  it("downgrades a selector-free 2.0 request field-for-field without inventing a plane key", () => {
    const request = hostUsageSummaryRequestSchema.parse(VALID_REQUEST);
    const downgraded =
      hostUsageSummaryDowngradeV20ToV10.downgradeRequest(request);

    expect(downgraded).toEqual({ ok: true, value: request });
    if (!downgraded.ok) throw new Error("Expected selector-free downgrade");
    expect(Object.hasOwn(downgraded.value, "plane")).toBe(false);
    expect(downgraded.value).toEqual(request);
  });
});

const ENV_ID = "env_01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("host.usage.summary@3.0 owner scope", () => {
  it("accepts environment, none and null owners and rejects a malformed environment id", () => {
    const parse = (owner: unknown) =>
      hostUsageSummaryRequestSchemaV30.safeParse({ ...VALID_REQUEST, owner });

    expect(parse({ kind: "environment", environmentId: ENV_ID }).success).toBe(
      true,
    );
    expect(parse({ kind: "none" }).success).toBe(true);
    expect(parse(null).success).toBe(true);
    expect(
      parse({ kind: "environment", environmentId: "env_lowercase" }).success,
    ).toBe(false);
    expect(
      hostUsageSummaryRequestSchemaV30.safeParse(VALID_REQUEST).success,
    ).toBe(false);
  });

  it("upgrades an account-wide 2.0 request to owner none and a scoped one to owner null", () => {
    const upgrade = (request: Record<string, unknown>) =>
      hostUsageSummaryUpgradeV20ToV30.upgradeRequest(
        hostUsageSummaryRequestSchema.parse({ ...VALID_REQUEST, ...request }),
      ).owner;

    expect(upgrade({})).toEqual({ kind: "none" });
    expect(upgrade({ chatId: null })).toEqual({ kind: "none" });
    expect(upgrade({ epicId: "epic-1" })).toBeNull();
    expect(upgrade({ chatId: "chat-1" })).toBeNull();
  });

  it("refuses 3-to-2 and 3-to-1 downgrades of an environment owner and drops none and null", () => {
    const environment = hostUsageSummaryRequestSchemaV30.parse({
      ...VALID_REQUEST,
      owner: { kind: "environment", environmentId: ENV_ID },
    });
    for (const result of [
      hostUsageSummaryDowngradeV30ToV20.downgradeRequest(environment),
      hostUsageSummaryDowngradeV30ToV10.downgradeRequest(environment),
    ]) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe("DOWNGRADE_UNSUPPORTED");
    }

    for (const owner of [{ kind: "none" as const }, null]) {
      const request = hostUsageSummaryRequestSchemaV30.parse({
        ...VALID_REQUEST,
        owner,
      });
      for (const result of [
        hostUsageSummaryDowngradeV30ToV20.downgradeRequest(request),
        hostUsageSummaryDowngradeV30ToV10.downgradeRequest(request),
      ]) {
        expect(result).toEqual({ ok: true, value: VALID_REQUEST });
      }
    }
  });

  it("still refuses the local-only plane on a 3-to-1 downgrade", () => {
    const request = hostUsageSummaryRequestSchemaV30.parse({
      ...VALID_REQUEST,
      plane: "local-only",
      owner: null,
    });
    const result = hostUsageSummaryDowngradeV30ToV10.downgradeRequest(request);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("local-only usage plane selector");
  });
});

it("accepts My usage in 4.0 and refuses to narrow it on a 3.0 host", () => {
  const request = hostUsageSummaryRequestSchemaV40.parse({
    ...VALID_REQUEST,
    owner: { kind: "mine" },
  });
  expect(hostUsageSummaryRequestSchemaV30.safeParse(request).success).toBe(
    false,
  );
  expect(
    hostUsageSummaryDowngradeV40ToV30.downgradeRequest(request),
  ).toMatchObject({
    ok: false,
    error: { code: "DOWNGRADE_UNSUPPORTED" },
  });
});
