import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";

/** One entry of the dashboard's "Usage for" picker. */
export interface UsageOwnerOption {
  /** The Select value: the environment's id, or {@link USAGE_NO_ENVIRONMENT_VALUE}. */
  readonly value: string;
  readonly owner: UsageOwnerScope;
  readonly name: string;
  /**
   * What an exported image calls this owner: its kind, never a team's own
   * name, which a shared image would carry outside the team the way the
   * by-host section's export exclusion keeps machine names in.
   */
  readonly exportName: string;
}

/** An environment id is `env_` plus a ULID, so this value never names one. */
const USAGE_NO_ENVIRONMENT_VALUE = "none";

export const USAGE_NO_ENVIRONMENT_OWNER: UsageOwnerScope = { kind: "none" };
export const USAGE_MY_OWNER: UsageOwnerScope = { kind: "mine" };

/** Account-level usage and the caller's readable team scopes. Older hosts list personal sources individually. */
export function buildUsageOwnerOptions(
  environments: readonly EnvironmentDescriptor[],
  combinedPersonal: boolean,
): readonly UsageOwnerOption[] {
  return [
    ...(combinedPersonal
      ? [
          {
            value: "mine",
            owner: USAGE_MY_OWNER,
            name: "My usage",
            exportName: "My usage",
          },
        ]
      : []),
    ...environments
      .filter(
        (environment) => !combinedPersonal || environment.ownerKind !== "user",
      )
      .map((environment): UsageOwnerOption => ({
        value: environment.environmentId,
        owner: {
          kind: "environment",
          environmentId: environment.environmentId,
        },
        name: environment.ownerKind === "user" ? "Personal" : environment.label,
        exportName: environment.ownerKind === "user" ? "Personal" : "Team",
      })),
    ...(combinedPersonal
      ? []
      : [
          {
            value: USAGE_NO_ENVIRONMENT_VALUE,
            owner: USAGE_NO_ENVIRONMENT_OWNER,
            name: "No environment",
            exportName: "No environment",
          },
        ]),
  ];
}

export function usageOwnerValue(owner: UsageOwnerScope): string {
  return owner.kind === "environment" ? owner.environmentId : owner.kind;
}

/**
 * The owner the dashboard reads: the person's pick, else the default, each
 * only while the picker lists it, so the read never names an owner the
 * trigger cannot show (an account switch, or a team the person left). A
 * default outside the list reads "No environment". `null` while the default
 * is still resolving and nothing is picked: the reads wait.
 */
export function resolveUsageOwner(input: {
  readonly picked: UsageOwnerScope | null;
  readonly defaultOwner: UsageOwnerScope | null;
  readonly options: readonly UsageOwnerOption[];
}): UsageOwnerScope | null {
  const listed = (owner: UsageOwnerScope): boolean =>
    input.options.some((option) => option.value === usageOwnerValue(owner));
  if (input.picked !== null && listed(input.picked)) return input.picked;
  if (input.defaultOwner === null) return null;
  return listed(input.defaultOwner)
    ? input.defaultOwner
    : USAGE_NO_ENVIRONMENT_OWNER;
}
