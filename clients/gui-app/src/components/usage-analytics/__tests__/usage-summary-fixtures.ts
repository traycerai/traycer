import type { HostSandboxUsageSummaryRequest } from "@traycer/protocol/host/usage-analytics/schemas";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import type { UsageAccount } from "@/components/settings/panels/use-usage-account";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

export type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
export type UsageSummaryRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type EnvironmentStatusResult = ResponseOfMethod<
  HostRpcRegistry,
  "environment.status"
>;
type SandboxSummaryResult = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type HostBucket = UsageSummaryResponse["summary"]["hostBuckets"][number];

const ZERO_PROVENANCE_SPLIT: UsageSummaryResponse["summary"]["totals"]["provenanceSplit"] =
  {
    providerReported: { costUsd: 0, factCount: 0, tokenCount: 0 },
    modelPriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
    unpriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
  };

export function hostBucket(hostId: string, knownCostUsd: number): HostBucket {
  return {
    hostId,
    factCount: 1,
    tokens: {
      uncachedInputTokens: 100,
      cacheReadInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
    },
    knownCostUsd,
    knownCacheSavingsUsd: 0,
    knownReasoningTokens: 0,
    costProvenance: "providerReported",
  };
}

export function response(input: {
  readonly servedBy: UsageSummaryResponse["servedBy"];
  readonly hostBuckets: readonly HostBucket[];
}): UsageSummaryResponse {
  return {
    servedBy: input.servedBy,
    summary: {
      window: {
        timezone: "UTC",
        windowDays: 30,
        startAtInclusive: Date.parse("2026-07-11T00:00:00Z"),
        endAtExclusive: Date.parse("2026-08-10T00:00:00Z"),
      },
      epicId: null,
      chatId: null,
      totals: {
        factCount: input.hostBuckets.length,
        tokens: {
          uncachedInputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 50,
        },
        knownCostUsd: input.hostBuckets.reduce(
          (sum, bucket) => sum + bucket.knownCostUsd,
          0,
        ),
        knownCacheSavingsUsd: 0,
        knownReasoningTokens: 0,
        costProvenance: "providerReported",
        provenanceSplit: ZERO_PROVENANCE_SPLIT,
      },
      buckets: [],
      chatBuckets: [],
      hostBuckets: [...input.hostBuckets],
      distinctEpicCount: 1,
      distinctChatCount: 1,
      outcomeBreakdown: {
        completed: 1,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: { measured: 1, partial: 0, absent: 0 },
      turnRows: null,
      turnRowsTruncated: false,
    },
    coverage: {
      pricedFactCount: 1,
      unpricedFactCount: 0,
      pricedTokenCount: 150,
      unpricedTokenCount: 0,
    },
  };
}

/**
 * A requester over a mock host whose `host.usage.summary` answers through
 * `respond`; every request it receives is recorded in `requests`. A host that
 * should answer `environment.status` passes its handler, else `null`; one
 * that should report sandbox charges passes `sandboxSummary`, else `null`.
 */
export function createUsageHostClient(
  respond: (
    request: UsageSummaryRequest,
  ) => UsageSummaryResponse | Promise<UsageSummaryResponse>,
  environmentStatus: (() => EnvironmentStatusResult) | null,
  sandboxSummary:
    | ((request: HostSandboxUsageSummaryRequest) => SandboxSummaryResult)
    | null,
): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly requests: UsageSummaryRequest[];
} {
  const requests: UsageSummaryRequest[] = [];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "host.usage.summary": (params) => {
          requests.push(params);
          return respond(params);
        },
        ...(environmentStatus === null
          ? {}
          : { "environment.status": environmentStatus }),
        ...(sandboxSummary === null
          ? {}
          : { "host.usage.sandboxSummary": sandboxSummary }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return { client: spine.createRequester(mockLocalHostEntry), requests };
}

export const PERSONAL_ID = "env_01ARZ3NDEKTSV4RRFFQ69G5FAV";
export const TEAM_ID = "env_01ARZ3NDEKTSV4RRFFQ69G5FAW";

export const ENVIRONMENTS: readonly EnvironmentDescriptor[] = [
  {
    environmentId: PERSONAL_ID,
    ownerKind: "user",
    ownerId: "user-1",
    roomId: "room-personal",
    label: "me",
  },
  {
    environmentId: TEAM_ID,
    ownerKind: "organization",
    ownerId: "team-1",
    roomId: "room-team",
    label: "acme",
  },
];

/** The Personal environment's account, as the panel is handed it. */
export const PERSONAL_ACCOUNT: UsageAccount = {
  kind: "personal",
  owner: { kind: "environment", environmentId: PERSONAL_ID },
  host: null,
  exportName: "Personal",
  note: null,
  problem: null,
};

export const TEAM_ACCOUNT: UsageAccount = {
  ...PERSONAL_ACCOUNT,
  kind: "team",
  owner: { kind: "environment", environmentId: TEAM_ID },
  exportName: "Team",
};

/** Only what is under no environment, which has no name to export. */
export const NO_ENVIRONMENT_ACCOUNT: UsageAccount = {
  ...PERSONAL_ACCOUNT,
  owner: { kind: "none" },
  exportName: null,
};
