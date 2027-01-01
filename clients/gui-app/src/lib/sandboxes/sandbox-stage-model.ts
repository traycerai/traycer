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
      /**
       * The team pays for a person's own sandbox. That person's part of the
       * team's credits can run out while the team still has some, so an empty
       * one is never told as the team's.
       */
      readonly paysForOwn?: true;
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
 * The balance a create in this configuration draws on: the team's own for a
 * team's sandbox (its bundles pay for every wake), the personal credits for
 * one the person pays. `null` while unknown, and for a person's sandbox a
 * team pays: what the member may spend there is the server's to say.
 */
export function stageBalanceMc(
  user: AuthenticatedUser | null,
  configuration: StageConfiguration,
  credits: StageConfiguration | null,
  teamBalanceMc: TeamBalanceMc,
): number | null {
  if (configuration.kind === "team") return teamBalanceMc(configuration.teamId);
  return credits?.kind === "personal" ? sandboxBalanceMc(user) : null;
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
  /** Whose credits pay; `null` where that is a team the app cannot name. */
  readonly credits: StageConfiguration | null;
  readonly price: StagePrice | null;
  readonly needsCredits: boolean;
  readonly shortfallMc: number | null;
}

export function priceClause(input: StagePriceInput): string {
  const copy =
    input.credits === null ? null : stageConfigurationCopy(input.credits);
  if (input.needsCredits) {
    return copy?.kind === "team"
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
