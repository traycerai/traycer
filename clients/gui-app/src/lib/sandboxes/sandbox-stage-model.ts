import type {
  SandboxCatalogue,
  SandboxOs,
} from "@traycer/protocol/host/sandbox-control";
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
  awakeHourlyRate,
  notEnoughCreditsLine,
  teamCreditsShortLine,
  teamPossessive,
  audienceClause,
  costLine,
  moveClause,
  reachSentence,
  restingStorageClause,
  shortAwakePriceLabel,
  teamAccessClause,
  UNPRICED_AWAKE_RATE,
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

/** The audience the block speaks to: a task that has or may gain readers. */
export type StageAudience = "private" | "shared";

/** What the consequences block is composed from. */
export interface ConsequencesInput {
  readonly os?: SandboxOs;
  readonly configuration: StageConfiguration;
  readonly price: StagePrice | null;
  readonly needsCredits: boolean;
  /** Ongoing billing stays visible even when the balance needs replenishing. */
  readonly billingStarted: boolean;
  readonly shortfallMc?: number | null;
  /** The existing sandbox this action wakes. Its configuration pays. */
  readonly wakingName?: string | null;
  readonly audience: StageAudience;
  /**
   * A host of another configuration the task already holds, named, or
   * `your hosts` where the reader may not learn its name; `null` when the
   * task holds none.
   */
  readonly reachHost: string | null;
  /** The computer whose settings have not moved, or `null`. */
  readonly unmovedComputer: string | null;
}

export type ConsequenceClauseKind =
  | "price"
  | "audience"
  | "reach"
  | "team"
  | "resting-storage"
  | "move";

export interface ConsequenceClause {
  readonly kind: ConsequenceClauseKind;
  readonly text: string;
}

/** The price clause, never collapsed: a price is not a disclosure. */
export function priceClause(input: ConsequencesInput): ConsequenceClause {
  const copy = stageConfigurationCopy(input.configuration);
  if (input.wakingName && copy.kind === "team") {
    const payer =
      input.needsCredits && !input.billingStarted
        ? teamCreditsShortLine(copy.teamName, input.shortfallMc ?? null)
        : `Waking ${input.wakingName} uses ${teamPossessive(copy.teamName)} credits.`;
    const price = input.price;
    const rate =
      price === null
        ? UNPRICED_AWAKE_RATE
        : `${price.exact ? "" : "from "}${awakeHourlyRate(price.awakeMcPerHour, price.offer)} while awake`;
    return { kind: "price", text: `${payer} ${rate}.` };
  }
  if (input.needsCredits && !input.billingStarted) {
    return {
      kind: "price",
      text:
        copy.kind === "team"
          ? teamCreditsShortLine(copy.teamName, input.shortfallMc ?? null)
          : notEnoughCreditsLine(input.shortfallMc ?? null),
    };
  }
  if (input.price === null) {
    return { kind: "price", text: unpricedCostLine(copy) };
  }
  const line = costLine(input.price.awakeMcPerHour, input.price.offer, copy);
  return { kind: "price", text: input.price.exact ? line : `from ${line}` };
}

/**
 * Every clause the block shows in full, in order: the price
 * always, with its funding context; the audience when the task has or may
 * gain readers; the reach when it holds a host of another configuration;
 * team access and resting storage on a team; the move clause on an unmoved
 * computer.
 */
export function consequenceClauses(
  input: ConsequencesInput,
): readonly ConsequenceClause[] {
  const copy = stageConfigurationCopy(input.configuration);
  const clauses: ConsequenceClause[] = [priceClause(input)];
  if (input.audience === "shared") {
    clauses.push({ kind: "audience", text: audienceClause(copy) });
  }
  if (input.reachHost !== null) {
    clauses.push({ kind: "reach", text: reachSentence(input.reachHost) });
  }
  if (copy.kind === "team") {
    clauses.push(
      { kind: "team", text: teamAccessClause(copy.teamName) },
      { kind: "resting-storage", text: restingStorageClause() },
    );
  }
  if (input.unmovedComputer !== null) {
    clauses.push({ kind: "move", text: moveClause(input.unmovedComputer) });
  }
  return clauses;
}

/**
 * The context a full render is recorded under: the configuration, the
 * audience category and the wording version. An unchanged repeat of all
 * three collapses the block to its price.
 */
export function consequencesShownSubject(
  configuration: StageConfiguration,
  audience: StageAudience,
  wordingVersion: number,
): string {
  return [
    stageConfigurationKey(configuration),
    audience,
    String(wordingVersion),
  ].join("\u0000");
}
