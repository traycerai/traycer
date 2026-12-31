import { describe, expect, it } from "vitest";
import {
  hostUsageSummaryDowngradeV20ToV10,
  hostUsageSummaryDowngradeV30ToV10,
  hostUsageSummaryDowngradeV30ToV20,
  hostUsageSummaryUpgradeV20ToV30,
  hostUsageSummaryDowngradeV41ToV30,
  hostUsageSummaryDowngradeV41ToV20,
  hostUsageSummaryDowngradeV41ToV10,
  hostUsageSummaryUpgradeV40ToV41,
} from "@traycer/protocol/host/usage-analytics/contracts";
import {
  hostUsageSummaryRequestSchema,
  hostUsageSummaryRequestSchemaV10,
  hostUsageSummaryRequestSchemaV30,
  hostUsageSummaryRequestSchemaV40,
  hostUsageSummaryResponseSchemaV10,
  hostUsageSummaryResponseSchemaV41,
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
    hostUsageSummaryDowngradeV41ToV30.downgradeRequest(request),
  ).toMatchObject({
    ok: false,
    error: { code: "DOWNGRADE_UNSUPPORTED" },
  });
});

const TOKENS = {
  uncachedInputTokens: 1,
  cacheReadInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 1,
};

const CHAT_BUCKET = {
  chatId: "bot",
  epicId: "epic-1",
  factCount: 1,
  tokens: TOKENS,
  knownCostUsd: 0.02,
  knownCacheSavingsUsd: 0,
  knownReasoningTokens: 0,
  costProvenance: "providerReported",
};

const SPLIT_ENTRY = { costUsd: 0, factCount: 0, tokenCount: 0 };

const RESPONSE_WITHOUT_LINEAGE = {
  servedBy: "cloud",
  summary: {
    window: {
      timezone: "UTC",
      windowDays: 7,
      startAtInclusive: 0,
      endAtExclusive: 1,
    },
    epicId: "epic-1",
    chatId: null,
    totals: {
      factCount: 3,
      tokens: TOKENS,
      knownCostUsd: 0.06,
      knownCacheSavingsUsd: 0,
      knownReasoningTokens: 0,
      costProvenance: "providerReported",
      provenanceSplit: {
        providerReported: SPLIT_ENTRY,
        modelPriced: SPLIT_ENTRY,
        unpriced: SPLIT_ENTRY,
      },
    },
    buckets: [],
    chatBuckets: [
      CHAT_BUCKET,
      { ...CHAT_BUCKET, chatId: "thread" },
      { ...CHAT_BUCKET, chatId: "unplaced" },
    ],
    hostBuckets: [],
    distinctEpicCount: 1,
    distinctChatCount: 3,
    outcomeBreakdown: {
      completed: 3,
      stopped: 0,
      interrupted: 0,
      abnormal_exit: 0,
    },
    usageCompletenessBreakdown: { measured: 3, partial: 0, absent: 0 },
    turnRows: null,
    turnRowsTruncated: false,
    factsTruncated: false,
  },
  coverage: {
    pricedFactCount: 3,
    unpricedFactCount: 0,
    pricedTokenCount: 6,
    unpricedTokenCount: 0,
  },
};

const LINEAGES = [
  { kind: "bot", workerCount: 2 },
  { kind: "thread", botChatId: "bot", workerCount: 0 },
  { kind: "unknown" },
];

const RESPONSE_WITH_LINEAGE = {
  ...RESPONSE_WITHOUT_LINEAGE,
  summary: {
    ...RESPONSE_WITHOUT_LINEAGE.summary,
    chatBuckets: RESPONSE_WITHOUT_LINEAGE.summary.chatBuckets.map(
      (bucket, index) => ({ ...bucket, lineage: LINEAGES[index] }),
    ),
  },
};

describe("host.usage.summary@4.1 chat lineage", () => {
  it.each([
    ["3.0", hostUsageSummaryDowngradeV41ToV30],
    ["2.0", hostUsageSummaryDowngradeV41ToV20],
    ["1.0", hostUsageSummaryDowngradeV41ToV10],
  ])("removes only lineage on a downgrade to %s", (_version, downgrade) => {
    const response = hostUsageSummaryResponseSchemaV41.parse(
      RESPONSE_WITH_LINEAGE,
    );

    expect(downgrade.downgradeResponse(response)).toStrictEqual({
      ok: true,
      value: hostUsageSummaryResponseSchemaV41.parse(RESPONSE_WITHOUT_LINEAGE),
    });
  });

  it("reads a 4.0 answer as 4.1 without inventing lineage", () => {
    const upgraded = hostUsageSummaryUpgradeV40ToV41.upgradeResponse(
      hostUsageSummaryResponseSchemaV10.parse(RESPONSE_WITHOUT_LINEAGE),
    );

    expect(hostUsageSummaryResponseSchemaV41.parse(upgraded)).toStrictEqual(
      hostUsageSummaryResponseSchemaV10.parse(RESPONSE_WITHOUT_LINEAGE),
    );
  });

  it("drops lineage when a 4.0 reader parses a 4.1 answer", () => {
    expect(
      hostUsageSummaryResponseSchemaV10.parse(RESPONSE_WITH_LINEAGE),
    ).toStrictEqual(
      hostUsageSummaryResponseSchemaV10.parse(RESPONSE_WITHOUT_LINEAGE),
    );
  });
});
