import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  sandboxCreateTeams,
  teamCannotCoverAnHour,
} from "@/components/hosts/sandbox-create-model";
import { sandboxBalanceMc } from "@/lib/sandboxes/sandbox-balance";
import {
  stagePrice,
  type StagePrice,
  type StageSize,
} from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import {
  notEnoughCreditsLine,
  teamCreditsShortLine,
  audienceClause,
  costLine,
  reachSentence,
  shortAwakePriceLabel,
  teamAccessClause,
  unpricedCostLine,
  type SandboxConfigurationCopy,
} from "@/lib/sandboxes/sandbox-strings";

export * from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";

/**
 * Where a staged sandbox is created: Personal or one of the person's teams.
 * A configuration is fixed at create and never changes.
 */
export type StageConfiguration =
  | { readonly kind: "personal" }
  | {
      readonly kind: "team";
      readonly teamId: string;
      readonly teamName: string;
    };

/** The id a configuration is remembered under: `personal` or the team id. */
export function stageConfigurationKey(
  configuration: StageConfiguration,
): string {
  return configuration.kind === "personal" ? "personal" : configuration.teamId;
}

export function stageConfigurationCopy(
  configuration: StageConfiguration,
): SandboxConfigurationCopy {
  return configuration.kind === "personal"
    ? { kind: "personal" }
    : { kind: "team", teamName: configuration.teamName };
}

/** Personal, then each of the person's teams by name. */
export function stageConfigurations(
  user: AuthenticatedUser | null,
): readonly StageConfiguration[] {
  return [
    { kind: "personal" },
    ...sandboxCreateTeams(user).map((team): StageConfiguration => ({
      kind: "team",
      teamId: team.teamId,
      teamName: team.name,
    })),
  ];
}

export type TeamBalanceMc = (teamId: string) => number | null;

/**
 * The balance a create or wake in this configuration draws on: the personal
 * credits, or the team's own (its bundles pay for every wake of its
 * sandboxes). `null` while unknown.
 */
export function stageBalanceMc(
  user: AuthenticatedUser | null,
  configuration: StageConfiguration,
  teamBalanceMc: TeamBalanceMc,
): number | null {
  return configuration.kind === "personal"
    ? sandboxBalanceMc(user)
    : teamBalanceMc(configuration.teamId);
}

/**
 * The balance cannot cover even the quoted price or lower bound for an hour.
 * Unknown either side is not short; the server's gate stays the authority
 * at send.
 */
export function stageNeedsCredits(
  balanceMc: number | null,
  price: StagePrice | null,
): boolean {
  return teamCannotCoverAnHour(
    balanceMc,
    price === null ? null : price.awakeMcPerHour,
  );
}

/**
 * A size's awake price: `$0.14–$1.44/h`, `from` unless the catalogue prices
 * that size exactly; `null` when it has no price.
 */
export function stagePriceLabel(
  catalogue: SandboxCatalogue,
  size: StageSize,
): string | null {
  const price = stagePrice(catalogue, size);
  if (price === null) return null;
  const label = shortAwakePriceLabel(price.awakeMcPerHour, price.offer);
  return price.exact ? label : `from ${label}`;
}

/** Only an exact quote can establish how much credit would cover the hour. */
export function stageCreditShortfallMc(
  balanceMc: number | null,
  price: StagePrice | null,
): number | null {
  return balanceMc === null || price?.exact !== true
    ? null
    : Math.max(1, price.awakeMcPerHour - balanceMc);
}

export type StageAudience = "private" | "shared";

export interface StagePriceInput {
  readonly configuration: StageConfiguration;
  readonly price: StagePrice | null;
  readonly needsCredits: boolean;
  readonly shortfallMc: number | null;
}

export function priceClause(input: StagePriceInput): string {
  const copy = stageConfigurationCopy(input.configuration);
  if (input.needsCredits) {
    return copy.kind === "team"
      ? teamCreditsShortLine(copy.teamName, input.shortfallMc)
      : notEnoughCreditsLine(input.shortfallMc);
  }
  if (input.price === null) return unpricedCostLine(copy);
  const line = costLine(input.price.awakeMcPerHour, input.price.offer, copy);
  return input.price.exact ? line : `from ${line}`;
}

export interface ShapeSheetContext {
  readonly audience: StageAudience;
  readonly reachHost: string | null;
}

export function shapeDisclosures(
  configuration: StageConfiguration,
  context: ShapeSheetContext,
): string[] {
  const copy = stageConfigurationCopy(configuration);
  const lines: string[] = [];
  if (copy.kind === "team") lines.push(teamAccessClause(copy.teamName));
  if (context.audience === "shared") lines.push(audienceClause(copy));
  if (context.reachHost !== null) lines.push(reachSentence(context.reachHost));
  return lines;
}
