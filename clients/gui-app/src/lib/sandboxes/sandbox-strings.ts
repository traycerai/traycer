/**
 * The pickers, setup line, hover card and Settings › Sandboxes share these
 * sandbox strings.
 *
 * Amounts are millicredits; a credit is a dollar, so a price reads `$0.12`.
 */
import {
  OFFLINE_LABEL,
  type OfflineCause,
} from "@/lib/host/lease-unavailability";
import type {
  SandboxGrowth,
  SandboxLifecycleVerb,
  SandboxOperation,
  SandboxCreditSource,
  SandboxOs,
  SandboxPriceOffer,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_OUT_OF_CREDITS } from "@traycer-clients/shared/host-client/sandbox-control";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  guiHarnessIdToProviderId,
  providerDisplayName,
} from "@/lib/provider-ordering";
import {
  formatCredits,
  formatCreditsRequired,
  formatMemory,
} from "@/lib/sandboxes/sandbox-pricing";

export const WAITING_FOR_CAPACITY = "Waiting for room";

/**
 * A rest a wake fell back to because it failed: `Stopped after a failed
 * wake`, `Suspended after a failed wake`, `Released after a failed wake`.
 */
export function sandboxAfterFailedWake(rest: string): string {
  return `${rest} after a failed wake`;
}

/**
 * Whether a failure stopped a sandbox that was awake. Nobody tried a wake, and
 * the operation doesn't say whether it was a Suspend or a Stop, so its copy
 * says only that it stopped and names no one.
 */
export function sandboxStoppedFromAwakeByFailure(
  operation: SandboxOperation,
): boolean {
  return (
    operation.fromState === "awake" &&
    operation.state === "stopped" &&
    operation.outcomeCause === "failure"
  );
}

export const WINDOWS_SANDBOX_LIMITATION =
  "Windows sandboxes have no desktop or Computer Use.";

/** The control plane's code for a stop that the deletion of the sandbox's node caused. */
export const SANDBOX_NODE_DELETED_CODE = "node-deleted";

/** The control plane's code for a stop its provider's loss of the sandbox caused. */
const SANDBOX_PROVIDER_LOST_CODE = "provider-lost";

/** The verb of a stop nobody asked for, by either code. */
export const STOPPED_UNEXPECTEDLY_VERB = "Stopped unexpectedly";

/**
 * A stopped row its provider lost. It says only that it stopped: on some
 * paths the disk went with it, and nothing on the row tells those apart, so
 * it promises nothing about what Start brings back.
 */
export const PROVIDER_LOST_STOPPED_LINE = `${STOPPED_UNEXPECTEDLY_VERB}.`;

export const NODE_DELETED_STOPPED_LINE = `${PROVIDER_LOST_STOPPED_LINE} Start brings it back as it was last saved.`;

/**
 * Whether a code names a stop nobody asked for: the sandbox's node was
 * deleted, or its provider lost it.
 */
export function sandboxStoppedUnexpectedly(code: string | null): boolean {
  return (
    code === SANDBOX_NODE_DELETED_CODE || code === SANDBOX_PROVIDER_LOST_CODE
  );
}

/** A configuration as copy reads it: Personal, or a team by its name. */
export type SandboxConfigurationCopy =
  | { readonly kind: "personal" }
  | {
      readonly kind: "team";
      readonly teamName: string;
      readonly paysForOwn?: true;
    };

/** `Personal`, or the team's name. */
export function configurationLabel(
  configuration: SandboxConfigurationCopy,
): string {
  return configuration.kind === "personal"
    ? "Personal"
    : configuration.teamName;
}

/** `$0.12`: an amount of millicredits as dollars. */
export function formatSandboxDollars(mc: number): string {
  return `$${formatCredits(mc)}`;
}

/**
 * A cost: `$0.02`, or `under $0.01` below a cent, never a rounded `$0.00`.
 * Every amount the sandboxes UI says was spent goes through it.
 */
export function formatSandboxCost(mc: number): string {
  return mc < MC_PER_CENT ? UNDER_A_CENT : formatSandboxDollars(mc);
}

/** `$1.20`, rounded up: an amount the person is told to add. */
function formatSandboxDollarsRequired(mc: number): string {
  return `$${formatCreditsRequired(mc)}`;
}

/**
 * `$12.34`: a charge still to be taken, rounded up to the cent at every size,
 * so the figure shown is never below what is taken.
 */
export function formatSandboxChargeRoundedUp(mc: number): string {
  return `$${(Math.ceil(mc / MC_PER_CENT) / 100).toFixed(2)}`;
}

/** The Costs row with a frozen sandbox's storage, taken at the next top-up. */
export const SANDBOX_KEPT_FILES_LABEL = "Kept files";

/** `Kept files $1.23.`: the frozen tile's line between its cause and removal date. */
export function sandboxKeptFilesLine(mc: number): string {
  return `${SANDBOX_KEPT_FILES_LABEL} ${formatSandboxChargeRoundedUp(mc)}.`;
}

/** `Linux` / `Windows`. */
export function sandboxOsLabel(os: SandboxOs): string {
  return os === "windows" ? "Windows" : "Linux";
}

/** `2 vCPU · 4 GB`. */
export function sandboxShapeLabel(cpus: number, memoryMb: number): string {
  return `${cpus} vCPU · ${formatMemory(memoryMb)}`;
}

/**
 * `grows to 16 vCPU · 64 GB`; `null` for a fixed shape (`grows` `null`) or a
 * start already at what it grows to.
 */
export function sandboxGrowthLabel(
  cpus: number,
  memoryMb: number,
  grows: SandboxGrowth | null,
): string | null {
  return grows === null || (grows.cpus === cpus && grows.memoryMb === memoryMb)
    ? null
    : `grows to ${sandboxShapeLabel(grows.cpus, grows.memoryMb)}`;
}

/**
 * `2 vCPU · 4 GB, grows to 16 vCPU · 64 GB`, or the size alone where it does
 * not grow.
 */
export function sandboxSizeLabel(
  cpus: number,
  memoryMb: number,
  grows: SandboxGrowth | null,
): string {
  const start = sandboxShapeLabel(cpus, memoryMb);
  const growth = sandboxGrowthLabel(cpus, memoryMb, grows);
  return growth === null ? start : `${start}, ${growth}`;
}

/**
 * An awake price: `$0.20`, or for a size that grows (`offer`) its range from
 * the start to the most it can cost, `$0.14–$1.44`. A range whose ends read
 * the same is one price.
 */
export function awakePriceDollars(
  awakeMc: number,
  offer: SandboxPriceOffer | null,
): string {
  if (offer === null) return formatSandboxDollars(awakeMc);
  const start = formatSandboxDollars(offer.startAwakeMc);
  const ceiling = formatSandboxDollars(offer.ceilingAwakeMc);
  return start === ceiling ? ceiling : `${start}–${ceiling}`;
}

// ── The picker ────────────────────────────────────────────────────────────

/** The defining line, met once where a sandbox is first offered. */
export const SANDBOX_DEFINING_LINE =
  "a computer in the cloud, billed by the hour while awake";

/** The New group's header: `New sandbox · <defining line>`. */
export function sandboxDefiningLine(): string {
  return `New sandbox · ${SANDBOX_DEFINING_LINE}`;
}

export const YOURS_GROUP_LABEL = "Yours";
export const IN_THIS_TASK_LABEL = "In this task";
export const MANAGE_SANDBOXES_IN_SETTINGS = "Manage sandboxes in Settings";

/** `2 · 1 awake`: the collapsed header's count. */
export function sandboxesYouStartedCount(total: number, awake: number): string {
  return `${total} · ${awake} awake`;
}

/** `New Acme sandbox`. */
export function newSandboxRowLabel(
  configuration: SandboxConfigurationCopy,
): string {
  return `New ${configurationLabel(configuration)} sandbox`;
}

/**
 * The collapsed New group's header past two configurations:
 * `4 teams: e9-frozen-team, pool-e2e-fixture, testteam, traycerai`.
 */
export function collapsedConfigurationsLabel(
  configurations: readonly SandboxConfigurationCopy[],
): string {
  const teams = configurations.flatMap((configuration) =>
    configuration.kind === "team" ? [configuration.teamName] : [],
  );
  const teamsLabel = `${teams.length} ${teams.length === 1 ? "team" : "teams"}: ${teams.join(", ")}`;
  return teams.length === configurations.length
    ? teamsLabel
    : `Personal and ${teamsLabel}`;
}

/** The search field above a host list. */
export const SEARCH_HOSTS_PLACEHOLDER = "Search computers";

/** A computer row's status: it answers. */
export const COMPUTER_ACTIVE = "Active";

/**
 * A computer row's status while it does not answer:
 * `Offline since Tue 09:12 · picking it waits for it`. `since` is `null`
 * when it was never seen; `pickable` says the row can be picked.
 */
export function computerOfflineLine(
  cause: OfflineCause,
  since: string | null,
  pickable: boolean,
): string {
  let offline = OFFLINE_LABEL[cause];
  if (since !== null)
    offline +=
      cause === "unreached" ? ` · last seen ${since}` : ` since ${since}`;
  return pickable ? `${offline} · picking it waits for it` : offline;
}

/**
 * A computer row's sub-line, its known parts joined:
 * `windows-test-machine · Windows · Active`, `Linux · Active`.
 */
export function computerSubLine(parts: readonly (string | null)[]): string {
  return parts.filter((part) => part !== null).join(" · ");
}

/** The sub-line of a computer whose settings are not in Personal yet. */
export const LOCAL_SUB_LINE = "Local · runs its own settings, not Personal's";

/** The search found nothing of the viewer's. */
export function noHostMatchesLine(term: string): string {
  return `No host of yours matches "${term}".`;
}
export const NO_MATCH_ELSEWHERE_LINE =
  "Other members' and agent sandboxes are in Settings.";

// ── Money ─────────────────────────────────────────────────────────────────

/** A team's sandbox is paid from the team's credits whoever woke it, so every sentence names the team. */
export function teamPossessive(teamName: string): string {
  return `${teamName}'s`;
}

/** `uses your credits` / `uses Acme's credits`. */
export function usesCreditsClause(
  configuration: SandboxConfigurationCopy,
): string {
  return configuration.kind === "personal"
    ? "uses your credits"
    : `uses ${teamPossessive(configuration.teamName)} credits`;
}

/** A new sandbox is not paid by the account that was asked to; `null` is a team the app cannot name. */
export function payerUnconfirmedLine(
  asked: SandboxConfigurationCopy | null,
  payer: SandboxConfigurationCopy | null,
): string {
  if (asked?.kind === "personal") {
    const credits =
      payer === null ? "uses a team's credits" : usesCreditsClause(payer);
    return `Your account couldn't be confirmed as the payer. This sandbox ${credits}.`;
  }
  const team = asked === null ? "The team" : asked.teamName;
  const credits =
    payer === null ? "uses another team's credits" : usesCreditsClause(payer);
  return `${team} couldn't be confirmed as the payer. This sandbox ${credits}.`;
}

/** Beside a failed sandbox's Retry; `null` is a team the app cannot name. */
export function requestedSandboxPayerLine(
  credits: SandboxConfigurationCopy | null,
): string {
  const uses =
    credits === null ? "uses a team's credits" : usesCreditsClause(credits);
  return `This sandbox was already requested and ${uses}. Open the terminal again to start it.`;
}

/** Whose credits a Retry draws on; `null` is a team the app cannot name. */
export function retryPayerLine(
  credits: SandboxConfigurationCopy | null,
): string {
  return credits === null
    ? "Retry uses a team's credits."
    : `Retry ${usesCreditsClause(credits)}.`;
}

/**
 * The cost line: `$0.12 an hour while awake · uses Acme's credits`, or with
 * a size that grows, `$0.14–$1.44 an hour while awake · …`. `credits` is
 * whose pay; `null` where the app does not know, and the line then says none.
 */
export function costLine(
  priceMcPerHour: number,
  offer: SandboxPriceOffer | null,
  credits: SandboxConfigurationCopy | null,
): string {
  return withCreditsClause(
    `${awakePriceDollars(priceMcPerHour, offer)} an hour while awake`,
    credits,
  );
}

function withCreditsClause(
  price: string,
  credits: SandboxConfigurationCopy | null,
): string {
  return credits === null ? price : `${price} · ${usesCreditsClause(credits)}`;
}

export const UNPRICED_AWAKE_RATE = "Billed by the hour while awake";

/**
 * The cost line where this server prices no shape: what it costs is said
 * on the created sandbox's own row.
 */
export function unpricedCostLine(
  credits: SandboxConfigurationCopy | null,
): string {
  return withCreditsClause(UNPRICED_AWAKE_RATE, credits);
}

/** Under this, a rate or a cost reads `under $0.01`, never a rounded zero. */
const MC_PER_CENT = 10;
const UNDER_A_CENT = "under $0.01";

/** `$0.21 an hour`, or `under $0.01 an hour` for a rate below a cent. */
export function hourlyRate(mcPerHour: number): string {
  return mcPerHour > 0 && mcPerHour < MC_PER_CENT
    ? `${UNDER_A_CENT} an hour`
    : `${formatSandboxDollars(mcPerHour)} an hour`;
}

/**
 * A sandbox's rates: `$0.21 an hour while awake · under $0.01 an hour while
 * suspended or stopped`. The second figure is the higher of the two storage
 * rates, so the figure never understates either.
 */
export function awakeAndRestingRates(price: {
  readonly awakeMc: number;
  readonly suspendedMc: number;
  readonly stoppedMc: number;
}): string {
  return `${hourlyRate(price.awakeMc)} while awake · ${hourlyRate(Math.max(price.suspendedMc, price.stoppedMc))} while suspended or stopped`;
}

/**
 * An awake rate: `$0.21 an hour`, or a size that grows, `$0.14–$1.44 an
 * hour`.
 */
export function awakeHourlyRate(
  awakeMc: number,
  offer: SandboxPriceOffer | null,
): string {
  return offer === null
    ? hourlyRate(awakeMc)
    : `${awakePriceDollars(awakeMc, offer)} an hour`;
}

/** The chip's short price: `$0.12/h`. */
export function shortPriceLabel(priceMcPerHour: number): string {
  return `${formatSandboxDollars(priceMcPerHour)}/h`;
}

/** A short awake price: `$0.12/h`, or a size that grows, `$0.14–$1.44/h`. */
export function shortAwakePriceLabel(
  awakeMc: number,
  offer: SandboxPriceOffer | null,
): string {
  return `${awakePriceDollars(awakeMc, offer)}/h`;
}

/** The New row's head at a zero or short balance: `needs credits`. */
export const NEEDS_CREDITS = "needs credits";

/**
 * The funded New row's sub-line price: `$0.12 an hour while awake`, `from`
 * unless it is the one shape the catalogue prices exactly.
 */
export function fundedRowPrice(
  priceMcPerHour: number,
  offer: SandboxPriceOffer | null,
  exact: boolean,
): string {
  const price = `${awakePriceDollars(priceMcPerHour, offer)} an hour while awake`;
  return exact ? price : `from ${price}`;
}

/**
 * The New row's sub-line price at a zero or short balance: `from $0.12 an
 * hour`, or a size that grows, its range `$0.14–$1.44 an hour`.
 */
export function needsCreditsRow(
  priceMcPerHour: number,
  offer: SandboxPriceOffer | null,
): string {
  return offer === null
    ? `from ${formatSandboxDollars(priceMcPerHour)} an hour`
    : `${awakePriceDollars(priceMcPerHour, offer)} an hour`;
}

export const ADD_CREDITS_LINK = "Add credits ↗";

// Only a team's Admin can buy its credits, so anyone else reads these instead of
// being told to add credits. A wake refused by an older server, which does not say
// whose credits were short, keeps the add-credits sentence.

export function teamCreditsRanOutLine(teamName: string): string {
  return `${teamPossessive(teamName)} credits ran out.`;
}

export function teamSandboxOutOfCreditsLine(teamName: string): string {
  return `${SANDBOX_OUT_OF_CREDITS} ${teamPossessive(teamName)} bundle is out.`;
}

export function teamOutOfCreditsHeadline(teamName: string): string {
  return `Paused: ${teamName} is out of credits`;
}

export function onceTeamHasCreditsLine(teamName: string): string {
  return `This sandbox ran out of credits, which ended the turn. Once ${teamName} has credits again, send a message to pick up where it stopped.`;
}

export const TEAM_CREDITS_DONT_COVER_AN_HOUR =
  "The team's credits don't cover an hour of this sandbox.";

// ── Sandbox access ──────────────────────────────────────────────────────

/** The audience clause: the task has or may gain readers beyond the person. */
export function audienceClause(
  configuration: SandboxConfigurationCopy,
): string {
  return configuration.kind === "personal"
    ? "Agents and files in this task are visible to everyone in the task."
    : "Agents and files in this task are visible to everyone in the task, who may be outside the team.";
}

/**
 * The reach sentence. `host` is the other host's name, or `your hosts` where
 * the reader may not learn it ({@link REACH_UNNAMED_HOSTS}).
 */
export function reachSentence(host: string): string {
  return `Agents here cannot work with the agents on ${host}; the task still shares its files and agents.`;
}
export const REACH_UNNAMED_HOSTS = "your hosts";

/** The reach remedy on `This computer` in a task on a team host. */
export function reachRemedyLine(teamName: string): string {
  return `To work together, start this agent on a host in ${teamName}.`;
}

/**
 * Who else can use a team sandbox, and what their agent can read.
 * Payment stays on the price line, beside the standing cost.
 */
export function teamAccessClause(teamName: string): string {
  return `Everyone in ${teamName} can use it; another member's agent can read what yours can.`;
}

// ── Wake strings and resting ──────────────────────────────────────────────

export const WAKE_STRING_MEMORY = "Suspend keeps memory";
export const WAKE_STRING_DISK =
  "Suspend keeps the disk; processes restart on resume";

/**
 * The wake string for the catalogue's `suspendFidelity`: `memory` keeps
 * memory, every other class keeps the disk at most. `null` for a value this
 * build does not know, which shows no wake string.
 */
export function wakeString(suspendFidelity: string): string | null {
  switch (suspendFidelity) {
    case "memory":
      return WAKE_STRING_MEMORY;
    case "disk":
      return WAKE_STRING_DISK;
    default:
      return null;
  }
}

/** A clause that starts a line: `suspends after 10 idle min` → `Suspends after 10 idle min`. */
export function sentenceCase(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** `destroyed after 7 days suspended or stopped`, or `kept until you destroy it`. */
export function restingClause(
  destroyAfterRestingMinutes: number | null,
): string {
  // `0` is never, as the server spells it.
  return destroyAfterRestingMinutes === null || destroyAfterRestingMinutes === 0
    ? KEPT_UNTIL_YOU_DESTROY_IT
    : `destroyed after ${restingPeriodLabel(destroyAfterRestingMinutes)} suspended or stopped`;
}

/**
 * `Suspends after 10 idle min`: the idle half alone, for a row whose resting
 * policy says nothing about how long it is kept, as a withdrawn row's does
 * not. The two share this clause so they cannot drift apart.
 */
export function idleLine(idleMinutes: number): string {
  return sentenceCase(idleClause(idleMinutes));
}

/** `suspends after 10 idle min`, inside a line. */
export function idleClause(idleMinutes: number): string {
  return `suspends after ${idleMinutes} idle min`;
}

/** `removed when the setup build ends`: a setup build removes its sandbox when it ends, kept or not. */
export const SETUP_BUILD_REMOVAL_CLAUSE = "removed when the setup build ends";
export const SETUP_BUILD_REMOVAL_LINE = sentenceCase(
  SETUP_BUILD_REMOVAL_CLAUSE,
);

/** `7 days`, `12 hours`, `45 minutes`. */
export function restingPeriodLabel(minutes: number): string {
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

export const KEPT_UNTIL_YOU_DESTROY_IT = "kept until you destroy it";

// ── Chip ──────────────────────────────────────────────────────────────────

/**
 * The chip of a staged create: `New Acme sandbox · 2 vCPU · 4 GB · $0.12/h`,
 * or a size that grows, `New Acme sandbox · 2 vCPU · 4 GB, grows to 16 vCPU ·
 * 64 GB · $0.14–$1.44/h`. `priceIsFrom` reads the price as a lower bound
 * (`from $0.12/h`): the price is the region's smallest shape's, not an exact
 * catalogue price.
 */
export function stagedChipLabel(args: {
  readonly configuration: SandboxConfigurationCopy;
  readonly cpus: number;
  readonly memoryMb: number;
  readonly grows: SandboxGrowth | null;
  readonly priceMcPerHour: number | null;
  readonly offer: SandboxPriceOffer | null;
  readonly priceIsFrom: boolean;
}): string {
  const head = `${newSandboxRowLabel(args.configuration)} · ${sandboxSizeLabel(args.cpus, args.memoryMb, args.grows)}`;
  if (args.priceMcPerHour === null) return head;
  const price = shortAwakePriceLabel(args.priceMcPerHour, args.offer);
  return `${head} · ${args.priceIsFrom ? `from ${price}` : price}`;
}

/** A resting pick: `api-refactor · suspended, resumes on send`. */
export function suspendedPickLabel(name: string): string {
  return `${name} · suspended, resumes on send`;
}
export function stoppedPickLabel(name: string): string {
  return `${name} · stopped, starts on send`;
}
/** A resting pick once its wake is done: `api-refactor · awake`. */
export function awakePickLabel(name: string): string {
  return `${name} · awake`;
}

/** No provider here can create a sandbox: the New rows and the shape sheet. */
export const SANDBOXES_CANT_BE_CREATED =
  "New sandboxes aren't available right now.";

/** The sandbox catalogue read failed: the New rows and the Start a sandbox press. */
export const SANDBOX_SIZES_NOT_LOADED = "Sizes and regions couldn't be loaded.";

// ── Shape sheet ───────────────────────────────────────────────────────────

export const SHAPE_SHEET_NOTE =
  "Created when you start it or send a message. Remembered for your next sandbox.";
export const USE_THESE_SETTINGS = "Use these settings";
/** {@link WINDOWS_SANDBOX_LIMITATION}, under the switch that says Windows. */
export const NO_DESKTOP_ON_WINDOWS = "No desktop or Computer Use on Windows.";
export const DISK_SET_BY_SIZE = "Set by the size.";

/** `Between 10 and 200 GB.`: a disk outside what the provider offers. */
export function diskOutOfRangeLine(minGb: number, maxGb: number): string {
  return `Between ${minGb} and ${maxGb} GB.`;
}

/** Whose credits pay, as a value: `Your credits`, `Acme's credits`. */
export function paidFromLabel(
  credits: SandboxConfigurationCopy | null,
): string {
  if (credits === null) return TEAM_ACCOUNT_UNAVAILABLE;
  return credits.kind === "personal"
    ? "Your credits"
    : `${teamPossessive(credits.teamName)} credits`;
}

/** `$0.03`, or `under $0.01` where that would read `$0.00`. */
export function restingRateDollars(mcPerHour: number): string {
  const dollars = formatSandboxDollars(mcPerHour);
  return mcPerHour > 0 && dollars === formatSandboxDollars(0)
    ? UNDER_A_CENT
    : dollars;
}

// ── Refusals at send ──────────────────────────────────────────────────────

interface SandboxCreditLineOptions {
  readonly waking: boolean;
  readonly context: "sentence" | "clause";
}

/**
 * Short for an hour, Personal: `Not enough credits. $1.20 more starts …`.
 * `null` when the refusal named no amount: the line names none either.
 */
export function notEnoughCreditsLine(shortfallMc: number | null): string {
  return notEnoughCreditsText(shortfallMc, {
    waking: false,
    context: "sentence",
  });
}

/** A refusal without a named pot, built for its caller's sentence context. */
function notEnoughCreditsText(
  shortfallMc: number | null,
  options: SandboxCreditLineOptions,
): string {
  const { waking, context } = options;
  const opening =
    context === "sentence" ? "Not enough credits" : "not enough credits";
  if (shortfallMc === null) {
    return `${opening} to ${waking ? "wake" : "start"} this sandbox for an hour.`;
  }
  const action = waking ? "wakes it" : "starts this sandbox";
  return `${opening}. ${formatSandboxDollarsRequired(shortfallMc)} more ${action} for an hour.`;
}

/**
 * Short for an hour of a team's sandbox, which the team's credits pay;
 * `null` names no amount.
 */
export function teamCreditsShortLine(
  teamName: string,
  shortfallMc: number | null,
): string {
  const whose = teamPossessive(teamName);
  if (shortfallMc === null) {
    return `${whose} credits don't cover an hour of this sandbox.`;
  }
  const amount = formatSandboxDollarsRequired(shortfallMc);
  return `${whose} credits are short ${amount}. ${amount} more starts this sandbox for an hour.`;
}

function knownTeamName(
  configuration: SandboxConfigurationCopy | null,
): string | null {
  return configuration?.kind === "team" ? configuration.teamName : null;
}

/**
 * A spend refusal names the pot checked, with amounts rounded up for top-up.
 * Sentence/clause context is independent of whether this starts or wakes.
 * `configuration` is `null` where the app does not know whose sandbox it is:
 * nothing is then told as the person's own, neither their balance nor an
 * amount for them to add, and a team pot reads as no team configuration
 * known.
 */
export function sandboxCreditShortLine(
  configuration: SandboxConfigurationCopy | null,
  creditSource: SandboxCreditSource | null,
  shortfallMc: number | null,
  options: SandboxCreditLineOptions,
): string {
  if (configuration === null && creditSource !== "team") {
    return notEnoughCreditsText(null, options);
  }
  return potCreditShortLine(configuration, creditSource, shortfallMc, options);
}

function potCreditShortLine(
  configuration: SandboxConfigurationCopy | null,
  creditSource: SandboxCreditSource | null,
  shortfallMc: number | null,
  options: SandboxCreditLineOptions,
): string {
  const { waking, context } = options;
  if (creditSource === null || (!waking && creditSource === "personal")) {
    return notEnoughCreditsText(shortfallMc, options);
  }
  const allowance = creditSource === "team-allowance";
  const sentence = context === "sentence";
  const whose = sentence ? "Your" : "your";
  // The refusal names the pot; the configuration only supplies the team's
  // name. A refusal from a team pot with no team configuration known (the
  // directory had no row) still says it was the team's, never the person's.
  // A member's allowance is the member's own; the team's credits are the
  // team's, whoever woke the sandbox.
  const teamName = knownTeamName(configuration);
  let pot = `${whose} credits`;
  if (allowance) {
    pot =
      teamName === null
        ? `${whose} team allowance`
        : `${whose} ${teamName} allowance`;
  } else if (creditSource === "team") {
    pot =
      teamName === null
        ? `${whose} team's credits`
        : `${teamPossessive(teamName)} credits`;
  }
  if (shortfallMc === null) {
    if (!waking && allowance)
      return `${pot} is too short to start this sandbox for an hour.`;
    return `${pot} ${allowance ? "doesn't" : "don't"} cover an hour of this sandbox.`;
  }
  const action = waking ? "wakes it" : "starts this sandbox";
  const amount = formatSandboxDollarsRequired(shortfallMc);
  return `${pot} ${allowance ? "is" : "are"} short ${amount}. ${amount} more ${action} for an hour.`;
}

export const COULDNT_VERIFY_BALANCE = "Couldn't verify your balance.";
/** The credit check failed, so nothing is known of anyone's balance. */
export const COULDNT_CHECK_CREDITS =
  "Traycer couldn't check the credits. Try again in a moment.";

/** `EU Frankfurt doesn't offer 4 vCPU · 16 GB.` */
export function shapeNotOfferedLine(region: string, shape: string): string {
  return `${region.length === 0 ? "This region" : region} doesn't offer ${shape}.`;
}

export const SANDBOXES_UNAVAILABLE = "Sandboxes are unavailable right now.";

export const CHECKING_SANDBOX_MODELS = "Loading models…";

/** A Traycer model this sandbox's catalog does not list. */
export function modelNotOnSandboxLine(model: string): string {
  return `${model} doesn't run on this sandbox. Choose another Traycer model to run agents here.`;
}

/**
 * The sandbox's own Traycer Inference switch is off. A line that names the
 * sandbox passes its name; a composer on that sandbox passes `null`.
 */
export function traycerOffOnSandboxLine(name: string | null): string {
  return `Traycer Inference is off on ${name ?? "this sandbox"}.`;
}

export function sandboxAgentUnavailableLine(
  harnessId: GuiHarnessId | null,
  name: string | null,
): string {
  const provider =
    harnessId === null ? null : guiHarnessIdToProviderId(harnessId);
  const agent =
    provider === null
      ? (harnessId ?? "The selected agent")
      : providerDisplayName(provider);
  return `${agent} can't run on ${name ?? "this sandbox"}.`;
}

/**
 * The new sandbox is up but the send handed to it stopped short:
 * `review-box is ready, but nothing was sent.`
 */
export function readyButNotSentLine(name: string): string {
  return `${name} is ready, but nothing was sent.`;
}

export const RETRY = "Retry";
export const CHOOSE_ANOTHER_HOST = "Choose another host";
/**
 * Takes a stage off its composer, which goes back to the host its chip then
 * shows. `null`: that host has no name yet.
 */
export function stageFallbackHostLine(hostName: string | null): string {
  return hostName === null ? "Use another host" : `Use ${hostName}`;
}
export const CHOOSE_A_SMALLER_SHAPE = "Choose a smaller shape";
export const CHANGE_SHAPE_OR_REGION = "Change shape or region";
export const OPEN_TERMINAL_INSTEAD = "Open terminal instead";
export const OPEN_TERMINAL = "Open terminal";

// ── The setup line ────────────────────────────────────────────────────────

export const STARTING_SANDBOX = "Starting sandbox";
export const RESUMING_SANDBOX = "Resuming sandbox";
export const SANDBOX_AWAKE = "Sandbox awake";
export const SANDBOX_READY = "Sandbox ready";
/** The setup line names the sandbox; a row's button passes `null`. */
export function stoppingSandboxLine(name: string | null): string {
  return `Stopping${name === null ? "" : ` ${name}`} · pending`;
}
export function stoppedSandboxLine(
  name: string,
  savedInDrafts: boolean,
): string {
  return `Stopped ${name}. ${returnedSandboxMessageLine(savedInDrafts)}`;
}
/** A Stop on a task with no chat: its composer isn't on screen. */
export function stoppedAddBotLine(name: string): string {
  return `Stopped ${name}. Your message wasn't sent. It's in Add bot.`;
}
export function returnedSandboxMessageLine(savedInDrafts: boolean): string {
  return `Your message wasn't sent. ${savedInDrafts ? "It's saved in your drafts." : "It's back in the composer."}`;
}
/** A rest's state line, then where the message it gave back is. */
export function restedMessageLine(
  restingLine: string,
  savedInDrafts: boolean,
): string {
  return `${restingLine}. ${returnedSandboxMessageLine(savedInDrafts)}`;
}
/** A task with no chat, whose message waits in a composer that isn't on screen. */
export function restedTaskMessageLine(name: string, stopped: boolean): string {
  return `${name} is ${stopped ? "stopped" : "suspended"}. Your message wasn't sent. It's in Add bot.`;
}
export function couldntStopLine(name: string): string {
  return `Couldn't stop ${name}`;
}
/** The settled line's time to ready: `24 s`. */
export function readySecondsLabel(seconds: number): string {
  return `${seconds} s`;
}
export const STARTING_TAKING_LONGER =
  "Starting sandbox is taking longer than usual";
export const RESUMING_TAKING_LONGER =
  "Resuming sandbox is taking longer than usual";

export const STEP_CREATING = "Creating sandbox";
export const STEP_RESUMING = "Resuming";
export function stepApplyingSettings(configuration: string): string {
  return `Applying ${configuration}'s settings`;
}
export const STEP_DELIVERING = "Delivering your message";
export const STEP_OPENING_TERMINAL = "Opening your terminal";

function awakeChargeClause(
  configuration: SandboxConfigurationCopy,
  personal: "You" | "you",
): string {
  const payer =
    configuration.kind === "team"
      ? `${configuration.teamName} pays`
      : `${personal} pay`;
  return `${payer} while it is awake`;
}

export function sandboxAwakeChargeSentence(
  configuration: SandboxConfigurationCopy | null,
): string {
  return configuration === null
    ? "Charges apply while it is awake."
    : `${awakeChargeClause(configuration, "You")}.`;
}

/**
 * The taking-longer detail: `Last step: Starting sandbox, reported 3:50 ago · …`.
 * `awake` once the sandbox has woken: charges start then.
 * `messageWaits` is `false` for a start that only opens a terminal.
 */
export function takingLongerDetail(input: {
  readonly step: string;
  readonly age: string;
  readonly awake: boolean;
  readonly messageWaits: boolean;
  /** Whose credits pay; `null` where the app does not know. */
  readonly credits: SandboxConfigurationCopy | null;
}): string {
  const { step, age, awake, messageWaits, credits } = input;
  const waits = messageWaits ? " · your message waits" : "";
  const charges =
    credits === null
      ? "charges apply while it is awake"
      : awakeChargeClause(credits, "you");
  const billing = awake ? charges : "nothing is billed until it is awake";
  return `Last step: ${step}, reported ${age} ago${waits} · ${billing}`;
}

export const KEEP_WAITING = "Keep waiting";
export const CANCEL_AND_KEEP_THE_DRAFT = "Cancel and keep the draft";
export const CANCEL = "Cancel";
export const DONT_OPEN_TERMINAL = "Don’t open terminal";

export function couldntStartLine(name: string): string {
  return `Couldn't start ${name}`;
}
export function couldntResumeLine(name: string): string {
  return `Couldn't resume ${name}`;
}
export const MESSAGE_STILL_PENDING = "Your message is still pending.";
export const RETRY_CREATION = "Retry creation";
export const CANCEL_THE_MESSAGE = "Cancel the message";
export const COPY_SUPPORT_REFERENCE = "Copy support reference";
export const DETAILS = "Details";
export const START_NEW_WORK_ON_ANOTHER_HOST = "Start new work on another host";

const ROW_VERB_PENDING: Record<
  Exclude<SandboxLifecycleVerb, "stop"> | "destroy",
  string
> = {
  start: "Starting · pending",
  resume: "Resuming · pending",
  suspend: "Suspending · pending",
  destroy: "Destroying · pending",
};

export function sandboxVerbPendingLine(
  verb: SandboxLifecycleVerb | "destroy",
): string {
  if (verb === "stop") return stoppingSandboxLine(null);
  return ROW_VERB_PENDING[verb];
}

export function sandboxVerbFailureLine(
  verb: SandboxLifecycleVerb | "destroy",
  name: string,
): string {
  return verb === "stop" ? couldntStopLine(name) : `Couldn't ${verb} ${name}`;
}

export const RETRY_APPLYING = "Retry applying";
export const STOP = "Stop";

/** The settled line's idle rule, with the configured period. */
export function idleRuleLine(idleMinutes: number): string {
  return `After ${idleMinutes} minutes with no agent turn, command at work, forwarded port in use or browser tab on screen, this sandbox suspends. Closing this tab does not stop running work or immediately stop charges; storage is charged while it's suspended or stopped.`;
}

// ── Who: started, kept, paid ──────────────────────────────────────────────

export function startedByLine(name: string): string {
  return `Started by ${name}`;
}
export function keptByLine(name: string): string {
  return `Kept by ${name}`;
}
export function paidByLine(name: string): string {
  return `Paid by ${name}`;
}
/** A team pays for the sandbox, and the app cannot name it. */
export const TEAM_ACCOUNT_UNAVAILABLE = "Team account unavailable";

/** Who pays for a person's sandbox a team pays for: `Paid by Acme`. */
export function paidByTeamLine(teamName: string | null): string {
  return teamName === null ? TEAM_ACCOUNT_UNAVAILABLE : paidByLine(teamName);
}

/**
 * What is said of a person's own frozen sandbox that a team pays for. The
 * team's credits or the person's part of them can have run out, and the row
 * does not say which, so it names only who pays.
 */
export function teamPaysForIt(teamName: string): string {
  return `${teamName} pays for it`;
}

/** {@link teamPaysForIt} where nothing beside it says the sandbox is frozen. */
export function ownSandboxOutOfCreditsLine(teamName: string): string {
  return `${SANDBOX_OUT_OF_CREDITS} ${teamPaysForIt(teamName)}.`;
}

/** The person lost their place in the team that pays, so nothing starts it. */
export const TEAM_NO_LONGER_PAYS_CLAUSE = "The team no longer pays";
export const TEAM_NO_LONGER_PAYS = `${TEAM_NO_LONGER_PAYS_CLAUSE} for this sandbox. Change who pays to start it again.`;
export const CHANGE_WHO_PAYS = "Change who pays";
export const STOP_TO_CHANGE_WHO_PAYS = "Stop the sandbox to change who pays.";

/** What a change of payer does, naming both accounts; `null` is a team the app cannot name. */
export function changedPayerLine(
  from: SandboxConfigurationCopy | null,
  to: SandboxConfigurationCopy,
): string {
  const before =
    from === null ? "the team that paid until now" : accountName(from);
  return `From now on ${accountName(to)} pays for running time and storage. What was used so far stays on ${before}.`;
}

function accountName(account: SandboxConfigurationCopy): string {
  return account.kind === "personal" ? "your own account" : account.teamName;
}

/** The team and what it pays, as a value: `Acme, for running time and storage`. */
export function teamPaysValue(teamName: string | null): string {
  return teamName === null
    ? TEAM_ACCOUNT_UNAVAILABLE
    : `${teamName}, for running time and storage`;
}

// ── Agent sandboxes and Keep ──────────────────────────────────────────────

export const AGENT_SANDBOX = "Agent sandbox";
export const KEEP_THIS_SANDBOX = "Keep this sandbox";
export const GIVE_IT_ANOTHER_7_DAYS = "Give it another 7 days";

/** `Agent sandbox · created by Planner`. */
export function agentSandboxCreatedByLine(agent: string): string {
  return `${AGENT_SANDBOX} · created by ${agent}`;
}

/**
 * A failed agent's sandbox, which the server destroys once idle:
 * `destroys itself after 10 idle minutes · files on it are lost then`.
 */
export function burstIdleLine(idleMinutes: number): string {
  return `destroys itself after ${idleMinutes} idle minutes · files on it are lost then`;
}

/** A failed agent's sandbox, shorter: `destroys itself after 10 idle min`. */
export function burstIdleShortLine(idleMinutes: number): string {
  return `destroys itself after ${idleMinutes} idle min`;
}

export const FILES_NOT_RECOVERABLE =
  "Files on this sandbox cannot be recovered; published conversations stay readable.";

/** Keep's preview before it acts. */
export function keepPreviewLine(restingDays: number, date: string): string {
  return `If it stays suspended or stopped for ${restingDays} days starting now, it will be removed on ${date}.`;
}

export function alreadyDestroyedLine(name: string): string {
  return `${name} was already destroyed`;
}

// ── Hover card actions ────────────────────────────────────────────────────

export const FILES = "Files";
export const TASK_FILES = "Task files";

// ── Hover card ────────────────────────────────────────────────────────────

export const HOST_LABEL = "Host";
export const SESSIONS_UNKNOWN = "Sessions unknown · no report yet";

/** A team sandbox to a reader authorized only over the task. */
export function hoverTaskConfiguration(teamName: string | null): string {
  return `a sandbox of ${teamName ?? "a team"}`;
}

/** Other agents on this computer, named in one sentence. */
export function hoverAlsoInTask(names: string): string {
  return `Also in this task on it: ${names}`;
}

export function hoverMoreSessions(count: number): string {
  return `${count} more in other tasks`;
}

export function hoverAwakeMinutes(minutes: number): string {
  return `${minutes} min awake`;
}

/** A wake's accrual while it is under a cent: never a rounded `$0.00`. */
export const LESS_THAN_A_CENT_SO_FAR = "under $0.01 so far";

/** The sandbox list could not be read; the page and the drawer offer Retry. */
export const SANDBOX_LIST_FAILED = "Couldn't load your sandboxes.";

export function hoverTodayCost(mc: number): string {
  return `${formatSandboxCost(mc)} today`;
}

export function hoverSandboxIdentity(args: {
  readonly shape: string;
  readonly creator: string | null;
  /** The whole clause: `paid by you`. */
  readonly payer: string | null;
}): string {
  const parts = ["Sandbox", args.shape];
  if (args.creator !== null) parts.push(`started by ${args.creator}`);
  if (args.payer !== null) parts.push(args.payer);
  return parts.join(" · ");
}

export function hoverAgentIdentity(agent: string, payer: string): string {
  return `${AGENT_SANDBOX} · created by ${agent} for this task · ${payer}`;
}
