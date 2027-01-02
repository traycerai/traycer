import {
  CLOUD_UNAVAILABLE_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { sameOwner } from "@traycer/protocol/environment/directory";
import type {
  DiscoveryAction,
  MonthlyTotals,
} from "@traycer/protocol/environment/environment-operations";
import {
  discoveryListSchema,
  operationOutcomeSchema,
  spendSummarySchema,
} from "@traycer/protocol/environment/operation-codecs";
import { spendViewSchema } from "@traycer/protocol/environment/settings-codecs";
import type {
  EnvironmentName,
  JoinedEnvironment,
} from "@/components/environments/environment-view";
import { negotiated, scopedAuthn } from "@/hooks/environment/scoped-authn";
import type { SpendScope } from "./use-spend-scope";

export type LimitChange = Extract<DiscoveryAction, { kind: "setSpendLimit" }>;

export interface SpendProjection {
  home: EnvironmentName;
  totals: MonthlyTotals;
  peopleCount: number | null;
  canSetLimit: boolean;
  asleep: boolean;
}

const spendPath = (id: string) =>
  `api/environments/${encodeURIComponent(id)}/spend`;

function unavailable(): never {
  throw new Error(CLOUD_UNAVAILABLE_MESSAGE);
}

export function canReadAll(scope: SpendScope) {
  return (
    !scope.identity.actingEnvironmentId &&
    scope.owner.capabilities.includes("manageBilling") &&
    (scope.group.personal ||
      negotiated(scope.identity, "scoped.directory.discovery"))
  );
}

async function readJoined(
  cloud: EnvironmentCloud,
  scope: SpendScope,
  home: JoinedEnvironment,
): Promise<SpendProjection> {
  if (
    !home.capabilities.includes("readSpendSummary") ||
    !home.capabilities.includes("readSpendDetails")
  )
    unavailable();
  const view = await scopedAuthn(cloud, scope.identity, {
    method: "scoped.credit.usage",
    path: spendPath(home.id),
    schema: spendViewSchema,
  });
  if (
    view.target.environmentId !== home.id ||
    view.target.generation !== home.generation ||
    !sameOwner(view.target.owner, scope.owner.owner) ||
    !view.capabilities.includes("readSpendSummary") ||
    !view.capabilities.includes("readSpendDetails")
  )
    unavailable();
  return {
    home,
    totals: view.totals,
    peopleCount: null,
    canSetLimit:
      scope.policy &&
      home.capabilities.includes("setSpendLimit") &&
      view.capabilities.includes("setSpendLimit"),
    asleep: view.state === "asleep",
  };
}

async function readOutside(
  cloud: EnvironmentCloud,
  scope: SpendScope,
): Promise<SpendProjection[]> {
  const { group, identity } = scope;
  if (group.personal) return [];
  const outside = await scopedAuthn(cloud, identity, {
    method: "scoped.directory.discovery",
    path: `api/v3/teams/${encodeURIComponent(group.id)}/environments/discovery`,
    schema: discoveryListSchema,
  });
  const seen = new Set<string>();
  for (const row of outside) {
    if (
      seen.has(row.environmentId) ||
      !row.capabilities.includes("readSpendSummary")
    )
      unavailable();
    seen.add(row.environmentId);
  }
  return Promise.all(
    outside.map(async (row) => {
      const summary = await scopedAuthn(cloud, identity, {
        method: "scoped.credit.usage",
        path: spendPath(row.environmentId),
        schema: spendSummarySchema,
      });
      if (
        summary.environmentId !== row.environmentId ||
        !summary.capabilities.includes("readSpendSummary")
      )
        unavailable();
      return {
        home: {
          id: row.environmentId,
          name: summary.name,
          owner: group.name,
          ownerCount: null,
          isDefault: false,
        },
        peopleCount: summary.peopleCount,
        totals: summary.spend,
        asleep: false,
        canSetLimit:
          scope.policy &&
          row.capabilities.includes("setSpendLimit") &&
          summary.capabilities.includes("setSpendLimit"),
      };
    }),
  );
}

export async function readSpend(
  cloud: EnvironmentCloud,
  scope: SpendScope,
  all: boolean,
) {
  if (all && !canReadAll(scope)) unavailable();
  const outside = all ? await readOutside(cloud, scope) : [];
  const excluded = new Set(outside.map((row) => row.home.id));
  const homes = all
    ? scope.group.choices.filter((home) => !excluded.has(home.id))
    : [scope.selected ?? unavailable()];
  const joined = await Promise.all(
    homes.map((home) => readJoined(cloud, scope, home)),
  );
  const rows = [...joined, ...outside];
  if (!rows.length) unavailable();
  for (const { totals } of rows) {
    if (
      !Number.isFinite(new Date(totals.resetAtMs).getTime()) ||
      totals.monthUtc !== rows[0].totals.monthUtc ||
      (totals.countedFromUtc &&
        !totals.countedFromUtc.startsWith(totals.monthUtc + "-")) ||
      BigInt(totals.total) !==
        BigInt(totals.models) +
          BigInt(totals.storage) +
          BigInt(totals.sandboxes)
    )
      unavailable();
  }
  return rows;
}

export async function changeLimit(
  cloud: EnvironmentCloud,
  scope: SpendScope,
  payload: LimitChange,
) {
  if (!scope.policy) throw new Error(SETTINGS_REFUSED_MESSAGE);
  const result = await scopedAuthn(cloud, scope.identity, {
    method: "scoped.credit.policy",
    path: spendPath(payload.environmentId) + "/limit",
    payload,
    schema: operationOutcomeSchema,
  });
  if (result.operationId !== payload.operationId) unavailable();
  if (result.kind === "applied") {
    if (
      result.effectIds.length !== 1 ||
      result.effectIds[0] !== payload.environmentId
    )
      unavailable();
    return true;
  }
  if (
    result.kind === "pendingRecovery" ||
    result.kind === "pending" ||
    result.kind === "unknown"
  )
    unavailable();
  return false;
}
