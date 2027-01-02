import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";

export const USAGE_NO_ENVIRONMENT_OWNER: UsageOwnerScope = { kind: "none" };
export const USAGE_MY_OWNER: UsageOwnerScope = { kind: "mine" };

/** An owner as one string. An environment id is `env_` plus a ULID, so neither of the other kinds names one. */
export function usageOwnerValue(owner: UsageOwnerScope): string {
  return owner.kind === "environment" ? owner.environmentId : owner.kind;
}
