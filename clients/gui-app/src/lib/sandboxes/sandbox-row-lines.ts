import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
  sandboxRowStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  HostStatusAgentSession,
  HostStatusSessions,
} from "@traycer/protocol/host/status/contracts";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  sandboxSupportReference,
  type SandboxCost,
  type SandboxLifecycleVerb,
  type SandboxMember,
  type SandboxPod,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxCapacityWait,
  sandboxImageVerificationMessage,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { STAGE_DEFAULT_IDLE_MINUTES } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import { sandboxCapacityFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { resolvePlatformBaseUrl } from "@/lib/auth/platform-base-url";
import { isMobileApp } from "@/lib/mobile-app";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import {
  CANCEL,
  CHANGE_WHO_PAYS,
  CHOOSE_ANOTHER_HOST,
  RETRY,
  awakePriceDollars,
  costLine,
  hoverTodayCost,
  TEAM_NO_LONGER_PAYS_CLAUSE,
  teamPossessive,
  KEPT_UNTIL_YOU_DESTROY_IT,
  LESS_THAN_A_CENT_SO_FAR,
  burstIdleLine,
  formatSandboxDollars,
  SETUP_BUILD_REMOVAL_CLAUSE,
  SETUP_BUILD_REMOVAL_LINE,
  STOPPED_UNEXPECTEDLY_VERB,
  idleClause,
  restingClause,
  sandboxAfterFailedWake,
  sandboxStoppedFromAwakeByFailure,
  sandboxOsLabel,
  sandboxSizeLabel,
  sandboxStoppedUnexpectedly,
  sentenceCase,
  type SandboxConfigurationCopy,
  teamPaysForIt,
} from "@/lib/sandboxes/sandbox-strings";

/**
 * Settings › Sandboxes, as data: which rows one configuration lists, what each
 * row says, which actions it offers, and how the filter narrows the list. Free
 * of React so the page, the dialogs and the hover card read one table.
 */

/** The idle period a row with none, and a new sandbox, both start from. */
export const SANDBOX_DEFAULT_IDLE_MINUTES = STAGE_DEFAULT_IDLE_MINUTES;
/** The resting period a configuration's defaults start at: 7 days. */
export const SANDBOX_DEFAULT_RESTING_MINUTES = 7 * 24 * 60;
/** The disclosed idle floor: a shorter period is refused, never clamped. */
export const SANDBOX_MIN_IDLE_MINUTES = 2;

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
/** One cent in millicredits (a credit is a dollar, 1000 millicredits). */
const MC_PER_CENT = 10;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/**
 * The configuration a Sandboxes page lists: Personal, or one team with the
 * environment its rows carry (`null` until the team's environment id is read,
 * which lists nothing rather than guessing).
 */
export type SandboxPageConfiguration =
  | { readonly kind: "personal" }
  | {
      readonly kind: "team";
      readonly teamId: string;
      readonly teamName: string;
      readonly environmentId: string | null;
      /** As `StageConfiguration.paysForOwn`. */
      readonly paysForOwn?: true;
    };

/** What the page keeps a configuration's own view under. */
export function configurationKeyOf(
  configuration: SandboxPageConfiguration,
): string {
  return configuration.kind === "personal"
    ? "personal"
    : `team:${configuration.teamId}`;
}

/**
 * The Environment group's pick as this page's configuration: Personal, or the
 * team whose environment it names. Personal while that team is unresolved;
 * its list waits for the teams there.
 */
export function configurationForPick(
  configurations: readonly SandboxPageConfiguration[],
  pick: EnvironmentPick,
): SandboxPageConfiguration {
  const team =
    pick.kind === "team"
      ? configurations.find(
          (candidate) =>
            candidate.kind === "team" &&
            candidate.environmentId === pick.environmentId,
        )
      : undefined;
  return team ?? configurations[0];
}

export function configurationCopy(
  configuration: SandboxPageConfiguration,
): SandboxConfigurationCopy {
  return configuration.kind === "personal"
    ? { kind: "personal" }
    : { kind: "team", teamName: configuration.teamName };
}

/**
 * Whether a row belongs to the configuration. A team's rows carry its
 * environment id; Personal's are every other row, which needs every team's
 * environment id to tell apart (`teamEnvironmentIds` complete), so a team pod
 * (no creator) is never listed as the person's own while a team is unread.
 */
export function rowInConfiguration(
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration,
  teamEnvironmentIds: ReadonlySet<string>,
): boolean {
  if (configuration.kind === "team") {
    return (
      configuration.environmentId !== null &&
      summary.environmentId === configuration.environmentId
    );
  }
  if (summary.createdBy !== null) return false;
  return (
    summary.environmentId === null ||
    !teamEnvironmentIds.has(summary.environmentId)
  );
}

// ── Kind, public state, filter ──────────────────────────────────────────────

export type SandboxRowKind = "sandbox" | "agent" | "automation";

function sandboxRowKind(summary: SandboxSummary): SandboxRowKind {
  if (summary.kind === "automation") return "automation";
  return summary.burst ? "agent" : "sandbox";
}

/** The public states, without Destroyed: a destroyed row is not listed. */
export type SandboxPublicState =
  | "creating"
  | "awake"
  | "suspended"
  | "stopped"
  | "destroying"
  | "frozen"
  | "failed";

/**
 * The public state a row reads as. A move in flight reads as where it is
 * going. The Automations row's `released` is its rest.
 */
export function sandboxPublicState(
  summary: SandboxSummary,
): SandboxPublicState {
  if (summary.state === "destroying") return "destroying";
  if (summary.frozen) return "frozen";
  return PUBLIC_STATE[summary.state];
}

const PUBLIC_STATE: Record<HostSandboxState, SandboxPublicState> = {
  creating: "creating",
  awake: "awake",
  resuming: "awake",
  starting: "awake",
  suspending: "suspended",
  suspended: "suspended",
  released: "suspended",
  stopping: "stopped",
  stopped: "stopped",
  destroying: "destroying",
  destroyed: "stopped",
  failed: "failed",
};

/**
 * What the Sandboxes page means by awake: awake or on its way there, and not
 * waiting for a machine. Every other row is asleep.
 */
export function sandboxRowAwake(summary: SandboxSummary): boolean {
  return (
    sandboxPublicState(summary) === "awake" &&
    sandboxCapacityWait(summary) === null
  );
}

export type SandboxSegment = "all" | "awake" | "asleep";
export type SandboxKindFilter = "all" | SandboxRowKind;
export type SandboxStarterFilter = "anyone" | "you" | "agent" | "others";

export interface SandboxRowFilter {
  readonly segment: SandboxSegment;
  /** Only the awake rows whose host reports no session. */
  readonly nothingRunning: boolean;
  readonly kind: SandboxKindFilter;
  readonly startedBy: SandboxStarterFilter;
  readonly search: string;
}

export const SANDBOX_ROW_FILTER_NONE: SandboxRowFilter = {
  segment: "all",
  nothingRunning: false,
  kind: "all",
  startedBy: "anyone",
  search: "",
};

export const SANDBOX_KIND_FILTER_LABEL: Record<SandboxKindFilter, string> = {
  all: "All",
  sandbox: "Sandboxes",
  agent: "Agent sandboxes",
  automation: "Automations",
};

export const SANDBOX_STARTER_FILTER_LABEL: Record<
  SandboxStarterFilter,
  string
> = {
  anyone: "Anyone",
  you: "You",
  agent: "An agent",
  others: "Other members",
};

/** How many of the Filter button's groups are off their default: the badge. */
export function sandboxFilterCount(filter: SandboxRowFilter): number {
  return (
    (filter.kind === "all" ? 0 : 1) + (filter.startedBy === "anyone" ? 0 : 1)
  );
}

/** Who started the row, as the Started by filter reads it. */
function rowStarter(
  summary: SandboxSummary,
  viewerUserId: string | null,
): "you" | "agent" | "others" | null {
  if (summary.kind === "automation") return null;
  // A kept row is no longer burst, but an agent still started it.
  if (summary.burst || summary.createdByAgentId !== null) return "agent";
  if (summary.createdBy === null) return "you";
  return viewerUserId !== null && summary.createdBy.userId === viewerUserId
    ? "you"
    : "others";
}

/** A plain-text label as it renders: whitespace collapses. */
export function sandboxVisibleName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** A team pod's row in its team's list. */
export interface SandboxRowPod {
  /** The pod's label in the list, which every confirmation names. */
  readonly name: string;
  /** The viewer may stop, start and destroy it; the server still decides. */
  readonly lifecycle: boolean;
}

/** The name a Settings row shows: a team pod's label, else its own name. */
export function sandboxRowName(
  summary: SandboxSummary,
  pod: SandboxRowPod | null,
): string {
  return pod === null ? summary.displayName : pod.name;
}

interface PodLabelEntry {
  readonly row: SandboxSummary;
  /** The row's own name as it renders. */
  readonly name: string;
  readonly label: string;
  /** A pod whose slot the pod list names. */
  readonly numbered: boolean;
}

/**
 * Each team pod's label in its team's list, by sandbox id: `{name} (Pod n)`
 * from its slot in the environment's pod list, gaps kept, or its name alone
 * while the list does not name it. A label another row also reads as becomes
 * `{name} (Pod ending in {id ending})`, the ending lengthened until the
 * colliding ids differ, then ` (2)`… until no label in the whole list reads
 * as it. A numbered label keeps its number against an unnumbered pod, which
 * changes instead. Every other row keeps its own name.
 */
export function sandboxPodLabels(
  rows: readonly SandboxSummary[],
  pods: readonly SandboxPod[] | null,
): ReadonlyMap<string, string> {
  const entries = rows.map((row): PodLabelEntry => {
    const name = sandboxVisibleName(row.displayName);
    const slot =
      row.kind === "automation"
        ? pods?.find(
            ({ sandbox }) =>
              sandbox.id === row.id &&
              sandbox.environmentId === row.environmentId,
          )
        : undefined;
    return slot === undefined
      ? { row, name, label: name, numbered: false }
      : {
          row,
          name,
          label: `${name} (Pod ${slot.ordinal + 1})`,
          numbered: true,
        };
  });
  const reserved = new Set(entries.map(({ label }) => label));
  const labels = new Map<string, string>();
  for (const entry of entries) {
    if (entry.row.kind !== "automation") continue;
    const peers = entries.filter(
      (other) =>
        other.row.id !== entry.row.id &&
        (entry.numbered
          ? other.label === entry.label &&
            (other.row.kind !== "automation" || other.numbered)
          : other.label === entry.label ||
            (other.row.kind === "automation" && other.name === entry.label)),
    );
    if (peers.length === 0) {
      labels.set(entry.row.id, entry.label);
      continue;
    }
    const label = podEndingLabel(entry, peers, reserved);
    reserved.add(label);
    labels.set(entry.row.id, label);
  }
  return labels;
}

function podEndingLabel(
  entry: PodLabelEntry,
  peers: readonly PodLabelEntry[],
  reserved: ReadonlySet<string>,
): string {
  const { id } = entry.row;
  let length = 6;
  while (
    length < id.length &&
    peers.some((other) => other.row.id.endsWith(id.slice(-length)))
  )
    length += 1;
  const base = `${entry.name} (Pod ending in ${id.slice(-length)})`;
  let label = base;
  for (let copy = 2; reserved.has(label); copy += 1)
    label = `${base} (${copy})`;
  return label;
}

function rowInSegment(
  summary: SandboxSummary,
  nothingRunning: boolean,
  filter: SandboxRowFilter,
): boolean {
  if (filter.nothingRunning && !nothingRunning) return false;
  return (
    filter.segment === "all" ||
    sandboxRowAwake(summary) === (filter.segment === "awake")
  );
}

/** `nothingRunning` is the row's own report, which `summary` does not carry. */
export function sandboxRowMatches(
  summary: SandboxSummary,
  nothingRunning: boolean,
  filter: SandboxRowFilter,
  viewerUserId: string | null,
): boolean {
  if (filter.kind !== "all" && sandboxRowKind(summary) !== filter.kind) {
    return false;
  }
  if (!rowInSegment(summary, nothingRunning, filter)) return false;
  if (
    filter.startedBy !== "anyone" &&
    rowStarter(summary, viewerUserId) !== filter.startedBy
  ) {
    return false;
  }
  const automation = summary.kind === "automation";
  const search = automation
    ? sandboxVisibleName(filter.search)
    : filter.search.trim();
  const term = search.toLowerCase();
  if (term.length === 0) return true;
  // Personal automations have no preformatted team pod label.
  const name = automation
    ? sandboxVisibleName(summary.displayName)
    : summary.displayName;
  return (
    name.toLowerCase().includes(term) ||
    (summary.createdByTaskTitle?.toLowerCase().includes(term) ?? false) ||
    (summary.createdByTaskId?.toLowerCase().includes(term) ?? false)
  );
}

/** Awake first, then by last activity, newest first, with id breaking ties. */
export function sortSandboxRows(
  rows: readonly SandboxSummary[],
): readonly SandboxSummary[] {
  const activity = (row: SandboxSummary): number =>
    row.lastActivityAt ?? row.lastTransitionAt;
  return [...rows].sort((a, b) => {
    const awakeA = sandboxRowAwake(a) ? 0 : 1;
    const awakeB = sandboxRowAwake(b) ? 0 : 1;
    if (awakeA !== awakeB) return awakeA - awakeB;
    return activity(b) - activity(a) || a.id.localeCompare(b.id);
  });
}

/** A team may pay for every listed Mac, leaving the personal price inputs empty. */
export function sandboxesListPrice(
  listed: readonly SandboxSummary[],
  paidHere: readonly SandboxSummary[],
): string | null | undefined {
  if (listed.length > 0 && listed.every((row) => row.os === "macos"))
    return undefined;
  return sandboxesAwakePrice(paidHere);
}

/**
 * What the awake rows cost an hour together, from their starting sizes to the
 * most they can grow to. `from` where a row has no known price, and `null`
 * where none of them has one. Undefined means no hourly billing applies.
 */
export function sandboxesAwakePrice(
  rows: readonly SandboxSummary[],
): string | null | undefined {
  const hourly = rows.filter((row) => row.os !== "macos");
  const awake = hourly.filter(sandboxRowAwake);
  // An unknown hourly rate (null) still needs the billing explanation.
  if (hourly.length !== rows.length && awake.length === 0) return undefined;
  const prices = awake.flatMap((row) => row.priceMcPerHour ?? []);
  if (awake.length > 0 && prices.length === 0) return null;
  let startAwakeMc = 0;
  let ceilingAwakeMc = 0;
  for (const price of prices) {
    startAwakeMc += price.offer?.startAwakeMc ?? price.awakeMc;
    ceilingAwakeMc += price.offer?.ceilingAwakeMc ?? price.awakeMc;
  }
  const sum = awakePriceDollars(startAwakeMc, { startAwakeMc, ceilingAwakeMc });
  return prices.length < awake.length ? `from ${sum}` : sum;
}

// ── Who ─────────────────────────────────────────────────────────────────────

/**
 * `you`, or the member's name. Null when this viewer is not them and the
 * server sends no name: row copy leaves the person out rather than saying
 * `a member`.
 */
export function facingMemberName(
  member: SandboxMember,
  viewerUserId: string | null,
): string | null {
  if (viewerUserId !== null && member.userId === viewerUserId) return "you";
  return member.displayName;
}

/** `you`, the member's name, or `a member` when they have none to show. */
export function sandboxMemberName(
  member: SandboxMember,
  viewerUserId: string | null,
): string {
  return facingMemberName(member, viewerUserId) ?? "a member";
}

// ── The shape and cost line ─────────────────────────────────────────────────

/** `Linux · 2 vCPU · 4 GB`, or `Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB`. */
export function sandboxShapeLine(summary: SandboxSummary): string {
  const os = sandboxOsLabel(summary.os);
  return `${os} · ${sandboxSizeLabel(summary.cpus, summary.memoryMb, summary.grows ?? null)}`;
}

/**
 * What a sandbox is and costs: the shape, then the cost line. An agent sandbox
 * names the agent that created it and its task. A kept row is not burst and
 * still carries that task, in the same clause. A team row's cost line names
 * the team's credits whoever woke it last.
 */
export function sandboxShapeAndCostLine(
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration,
): string {
  if (summary.kind === "automation") {
    return automationsShapeLine(configuration, summary);
  }
  const creator = agentCreatorClause(summary);
  if (summary.os === "macos" || summary.priceMcPerHour === null) {
    return joinParts(sandboxShapeLine(summary), creator);
  }
  // A row describes the sandbox: a size that grows shows its range, never
  // the rate it is at right now.
  const offer = summary.priceMcPerHour.offer ?? null;
  // A burst creator replaces the funding clause. A kept row's task does not.
  const cost =
    summary.burst && creator !== null
      ? `${awakePriceDollars(summary.priceMcPerHour.awakeMc, offer)} an hour while awake`
      : costLine(
          summary.priceMcPerHour.awakeMc,
          offer,
          configurationCopy(configuration),
        );
  return joinParts(sandboxShapeLine(summary), cost, creator);
}

/**
 * `created by Planner for Sandbox setup` on an agent sandbox, and the same
 * clause on a kept row that still names its task. A kept row is not burst.
 * With a task and no agent name, the clause is `for <task>`.
 */
function agentCreatorClause(summary: SandboxSummary): string | null {
  const agent = summary.createdByAgentName;
  const task = summary.createdByTaskTitle;
  if (summary.burst) {
    if (agent === null) return null;
    return task === null
      ? `created by ${agent}`
      : `created by ${agent} for ${task}`;
  }
  if (task === null) return null;
  return agent === null ? `for ${task}` : `created by ${agent} for ${task}`;
}

const AUTOMATIONS_RUN_NO_AGENTS = "agents can't run here";

/**
 * What the configuration's Automations host is for, and what it costs. A
 * personal host costs nothing only while the server leaves it unpriced, which
 * it does only for a pod it does not meter.
 */
function automationsShapeLine(
  configuration: SandboxPageConfiguration,
  summary: SandboxSummary,
): string {
  if (configuration.kind === "team") {
    return `Runs ${configuration.teamName}'s long-running shells · ${AUTOMATIONS_RUN_NO_AGENTS} · uses ${configuration.teamName}'s shared credits, not a member's allowance`;
  }
  const purpose = `Runs your long-running shells · ${AUTOMATIONS_RUN_NO_AGENTS}`;
  const price = summary.priceMcPerHour;
  if (price === null) return `${purpose} · no charge`;
  return `${purpose} · ${costLine(price.awakeMc, price.offer ?? null, configurationCopy(configuration))}`;
}

const RELEASED_CLAUSE = "files kept · the next shell starts it";
/** The released row's line with the sandbox as its subject, for its chat. */
export function sandboxReleasedChatLine(name: string): string {
  return `${name} is ${hostSandboxStateWord("released").toLowerCase()} · ${RELEASED_CLAUSE}`;
}

/**
 * Whether the filter keeps the Automations row of a host not created yet:
 * it reads as released, by no one, named `Automations`.
 */
export function unstartedAutomationsMatches(filter: SandboxRowFilter): boolean {
  if (filter.segment === "awake" || filter.nothingRunning) return false;
  if (filter.kind !== "all" && filter.kind !== "automation") return false;
  if (filter.startedBy !== "anyone") return false;
  const term = filter.search.trim().toLowerCase();
  return term.length === 0 || "automations".includes(term);
}

// ── Times and periods ───────────────────────────────────────────────────────

/** Start of the UTC day `now` falls in: the billing day the header names. */
export function utcDayStart(now: number): number {
  return now - (now % MS_PER_DAY);
}

/** `1 h 20 min`, `24 min`, `0 min`. */
export function formatSandboxDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MS_PER_MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * `Nov 7, 2026` for a date announced as a UTC calendar day, read in UTC.
 *
 * An announced day is one day for everyone, so it cannot be read in the
 * reader's zone: midnight UTC shown locally is the day before for every
 * reader west of it, which would show a date the announcement never named and
 * a different date to two readers of the same notice. Its sibling
 * `formatSandboxDate` stays local, because every other date here is an
 * instant that happened rather than a day that was announced.
 */
export function formatSandboxUtcDay(at: number): string {
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The formats `toLocaleDateString` and `toLocaleTimeString` build on every
 * call, built once: a list formats every row's times on each render, and
 * building a format is most of that. They format in UTC a time already moved
 * by its own local offset (`localWallClock`), so it reads in whatever zone
 * the computer is in now.
 */
const SANDBOX_DATE_FORMATS = {
  day: new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }),
  time: new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }),
};

function localWallClock(at: number): number {
  return at - new Date(at).getTimezoneOffset() * 60_000;
}

/** `Oct 31`, `Oct 31 at 23:40` with a time. */
export function formatSandboxDate(at: number, withTime: boolean): string {
  const local = localWallClock(at);
  const day = SANDBOX_DATE_FORMATS.day.format(local);
  if (!withTime) return day;
  return `${day} at ${SANDBOX_DATE_FORMATS.time.format(local)}`;
}

/** `23:40`. */
export function formatSandboxTime(at: number): string {
  return SANDBOX_DATE_FORMATS.time.format(localWallClock(at));
}

/**
 * What a chat on a destroyed sandbox says: `e2e-sbx-win2 was destroyed by you
 * at 11:01.`, or the member's name for another member's destroy.
 */
export function sandboxDestroyedLine(
  ended: {
    readonly name: string;
    readonly at: number;
    readonly actor: SandboxMember | string;
  },
  viewerUserId: string | null,
): string {
  const who =
    typeof ended.actor === "string"
      ? ended.actor
      : facingMemberName(ended.actor, viewerUserId);
  const by = who === null ? "" : ` by ${who}`;
  return `${ended.name} was destroyed${by} at ${formatSandboxTime(ended.at)}.`;
}

/**
 * A report time, or `null` when it is unset: `null`, or `0`, which a read
 * that never answered carries and which would print as an age since 1970.
 */
export function sandboxReportedAt(at: number | null): number | null {
  return at === null || at <= 0 ? null : at;
}

/** `6 min ago`, `2 h ago`, `3 days ago`. */
export function formatSandboxAge(at: number, now: number): string {
  const ms = Math.max(0, now - at);
  if (ms < MS_PER_HOUR) return `${Math.floor(ms / MS_PER_MINUTE)} min ago`;
  if (ms < MS_PER_DAY) return `${Math.floor(ms / MS_PER_HOUR)} h ago`;
  const days = Math.floor(ms / MS_PER_DAY);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/**
 * Today's cost: `$0.16 today`, or while nothing has posted yet the accrual
 * of this wake, `$0.09 so far`, never a rounded zero: under a cent it reads
 * `Less than $0.01 so far`.
 */
export function sandboxTodayCost(
  summary: SandboxSummary,
  cost: SandboxCost | null,
  awakeTodayMs: number,
): string | null {
  if (summary.os === "macos") {
    return cost && cost.todayMillicredits > 0
      ? `${macAmount(cost.todayMillicredits)} today`
      : null;
  }
  if (cost !== null && cost.todayMillicredits >= MC_PER_CENT) {
    return `${formatSandboxDollars(cost.todayMillicredits)} today`;
  }
  if (cost !== null && cost.todayMillicredits > 0) {
    return LESS_THAN_A_CENT_SO_FAR;
  }
  if (!sandboxRowAwake(summary) || summary.priceMcPerHour === null) {
    return null;
  }
  const accrued = sandboxAccruedMc(
    summary,
    summary.priceMcPerHour.awakeMc,
    cost,
    awakeTodayMs,
  );
  if (accrued === null) return null;
  if (accrued < MC_PER_CENT) return LESS_THAN_A_CENT_SO_FAR;
  return `${formatSandboxDollars(accrued)} so far`;
}

/**
 * What an awake row has accrued today: a fixed shape's rate times its time
 * awake. A size that grows changes its rate as it grows, so its accrual is
 * the ledger's today (UTC day) amount; unknown until the ledger is read.
 */
function sandboxAccruedMc(
  summary: SandboxSummary,
  awakeMc: number,
  cost: SandboxCost | null,
  awakeTodayMs: number,
): number | null {
  if (summary.grows === undefined) {
    return (awakeMc * awakeTodayMs) / MS_PER_HOUR;
  }
  return cost === null ? null : cost.todayMillicredits;
}

function idleMinutesOf(summary: SandboxSummary): number {
  return summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES;
}

/**
 * Whose credits ran out: those of the person or the team that pays, whoever
 * woke it last; `null` names nobody. The out-of-credits badge sits beside the
 * state.
 */
export function sandboxFrozenCause(
  credits: SandboxConfigurationCopy | null,
): string {
  if (credits === null) return "The credits ran out.";
  if (credits.kind === "personal") {
    return "Your credits ran out.";
  }
  if (credits.paysForOwn) return `${teamPaysForIt(credits.teamName)}.`;
  return `${teamPossessive(credits.teamName)} credits ran out.`;
}

/** Never the person's own top-up for a team's sandbox: only the team's Admin may buy its credits. */
export function sandboxFrozenOffersAddCredits(
  configuration: SandboxPageConfiguration,
  teamBillingAdmin: boolean,
): boolean {
  return configuration.kind === "personal" || teamBillingAdmin;
}

/** The frozen clock's sentence; the frozen date governs even a `never` period. */
export function sandboxFrozenClock(frozenAt: number | null): string | null {
  if (frozenAt === null) return null;
  return sandboxRemovalLine(frozenDestroyAt(frozenAt));
}

function sandboxRemovalLine(at: number): string {
  return `Will be removed on ${formatSandboxDate(at, false)}`;
}

/**
 * Whether a withdrawal, not the resting policy, is what decides how long this
 * row is kept.
 *
 * A withdrawn row is ended by its own `destroyAt` where it has one and by its
 * announced date otherwise, and the server sends an unfrozen one no resting
 * deadline (a frozen row keeps the day-30 deadline that its `destroyAt` is;
 * see the exception below). So the resting policy is no longer a claim about
 * this row,
 * and a surface that states one says something the withdrawal contradicts —
 * `kept until you destroy it` above a notice giving the day it stops being
 * the worst of them.
 *
 * Two mechanisms keep that out, and which one covers a surface depends on
 * what the surface reads:
 *
 * - a surface that states a retention from the row's PERIOD asks this, because
 *   the period is still set on a withdrawn row and still reads as a promise:
 *   the resting and idle-policy clauses, the Resting detail row, and the
 *   Stop, Keep and resting-setting dialogs;
 * - a surface gated on `destroyAt` needs nothing, because the server holds a
 *   withdrawn row's resting deadline and sends none. The `Destroyed on`
 *   detail row is the one place that then states the withdrawal's own day
 *   instead, because a row that says when a sandbox ends has an answer for a
 *   withdrawn one and would otherwise go silent.
 *
 *   The exception is a FROZEN row, which keeps its day-30 deadline through a
 *   withdrawal — its own approved policy, decided ahead of the withdrawal in
 *   `destroyAtOf` — so a frozen withdrawn row carries BOTH, and a surface
 *   holding both must prefer `destroyAt`: it is the day the server acts on.
 *   `sandboxGiveAnotherLabel` is unaffected either way, since it excludes a
 *   frozen row for its own reasons.
 *
 * A surface that describes the POLICY rather than a row — a catalogue default,
 * a shape being picked — asks neither, because no row's withdrawal bears on
 * what a new sandbox would do.
 */
export function sandboxRetentionIsWithdrawn(summary: SandboxSummary): boolean {
  return summary.withdrawalEndsAt !== null;
}

/**
 * What ends a row's idle period, from what the server reports for it: a
 * failed agent's sandbox is destroyed once idle (`destroys`), a setup build
 * removes its own sandbox when the build ends, kept or not (`setup-build`),
 * and every other sandbox suspends (`suspends`), an agent's as an ordinary
 * one. Every surface that words an idle rule switches on this one answer.
 */
export type SandboxIdleKind = "destroys" | "setup-build" | "suspends";

export function sandboxIdleKind(
  summary: Pick<SandboxSummary, "burst" | "state" | "setupBuild">,
): SandboxIdleKind {
  if (summary.setupBuild === true) return "setup-build";
  if (summary.burst && summary.state === "failed") return "destroys";
  return "suspends";
}

/**
 * An agent's sandbox whose server does not say whether a setup build owns it
 * and gives it no resting period: only its idle rule is known, so nothing is
 * said about how long it is kept at rest.
 */
export function sandboxRestingUnreported(summary: SandboxSummary): boolean {
  return (
    summary.burst &&
    summary.setupBuild === undefined &&
    summary.destroyAfterRestingMinutes === null
  );
}

/** Keep is a person's claim on an agent's sandbox; a setup build's sandbox goes when its build ends. */
export function sandboxKeepOffered(summary: SandboxSummary): boolean {
  return summary.os !== "macos" && summary.burst && summary.setupBuild !== true;
}

/**
 * What this row does when it goes idle, and what decides how long it is then
 * kept, read only from what the server reports for it, as a clause inside a
 * line (`… · suspends after 10 idle min · destroyed after 7 days suspended or
 * stopped`):
 * - a failed agent's sandbox: `destroys itself after 10 idle minutes · files
 *   on it are lost then`;
 * - a setup build's sandbox, kept or not: `removed when the setup build ends`;
 * - a withdrawn row, and an agent's sandbox whose resting is unreported
 *   (`sandboxRestingUnreported`): the idle clause alone, `suspends after 10
 *   idle min`. A withdrawn row is kept until its own `destroyAt` if it has one
 *   and the announced date otherwise, never by its resting policy;
 * - any other row, an agent's included: `suspends after 10 idle min ·
 *   destroyed after 7 days suspended or stopped`.
 *
 * These readings are one decision about one row, so they are made here
 * rather than at each surface that draws them.
 */
function sandboxIdlePolicyClause(summary: SandboxSummary): string {
  const idleMinutes = idleMinutesOf(summary);
  switch (sandboxIdleKind(summary)) {
    case "destroys":
      return burstIdleLine(idleMinutes);
    case "setup-build":
      return SETUP_BUILD_REMOVAL_CLAUSE;
    case "suspends":
      if (
        sandboxRetentionIsWithdrawn(summary) ||
        sandboxRestingUnreported(summary)
      )
        return idleClause(idleMinutes);
      return `${idleClause(idleMinutes)} · ${restingClause(summary.destroyAfterRestingMinutes)}`;
  }
}

/**
 * The same rule where it starts a line (`Suspends after 10 idle min ·
 * destroyed after 7 days suspended or stopped`). A failed agent's sentence
 * keeps its own lowercase start.
 */
export function sandboxIdlePolicyLine(summary: SandboxSummary): string | null {
  if (summary.os === "macos") return null;
  const clause = sandboxIdlePolicyClause(summary);
  return sandboxIdleKind(summary) === "destroys"
    ? clause
    : sentenceCase(clause);
}

/**
 * How long a row at rest is kept, as a clause: `removed when the setup build
 * ends` for a setup build's, `Will be removed on Nov 1` once a date is set,
 * `kept until you destroy it` on a row that rests forever, else what
 * `pendingPeriod` says of a period whose date has not arrived yet. `null`
 * where nothing decides it: a failed row, which is not at rest; a withdrawn
 * row, whose retention the resting policy no longer decides
 * (`sandboxRetentionIsWithdrawn`); and a row whose resting is unreported.
 */
function restingRetentionClause(
  summary: SandboxSummary,
  pendingPeriod: (minutes: number) => string | null,
): string | null {
  if (summary.os === "macos" || summary.state === "failed") return null;
  if (sandboxIdleKind(summary) === "setup-build")
    return SETUP_BUILD_REMOVAL_CLAUSE;
  if (sandboxRetentionIsWithdrawn(summary)) return null;
  if (summary.destroyAt !== null) return sandboxRemovalLine(summary.destroyAt);
  if (sandboxRestingUnreported(summary)) return null;
  const period = summary.destroyAfterRestingMinutes;
  // `0` is never, as the server spells it.
  if (period === null || period === 0) return KEPT_UNTIL_YOU_DESTROY_IT;
  return pendingPeriod(period);
}

/**
 * An agent's sandbox at rest, which its idle rule no longer describes, on a
 * line of its own: the day it will be removed, else its resting rule
 * (`destroyed after 7 days suspended or stopped`, `kept until you destroy
 * it`). Setup builds describe removal through their idle policy line.
 */
export function sandboxRestingPolicyLine(
  summary: SandboxSummary,
): string | null {
  if (sandboxIdleKind(summary) === "setup-build") return null;
  return restingRetentionClause(summary, restingClause);
}

/**
 * The current wake's age within the UTC day, for a local cost estimate
 * before the ledger answers. The day's total duration comes from the cost view.
 */
export function sandboxAwakeTodayMs(
  summary: SandboxSummary,
  now: number,
): number {
  if (sandboxPublicState(summary) !== "awake") return 0;
  return Math.max(
    0,
    now - Math.max(summary.lastTransitionAt, utcDayStart(now)),
  );
}

function joinParts(...items: ReadonlyArray<string | null>): string {
  return items.filter((item): item is string => item !== null).join(" · ");
}

/** Cancellation uses the failure code so older clients also stop retrying. */
export function sandboxWakeCancelled(summary: SandboxSummary): boolean {
  return (
    summary.failureCode === SANDBOX_CAPACITY_WAIT_CANCELLED ||
    summary.operation?.outcomeDetail === SANDBOX_CAPACITY_WAIT_CANCELLED
  );
}

/**
 * A Start that failed and left the row stopped where it was. History reads
 * it as a failed wake whatever code the failure left, and so does the lead.
 */
function startFailedBackToStopped(summary: SandboxSummary): boolean {
  const operation = summary.operation;
  return (
    operation !== null &&
    operation.fromState === "stopped" &&
    operation.state === "stopped" &&
    operation.outcomeCause === "failure" &&
    !sandboxWakeCancelled(summary)
  );
}

/**
 * Who or what stopped the row: `Stopped by you`, `Stopped unexpectedly` for
 * a stop nobody asked for (its node deleted, or its provider lost it),
 * `Stopped after a failed wake` for a wake rolled back to stopped, else
 * `Stopped`.
 */
function stoppedLead(
  summary: SandboxSummary,
  viewerUserId: string | null,
): string {
  const word = hostSandboxStateWord(summary.state);
  const operation = summary.operation;
  if (startFailedBackToStopped(summary)) return sandboxAfterFailedWake(word);
  // The card keys on the failure code, so the row agrees without an operation.
  if (
    sandboxStoppedUnexpectedly(summary.failureCode) ||
    (operation?.state === "stopped" &&
      sandboxStoppedUnexpectedly(operation.outcomeDetail))
  )
    return STOPPED_UNEXPECTEDLY_VERB;
  if (
    operation === null ||
    operation.state !== "stopped" ||
    sandboxWakeCancelled(summary)
  )
    return word;
  if (sandboxStoppedFromAwakeByFailure(operation)) return word;
  if (operation.outcomeCause === "failure") return sandboxAfterFailedWake(word);
  if (operation.actor === null) return word;
  const who = facingMemberName(operation.actor, viewerUserId);
  if (who === null) return word;
  return `${word} by ${who}`;
}

/**
 * The chat's failed-create line. It keeps the name and the time; a failed
 * image verification names its cause after them.
 */
export function sandboxFailedChatLine(summary: SandboxSummary): string {
  const lead = `Couldn't start ${summary.displayName} at ${formatSandboxTime(summary.lastTransitionAt)}`;
  if (sandboxImageVerificationMessage(summary.failureCode) === null) {
    return failedLine(lead, summary.failureCode);
  }
  return joinParts(
    `${lead}. The sandbox image failed verification.`,
    sandboxSupportReference(summary.failureCode),
  );
}

export const SANDBOX_FAILED_TO_START = "Failed to start";

/** The known create failure category, with its support reference secondary. */
export function sandboxFailedToStart(failureCode: string | null): string {
  return failedLine(SANDBOX_FAILED_TO_START, failureCode);
}

/**
 * A failed row's line: the lead, the known reason and the support reference.
 * A failed image verification is its own sentence, which replaces the lead.
 */
function failedLine(lead: string, failureCode: string | null): string {
  const imageLine = sandboxImageVerificationMessage(failureCode);
  return joinParts(
    imageLine ?? lead,
    imageLine === null ? sandboxCreateFailureReason(failureCode) : null,
    sandboxSupportReference(failureCode),
  );
}

const CREATE_FAILURE_REASONS: ReadonlyMap<string, string> = new Map([
  ["boot-timeout", "The sandbox took too long to start."],
  ["wake-timeout", "The sandbox took too long to start."],
  ["wake-window-spent", "The sandbox took too long to start."],
  ["wake-prepare", "The sandbox couldn't finish setting up."],
  ["wake-complete", "The sandbox couldn't finish starting."],
  [
    "wake-complete:wake_cancelled",
    "The start was cancelled before it finished. Try creating the sandbox again.",
  ],
  ["wake-complete:generation_superseded", "A newer start replaced this one."],
  ["envelope-delivery", "The sandbox couldn't receive its settings."],
  ["chat-store-newer", "The sandbox needs an update to open its saved agents."],
  ["boot-token-mint", "The sandbox couldn't sign in to Traycer."],
  ["boot-token-delivery", "The sandbox couldn't sign in to Traycer."],
  ["grant_set_failed", "The sandbox couldn't get access to its settings."],
  [
    "environment_placement_failed",
    "The sandbox couldn't join the selected environment.",
  ],
  ["provider-unavailable", "Sandboxes aren't available right now."],
  ["provider-pending", "The sandbox service hasn't finished starting it."],
  ["create", "The sandbox service couldn't start it."],
  ["provider-error", "The sandbox service couldn't start it."],
]);

export function sandboxCreateFailureReason(
  failureCode: string | null,
): string | null {
  if (failureCode === null) return null;
  const stage = failureCode.split(":", 1)[0];
  return (
    sandboxCapacityFailureMessage(failureCode) ??
    CREATE_FAILURE_REASONS.get(failureCode) ??
    CREATE_FAILURE_REASONS.get(stage) ??
    null
  );
}

/**
 * What "Copy support reference" copies: `SBX-0412 · <sandbox id>`, the id
 * letting support find the row; the id alone with no reference.
 */
export function sandboxSupportReferenceLine(
  failureCode: string | null,
  sandboxId: string | null,
): string {
  return [sandboxSupportReference(failureCode), sandboxId]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

// ── Sessions ────────────────────────────────────────────────────────────────

/** How a host's list splits: agents (chat and terminal agents) and terminals. */
export interface SandboxSessionKinds {
  readonly agents: number;
  readonly terminals: number;
}

/**
 * What the host last reported about its running sessions: its list of
 * running agents and open terminals while live, the count of an old one, or
 * nothing. Never a zero without a report.
 */
export type SandboxSessionReport =
  | {
      readonly kind: "live";
      readonly count: number;
      readonly busy: boolean;
      readonly kinds: SandboxSessionKinds;
      /** Agents' background shells, which `sessions` leaves out; `null` when unknown. */
      readonly shells: number | null;
      readonly sessions: HostStatusSessions;
    }
  | { readonly kind: "stale"; readonly count: number; readonly at: number }
  | { readonly kind: "unknown" };

/**
 * `host.status`'s list split into agents and terminals; `null` from a host
 * that did not report one.
 */
export function sandboxSessionKinds(
  sessions: HostStatusSessions | null,
): SandboxSessionKinds | null {
  return sessions === null
    ? null
    : { agents: sessions.agents.length, terminals: sessions.terminals.length };
}

function countNoun(count: number, noun: string): string {
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
}

function sessionKindNames(kinds: SandboxSessionKinds): string[] {
  const names: string[] = [];
  if (kinds.agents > 0) names.push(countNoun(kinds.agents, "agent"));
  if (kinds.terminals > 0) names.push(countNoun(kinds.terminals, "terminal"));
  return names;
}

/** The live list's split in words: `1 agent`, `2 terminals`. */
export function sandboxSessionKindNames(
  report: SandboxSessionReport,
): readonly string[] {
  return report.kind === "live" ? sessionKindNames(report.kinds) : [];
}

/**
 * An agent's name in the list: its own, `Terminal agent` for a terminal agent
 * not renamed, `null` for a chat whose name the host does not send.
 */
export function sandboxAgentSessionName(
  agent: HostStatusAgentSession,
): string | null {
  if (agent.name !== null) return agent.name;
  return agent.kind === "terminal-agent" ? "Terminal agent" : null;
}

/** One running agent or open terminal beside the sessions line. */
export interface SandboxSessionPill {
  readonly key: string;
  /** Its name; `Agent` or `Terminal` for one the host sends no name for. */
  readonly label: string;
  /** An agent mid-turn now. */
  readonly working: boolean;
}

/**
 * The live list as pills, agents first: each session by its name, and one
 * in another member's task, whose name the host does not send, by its kind
 * alone. None without a live list.
 */
export function sandboxSessionPills(
  report: SandboxSessionReport,
): readonly SandboxSessionPill[] {
  return report.kind === "live" ? hostSessionPills(report.sessions) : [];
}

/** A host's sessions as pills, agents first, each by its name or its kind. */
export function hostSessionPills(
  sessions: HostStatusSessions,
): readonly SandboxSessionPill[] {
  return [
    ...sessions.agents.map((agent) => ({
      key: `agent:${agent.sessionId}`,
      label: sandboxAgentSessionName(agent) ?? "Agent",
      working: agent.working,
    })),
    ...sessions.terminals.map((terminal) => ({
      key: `terminal:${terminal.sessionId}`,
      label: terminal.name ?? "Terminal",
      working: false,
    })),
  ];
}

/**
 * The hover card's host-wide activity under the idle line: `1 agent and
 * 1 terminal on it`. `null` with nothing on it or no list, since the card
 * says nothing it does not know.
 */
export function sandboxHostActivityLine(
  kinds: SandboxSessionKinds | null,
): string | null {
  const names = kinds === null ? [] : sessionKindNames(kinds);
  return names.length === 0 ? null : `${names.join(" and ")} on it`;
}

/** What an awake sandbox's live report says runs on it. */
export function sandboxLiveSessionsLine(count: number): string {
  return count === 0
    ? "Nothing running"
    : `${countNoun(count, "session")} running`;
}

const SESSIONS_UNKNOWN = "Sessions unknown · no report yet";

export function sandboxSessionsLine(
  report: SandboxSessionReport,
  now: number,
): string {
  switch (report.kind) {
    case "live":
      return report.count === 1
        ? "1 session running"
        : `${report.count} sessions running`;
    case "stale": {
      const at = sandboxReportedAt(report.at);
      return at === null
        ? SESSIONS_UNKNOWN
        : `Sessions as of ${formatSandboxAge(at, now)}`;
    }
    case "unknown":
      return SESSIONS_UNKNOWN;
  }
}

// ── What a row says ─────────────────────────────────────────────────────────

/** The line under a row's name: whose sandbox it is, and what for. */
export interface SandboxRowPurpose {
  /** Who started it, on a team; `null` where nobody is named. */
  readonly starter: string | null;
  readonly purpose: string | null;
}

export function automationsRowPurpose(
  configuration: SandboxPageConfiguration,
): SandboxRowPurpose {
  return {
    starter: null,
    purpose:
      configuration.kind === "team"
        ? "Built in, for the team's long-running shells"
        : "Built in, for your long-running shells",
  };
}

export function sandboxRowPurpose(
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration,
  viewerUserId: string | null,
): SandboxRowPurpose {
  if (summary.kind === "automation")
    return automationsRowPurpose(configuration);
  const task = summary.createdByTaskTitle;
  if (configuration.kind === "team") {
    return { starter: rowStarterName(summary, viewerUserId), purpose: task };
  }
  const agent = summary.createdByAgentName;
  return {
    starter: null,
    purpose: task ?? (agent === null ? null : `Created by ${agent}`),
  };
}

function rowStarterName(
  summary: SandboxSummary,
  viewerUserId: string | null,
): string | null {
  switch (rowStarter(summary, viewerUserId)) {
    case "you":
      return "You";
    case "agent":
      return summary.createdByAgentName ?? "An agent";
    case "others":
      return summary.createdBy?.displayName ?? null;
    case null:
      return null;
  }
}

export interface SandboxRowCost {
  readonly figure: string;
  /** The figure is a rate for each hour awake, not an amount spent. */
  readonly hourly: boolean;
}

const NO_COST: SandboxRowCost = { figure: "—", hourly: false };

/** What an awake row costs an hour, and what one at rest has cost today. */
export function sandboxRowCost(
  summary: SandboxSummary,
  credits: SandboxPageConfiguration | null,
  cost: SandboxCost | null,
): SandboxRowCost {
  // A paid window is not a capture receipt. The Mac rate belongs with its deadline.
  if (summary.os === "macos") return NO_COST;
  const price = summary.priceMcPerHour;
  // Only a personal Automations host the server does not meter is unpriced
  // because it is free.
  if (
    price === null &&
    summary.kind === "automation" &&
    credits?.kind === "personal"
  ) {
    return { figure: "Free", hourly: false };
  }
  if (sandboxRowAwake(summary)) {
    return price === null
      ? NO_COST
      : {
          figure: awakePriceDollars(price.awakeMc, price.offer ?? null),
          hourly: true,
        };
  }
  const today = cost?.todayMillicredits ?? 0;
  return today > 0 ? { figure: hoverTodayCost(today), hourly: false } : NO_COST;
}

export interface SandboxRowLine {
  readonly text: string;
  readonly tone: "plain" | "warning" | "destructive";
}

function plain(text: string): SandboxRowLine {
  return { text, tone: "plain" };
}

function warning(text: string): SandboxRowLine {
  return { text, tone: "warning" };
}

function destructive(text: string): SandboxRowLine {
  return { text, tone: "destructive" };
}

export interface SandboxRowStatus {
  readonly dot: "awake" | "moving" | "resting" | "warning" | "failed";
  /** What it is doing, or what is wrong with it. */
  readonly state: SandboxRowLine;
  /** What happens to it next, or a failure's support reference. */
  readonly next: SandboxRowLine | null;
  /** Announces a state line that answers what the person did; else `null`. */
  readonly role: "status" | "alert" | null;
}

export const SANDBOX_DESTROYING = "Destroying…";

const PENDING_ACTION = {
  suspend: "Suspending…",
  resume: "Resuming…",
  start: "Starting…",
  stop: "Stopping…",
  destroy: SANDBOX_DESTROYING,
  retry: "Retrying…",
  "retry-applying": "Applying…",
  "repair-setup": "Repairing…",
  "cancel-wait": "Cancelling…",
};

export type SandboxRowPendingAction = keyof typeof PENDING_ACTION;

/** Where the person's last action on a row stands, until its state says it. */
export type SandboxRowOutcome =
  | { readonly kind: "pending"; readonly action: SandboxRowPendingAction }
  | {
      readonly kind: "failed";
      readonly verb: SandboxLifecycleVerb | "destroy";
      readonly reference: string;
      /** Why, in a sentence; `null` where the app has no words for it. */
      readonly reason: string | null;
    }
  /** The wait for a machine goes on. */
  | { readonly kind: "cancel-failed" }
  /** Its settings were applied again, and failed again. */
  | { readonly kind: "applying-failed" }
  /** Automations did not start again. */
  | { readonly kind: "retry-failed"; readonly reason: string }
  /** A Destroy that left it as it is. */
  | { readonly kind: "destroy-skipped"; readonly reason: string };

interface MacRowEvidence {
  readonly listFailed?: boolean;
  readonly cost?: SandboxCost | null;
}

export interface SandboxRowStatusInput extends MacRowEvidence {
  readonly summary: SandboxSummary;
  /** `null` where the row's own state says it all. */
  readonly outcome: SandboxRowOutcome | null;
  readonly sessions: SandboxSessionReport;
  /** Awake, and its host does not answer. */
  readonly unreachable: boolean;
  /** A resumed host has not answered for this wake yet. */
  readonly resumePending: boolean;
  /** How many of its settings reached it; `null` unless some did not. */
  readonly setupFailed: {
    readonly applied: number;
    readonly total: number;
  } | null;
  /** Whose credits pay for it; `null` while that is not known. */
  readonly credits: SandboxPageConfiguration | null;
  /** The person is no longer in the team that pays for it. */
  readonly payerLost: boolean;
  readonly viewerUserId: string | null;
  readonly now: number;
}

/**
 * A row's two status lines and its dot. The person's own action comes first,
 * then what is wrong, then what the sandbox is doing.
 */
export function sandboxRowStatus(
  input: SandboxRowStatusInput,
): SandboxRowStatus {
  const { outcome } = input;
  const own = rowOwnStatus(input);
  if (outcome === null) return own;
  switch (outcome.kind) {
    case "pending":
      return {
        ...own,
        dot: "moving",
        state: plain(PENDING_ACTION[outcome.action]),
        role: "status",
      };
    case "failed":
      return {
        ...own,
        state: destructive(`Couldn't ${outcome.verb}`),
        next: plain(outcome.reference),
        role: "alert",
      };
    case "cancel-failed":
      return {
        ...own,
        state: destructive("Couldn't cancel the wait"),
        role: "alert",
      };
    case "applying-failed":
      return { ...own, role: "alert" };
    case "retry-failed":
      return { ...own, next: plain(outcome.reason), role: "alert" };
    case "destroy-skipped":
      return {
        ...own,
        next: plain(`Skipped · ${outcome.reason}`),
        role: "status",
      };
  }
}

function rowOwnStatus(input: SandboxRowStatusInput): SandboxRowStatus {
  const { summary } = input;
  if (sandboxCapacityWait(summary) !== null) {
    const verb = summary.state === "starting" ? "Starts" : "Resumes";
    return {
      dot: "moving",
      state: plain("Waiting for a machine"),
      next: plain(`${verb} when one is free`),
      role: "status",
    };
  }
  const next = rowNextLine(input);
  if (sandboxPayerChangeDue(summary, input.payerLost)) {
    return {
      dot: "warning",
      state: plain(restingWord(input)),
      next,
      role: null,
    };
  }
  if (sandboxPublicState(summary) === "frozen") {
    return {
      dot: "warning",
      state: warning(HOST_FROZEN_WORD),
      next,
      role: null,
    };
  }
  if (summary.updating || sandboxStateMoving(summary.state)) {
    return movingStatus(sandboxRowStateWord(summary), next);
  }
  if (summary.state === "failed") {
    const reference = sandboxSupportReference(summary.failureCode);
    return {
      dot: "failed",
      state: destructive(SANDBOX_FAILED_TO_START),
      next: reference === null ? null : plain(reference),
      role: null,
    };
  }
  if (summary.state === "awake") return awakeStatus(input, next);
  return {
    dot: "resting",
    state: plain(restingWord(input)),
    next,
    role: null,
  };
}

function restingWord(input: SandboxRowStatusInput): string {
  const { summary } = input;
  return summary.state === "stopped"
    ? stoppedLead(summary, input.viewerUserId)
    : hostSandboxStateWord(summary.state);
}

function movingStatus(
  word: string,
  next: SandboxRowLine | null,
): SandboxRowStatus {
  return { dot: "moving", state: plain(`${word}…`), next, role: null };
}

function awakeStatus(
  input: SandboxRowStatusInput,
  next: SandboxRowLine | null,
): SandboxRowStatus {
  const { summary, sessions, setupFailed } = input;
  const awake = {
    dot: "awake",
    state: plain(hostSandboxStateWord("awake")),
    next,
    role: null,
  } as const;
  const automations = summary.kind === "automation";
  if (input.unreachable && !automations) {
    const contact = sandboxReportedAt(summary.lastActivityAt);
    return {
      dot: "warning",
      state: warning("Can't connect"),
      next:
        contact === null
          ? null
          : plain(`Last contact ${formatSandboxAge(contact, input.now)}`),
      role: null,
    };
  }
  if (setupFailed !== null) {
    return {
      dot: "failed",
      state: destructive("Setup failed"),
      next: plain(
        joinParts(
          setupFailed.total === 0
            ? null
            : `${setupFailed.applied} of ${setupFailed.total} settings applied`,
          sandboxSupportReference(summary.failureCode) ?? "SBX-0520",
        ),
      ),
      role: null,
    };
  }
  if (automations) return awake;
  if (input.resumePending) {
    return movingStatus(hostSandboxStateWord("resuming"), next);
  }
  if (sessions.kind !== "live") return awake;
  return {
    ...awake,
    state: plain(sandboxLiveSessionsLine(sessions.count)),
  };
}

const NEXT_SHELL_STARTS_IT = "The next shell starts it";

const macDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
const macTime = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function macAmount(mc: number): string {
  const amount = (mc / 1000).toFixed(mc > 0 && mc < MC_PER_CENT ? 3 : 2);
  return isMobileApp() ? `${amount} credits` : `$${amount}`;
}

type KnownMacCost = Exclude<
  SandboxSummary["macCost"],
  undefined | { state: "uncertain" }
>;

function currentMacCost(
  summary: SandboxSummary,
  now: number,
): KnownMacCost | null {
  const { macCost, booking } = summary;
  if (
    !macCost ||
    macCost.state === "uncertain" ||
    summary.state === "destroyed" ||
    summary.state === "destroying"
  )
    return null;
  if (
    booking &&
    (booking.sandboxId !== summary.id || booking.region !== summary.region)
  )
    return null;
  if (macCost.state === "kept") {
    if (
      summary.state !== "stopped" ||
      now >= macCost.keptUntilMs ||
      (summary.destroyAt !== null &&
        summary.destroyAt !== macCost.keptUntilMs) ||
      (booking && booking.status !== "ended")
    )
      return null;
    return macCost;
  }
  return validPaidTime(macCost, booking, now) ? macCost : null;
}

function validPaidTime(
  cost: Exclude<KnownMacCost, { state: "kept" }>,
  booking: SandboxSummary["booking"],
  now: number,
): boolean {
  if (
    now >= cost.paidUntilMs ||
    cost.workCutoffAtMs >= cost.paidUntilMs ||
    cost.state !== (now >= cost.workCutoffAtMs ? "ending" : "covered")
  )
    return false;
  return (
    !booking ||
    (booking.paidUntil === cost.paidUntilMs &&
      booking.workCutoffAt === cost.workCutoffAtMs &&
      (booking.status === "active" ||
        (booking.status === "ending" && cost.state === "ending")))
  );
}

function sameMacCost(
  cost: KnownMacCost,
  other: SandboxCost["macCost"],
): boolean {
  if (cost.state === "kept")
    return (
      other?.state === "kept" &&
      other.keptUntilMs === cost.keptUntilMs &&
      other.diskHourlyMc === cost.diskHourlyMc
    );
  return (
    other?.state === cost.state &&
    other.paidUntilMs === cost.paidUntilMs &&
    other.workCutoffAtMs === cost.workCutoffAtMs
  );
}

/** The host list and personal ledger refresh separately. A disagreement leaves the deadline unknown. */
function matchingMacCost(
  summary: SandboxSummary,
  now: number,
  evidence: MacRowEvidence | null,
): KnownMacCost | null {
  if (evidence?.listFailed) return null;
  const ledger = evidence?.cost;
  const cost = currentMacCost(summary, now);
  if (!ledger || !cost) return cost;
  return ledger.state === summary.state && sameMacCost(cost, ledger.macCost)
    ? cost
    : null;
}

export function macCostLine(
  summary: SandboxSummary,
  now: number,
  evidence: MacRowEvidence,
): string | null {
  const cost = matchingMacCost(summary, now, evidence);
  if (!cost) return null;
  if (cost.state === "kept")
    return `Booking ended · Disk kept until ${macDay.format(cost.keptUntilMs)} · ${macAmount(cost.diskHourlyMc)}/h`;
  const end = `${macDay.format(cost.paidUntilMs)}, ${macTime.format(cost.paidUntilMs)}`;
  if (cost.state === "ending" && summary.state === "stopped")
    return `Work has stopped. Paid until ${end}.`;
  const renewal =
    cost.state === "covered" && summary.booking?.autoRenew ? " · renews" : "";
  return `Booked until ${end}${renewal}`;
}

export function macStartEligible(
  summary: SandboxSummary,
  now: number,
  evidence: MacRowEvidence | null,
): boolean {
  const { booking } = summary;
  return (
    summary.state === "stopped" &&
    !summary.frozen &&
    !summary.updating &&
    !summary.failureCode &&
    summary.guestConfigured !== false &&
    booking?.status === "active" &&
    booking.operation?.status !== "pending" &&
    !booking.operation?.cleanupPending &&
    matchingMacCost(summary, now, evidence)?.state === "covered"
  );
}

/** A Start control can stay mounted past the cutoff between list clock ticks. */
export function canDispatchSandboxStart(
  summary: SandboxSummary,
  evidence: MacRowEvidence | null,
): boolean {
  return (
    summary.os !== "macos" || macStartEligible(summary, Date.now(), evidence)
  );
}

/** Its idle rule while it is up or moving, and what ends it once it rests. */
function rowNextLine(input: SandboxRowStatusInput): SandboxRowLine | null {
  const { summary, now } = input;
  if (summary.state === "destroying") return null;
  if (sandboxPayerChangeDue(summary, input.payerLost))
    return warning(TEAM_NO_LONGER_PAYS_CLAUSE);
  if (summary.os === "macos") {
    const line = macCostLine(summary, now, input);
    return line === null ? null : plain(line);
  }
  if (summary.frozen) return frozenNextLine(input);
  if (summary.withdrawalEndsAt !== null && summary.destroyAt === null) {
    return plain(withdrawnLine(summary.withdrawalEndsAt));
  }
  if (summary.state === "awake" || sandboxStateMoving(summary.state)) {
    return plain(rowIdleRule(summary));
  }
  if (summary.kind === "automation") return plain(NEXT_SHELL_STARTS_IT);
  if (summary.destroyAt !== null && sandboxIdleKind(summary) === "suspends") {
    const line = removedLine(summary.destroyAt, now);
    return sandboxGiveAnotherLabel(summary, now) === null
      ? plain(line)
      : warning(line);
  }
  const kept = restingRetentionClause(summary, () => null);
  return kept === null ? null : plain(sentenceCase(kept));
}

/**
 * Whether a resting sandbox waits for its owner to change who pays: the team
 * that did no longer does, so no wake can start it. An awake one keeps its own
 * words until it is asleep, where the change is allowed.
 */
export function sandboxPayerChangeDue(
  summary: SandboxSummary,
  payerLost: boolean,
): boolean {
  return payerLost && sandboxPayerChangeable(summary.state);
}

/**
 * The word beside the state of a frozen sandbox, `null` for one that is not: it
 * is out of credits, unless its team stopped paying, which is said instead.
 */
export function sandboxFrozenWord(
  sandbox: {
    readonly state: HostSandboxState | null;
    readonly frozen: boolean;
  },
  payerLost: boolean,
): string | null {
  if (!sandbox.frozen) return null;
  return payerLost &&
    (sandbox.state === null || sandboxPayerChangeable(sandbox.state))
    ? TEAM_NO_LONGER_PAYS_CLAUSE
    : HOST_FROZEN_WORD;
}

/** Who pays changes only while the sandbox is asleep, so no run is split. */
export function sandboxPayerChangeable(state: HostSandboxState): boolean {
  return state === "suspended" || state === "stopped";
}

/** A row a team pays for says so; any other, when it is removed. */
function frozenNextLine(input: SandboxRowStatusInput): SandboxRowLine | null {
  const { summary, credits } = input;
  if (credits?.kind === "team") {
    return plain(
      credits.paysForOwn
        ? teamPaysForIt(credits.teamName)
        : `${teamPossessive(credits.teamName)} credits ran out`,
    );
  }
  if (summary.frozenAt !== null) {
    return plain(removedLine(frozenDestroyAt(summary.frozenAt), input.now));
  }
  return summary.withdrawalEndsAt === null
    ? null
    : plain(withdrawnLine(summary.withdrawalEndsAt));
}

function rowIdleRule(summary: SandboxSummary): string {
  const idle = `${formatSandboxDuration(idleMinutesOf(summary) * MS_PER_MINUTE)} idle`;
  if (summary.kind === "automation") return `Stops after ${idle}`;
  return sandboxIdleKind(summary) === "setup-build"
    ? SETUP_BUILD_REMOVAL_LINE
    : `Suspends after ${idle}`;
}

function removedLine(at: number, now: number): string {
  return `Removed ${sandboxRemovalDay(at, now)}`;
}

/** `tomorrow`, or `on Jan 20`. */
export function sandboxRemovalDay(at: number, now: number): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return new Date(at).toDateString() === tomorrow.toDateString()
    ? "tomorrow"
    : `on ${formatSandboxDate(at, false)}`;
}

function withdrawnLine(endsAt: number): string {
  return `Removed on ${formatSandboxUtcDay(endsAt)}`;
}

const MOVING_STATES: ReadonlySet<HostSandboxState> = new Set([
  "creating",
  "suspending",
  "resuming",
  "stopping",
  "starting",
  "destroying",
]);

/** Between two states a sandbox rests in, awake being one. */
export function sandboxStateMoving(state: HostSandboxState): boolean {
  return MOVING_STATES.has(state);
}

/** Whether a sandbox is awake, or was a moment ago: sessions can be on it. */
export function sandboxStateAwake(state: HostSandboxState): boolean {
  return state === "awake" || state === "suspending" || state === "stopping";
}

// ── Actions ─────────────────────────────────────────────────────────────────

export type SandboxRowAction =
  | "suspend"
  | "resume"
  | "start"
  | "stop"
  | "keep"
  | "retry"
  | "retry-applying"
  | "repair-setup"
  | "add-credits"
  | "change-payer"
  | "open-tab"
  | "open-terminal"
  | "rename"
  | "idle-settings"
  | "destroy";

export interface SandboxRowActions {
  readonly primary: SandboxRowAction | null;
  readonly menu: readonly SandboxRowAction[];
}

const NO_ROW_ACTIONS: SandboxRowActions = { primary: null, menu: [] };

/**
 * One matrix; a cell not listed is hidden. Destroy is available throughout
 * creation and during a stuck suspend or stop. A failed agent's sandbox offers
 * no Retry because retrying would create a kept sandbox that never destroys
 * itself.
 */
export function sandboxRowActions(
  input: SandboxRowActionInput,
): SandboxRowActions {
  const actions = matrixRowActions(input);
  if (input.summary.os === "macos") {
    return {
      primary:
        actions.primary === "retry" ||
        actions.primary === "resume" ||
        (actions.primary === "start" &&
          !macStartEligible(input.summary, input.now ?? Date.now(), input))
          ? null
          : actions.primary,
      menu: actions.menu.filter((action) => action !== "idle-settings"),
    };
  }
  if (!input.summary.burst || actions.primary !== "retry") return actions;
  return { primary: null, menu: actions.menu };
}

interface SandboxRowActionInput extends MacRowEvidence {
  readonly now?: number;
  readonly summary: SandboxSummary;
  readonly unreachable: boolean;
  readonly frozenOffersAddCredits: boolean;
  readonly settingsFailed: boolean;
}

function movingRowActions(state: HostSandboxState): SandboxRowActions | null {
  switch (state) {
    case "creating":
    case "suspending":
    case "stopping":
      return { primary: null, menu: ["destroy"] };
    case "resuming":
    case "starting":
    case "destroying":
      return NO_ROW_ACTIONS;
    default:
      return null;
  }
}

function matrixRowActions(input: SandboxRowActionInput): SandboxRowActions {
  const { summary } = input;
  // Open terminal starts a released Automations host first, in every state
  // but a failed start, whose primary is Retry.
  if (summary.kind === "automation") {
    return {
      primary: summary.state === "failed" ? "retry" : "open-terminal",
      menu: ["rename"],
    };
  }
  const state = sandboxPublicState(summary);
  if (state === "frozen") {
    return {
      primary: input.frozenOffersAddCredits ? "add-credits" : "resume",
      menu: ["rename", "destroy"],
    };
  }
  const moving = movingRowActions(summary.state);
  if (moving !== null) return moving;
  switch (state) {
    case "failed":
      return { primary: "retry", menu: ["destroy"] };
    case "suspended":
      return {
        primary: "resume",
        menu: [
          "open-tab",
          "open-terminal",
          "rename",
          "idle-settings",
          "destroy",
        ],
      };
    case "stopped":
      return { primary: "start", menu: ["rename", "idle-settings", "destroy"] };
    case "awake":
      if (input.unreachable) {
        return { primary: "stop", menu: ["rename", "destroy"] };
      }
      if (summary.guestConfigured === false || input.settingsFailed) {
        const canSuspend =
          summary.setupBuild !== true &&
          awakePrimaryAction(summary) === "suspend";
        return {
          primary: "retry-applying",
          menu: canSuspend
            ? ["open-terminal", "rename", "suspend", "stop", "destroy"]
            : ["open-terminal", "rename", "stop", "destroy"],
        };
      }
      return {
        primary: awakePrimaryAction(summary),
        menu: [
          "open-tab",
          "open-terminal",
          "rename",
          "idle-settings",
          "stop",
          "destroy",
        ],
      };
  }
  return NO_ROW_ACTIONS;
}

/**
 * Whether a row can be ticked for a batch Destroy. The matrix offers none on
 * an Automations host, so a team's pod goes from its own menu alone. Nothing a
 * row learns from its host takes Destroy away.
 */
export function sandboxRowSelectable(summary: SandboxSummary): boolean {
  return (
    sandboxCapacityWait(summary) === null &&
    sandboxRowActions({
      summary,
      unreachable: false,
      frozenOffersAddCredits: false,
      settingsFailed: false,
    }).menu.includes("destroy")
  );
}

/** An awake row's rest: Keep for an agent's sandbox, none for a setup build's, else Suspend. */
export function awakePrimaryAction(
  summary: SandboxSummary,
): SandboxRowAction | null {
  if (summary.os === "macos") return null;
  if (sandboxKeepOffered(summary)) return "keep";
  return summary.burst ? null : "suspend";
}

const SANDBOX_ROW_ACTION_LABEL = {
  suspend: "Suspend",
  resume: "Resume",
  start: "Start",
  stop: "Stop",
  keep: "Keep this sandbox",
  retry: "Retry",
  "retry-applying": "Retry applying",
  "repair-setup": "Repair setup",
  "add-credits": "Add credits ↗",
  "change-payer": `${CHANGE_WHO_PAYS}…`,
  "open-tab": "New task here",
  "open-terminal": "Open terminal",
  rename: "Rename",
  "idle-settings": "Idle settings…",
  destroy: "Destroy",
} satisfies Record<SandboxRowAction, string>;

export function sandboxRowActionLabel(action: SandboxRowAction): string {
  return SANDBOX_ROW_ACTION_LABEL[action];
}

// ── The menu ────────────────────────────────────────────────────────────────

/** One line of a row's menu: an action, or what only its state adds. */
export type SandboxRowMenuItem =
  | SandboxRowAction
  | "retry-failed"
  | "suspend-anyway"
  | "give-another"
  | "choose-another-host"
  | "cancel-wait";

export interface SandboxRowMenuEntry {
  readonly item: SandboxRowMenuItem;
  readonly label: string;
  readonly run: () => void;
}

/** The entries between two separators. */
export type SandboxRowMenuGroup = readonly SandboxRowMenuEntry[];

/** What each item does on this row now; it offers none it cannot do. */
export type SandboxRowMenuRuns = Partial<
  Record<SandboxRowMenuItem, (() => void) | null>
>;

/** A row waiting for a machine can only stop waiting, where the viewer may. */
export function sandboxWaitMenu(
  cancel: (() => void) | null,
): readonly SandboxRowMenuGroup[] {
  return cancel === null
    ? []
    : [[{ item: "cancel-wait", label: CANCEL, run: cancel }]];
}

/**
 * The Automations host before its first shell creates it: a released row. It
 * states no cost, since the pod its first shell starts may be charged.
 */
export const UNSTARTED_AUTOMATIONS: {
  readonly status: SandboxRowStatus;
  readonly cost: SandboxRowCost;
  readonly menu: (open: () => void) => readonly SandboxRowMenuGroup[];
} = {
  status: {
    dot: "resting",
    state: plain(hostSandboxStateWord("released")),
    next: plain(NEXT_SHELL_STARTS_IT),
    role: null,
  },
  cost: NO_COST,
  menu: (open) => [
    [
      {
        item: "open-terminal",
        label: SANDBOX_ROW_ACTION_LABEL["open-terminal"],
        run: open,
      },
    ],
  ],
};

/**
 * A row's whole menu, what the row needs first and Destroy last. Empty where
 * the matrix offers nothing, and then there is no menu to open.
 */
export function sandboxRowMenu(input: {
  readonly actions: SandboxRowActions;
  /** The verb whose failure the row shows: its Retry takes its place. */
  readonly failedVerb: SandboxLifecycleVerb | "destroy" | null;
  /**
   * Where Add credits stands by the Retry of a verb refused over credits this
   * viewer can add; `null` for any other row.
   */
  readonly addCredits: "before-retry" | "after-retry" | null;
  /** `sandboxGiveAnotherLabel`. */
  readonly giveAnother: string | null;
  readonly setupFailed: boolean;
  readonly runs: SandboxRowMenuRuns;
}): readonly SandboxRowMenuGroup[] {
  const { failedVerb, giveAnother, setupFailed, runs } = input;
  const { primary, menu } = input.actions;
  const offered = primary === null ? menu : [primary, ...menu];
  if (offered.length === 0) return [];
  const left = new Map<SandboxRowMenuItem, string>(
    offered.map((action) => [action, sandboxRowActionLabel(action)]),
  );
  left.set("suspend-anyway", "Suspend anyway");
  left.set("choose-another-host", CHOOSE_ANOTHER_HOST);
  if (failedVerb !== null) {
    left.delete(failedVerb);
    left.set("retry-failed", `${RETRY} ${failedVerb}`);
  }
  if (input.addCredits !== null)
    left.set("add-credits", sandboxRowActionLabel("add-credits"));
  if (giveAnother !== null) left.set("give-another", giveAnother);
  const take = (items: readonly SandboxRowMenuItem[]): SandboxRowMenuGroup =>
    items.flatMap((item) => {
      const label = left.get(item);
      const run = runs[item] ?? null;
      left.delete(item);
      return label === undefined || run === null ? [] : [{ item, label, run }];
    });
  return [
    take([
      "change-payer",
      ...(input.addCredits === "before-retry"
        ? (["add-credits"] as const)
        : []),
      "retry-failed",
      ...(input.addCredits === "after-retry" ? (["add-credits"] as const) : []),
      "suspend-anyway",
      "give-another",
      "retry-applying",
      "repair-setup",
    ]),
    take([
      ...(primary === null ? [] : [primary]),
      "open-terminal",
      "open-tab",
      ...(setupFailed ? (["suspend", "stop"] as const) : []),
      "choose-another-host",
    ]),
    take(["rename", "idle-settings", "start", "stop"]),
    take(["destroy"]),
  ].filter((group) => group.length > 0);
}

// ── Give it another <period> ────────────────────────────────────────────────

/** `7 days`, `12 hours`, `45 minutes`: a period in its own unit. */
export function sandboxPeriodLabel(minutes: number): string {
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

/**
 * The warning's lead for a period: a day for one in days, an hour for one in
 * hours; a period shorter than its lead (minutes included) is warned from
 * the moment the clock starts.
 */
export function sandboxRestingWarningLeadMs(minutes: number): number {
  if (minutes % (24 * 60) === 0) return MS_PER_DAY;
  if (minutes % 60 === 0) return MS_PER_HOUR;
  return minutes * MS_PER_MINUTE;
}

/**
 * `Give it another 7 days` (the row's own period), offered on a resting row
 * with a period once it is inside its warning lead; `null` otherwise.
 */
export function sandboxGiveAnotherLabel(
  summary: SandboxSummary,
  now: number,
): string | null {
  if (summary.os === "macos") return null;
  const period = summary.destroyAfterRestingMinutes;
  if (period === null || period === 0 || summary.destroyAt === null)
    return null;
  if (summary.frozen) return null;
  const state = sandboxPublicState(summary);
  if (state !== "suspended" && state !== "stopped") return null;
  if (summary.destroyAt - now > sandboxRestingWarningLeadMs(period))
    return null;
  return `Give it another ${sandboxPeriodLabel(period)}`;
}

// ── Header ──────────────────────────────────────────────────────────────────

// ── Period inputs ───────────────────────────────────────────────────────────

/** The two periods a sandbox has: idle before it suspends, asleep before it is destroyed. */
export type SandboxPeriodKind = "idle" | "resting";

export const SANDBOX_PERIOD_LABEL: Record<SandboxPeriodKind, string> = {
  idle: "Suspend when idle for",
  resting: "Destroy when asleep for",
};

export type SandboxPeriodUnit = "minutes" | "hours" | "days" | "never";

/** The units each period is entered in: only the second may be never. */
export const SANDBOX_PERIOD_UNITS: Record<
  SandboxPeriodKind,
  readonly SandboxPeriodUnit[]
> = {
  idle: ["minutes", "hours", "days"],
  resting: ["minutes", "hours", "days", "never"],
};

const SANDBOX_PERIOD_UNIT_MINUTES = {
  minutes: 1,
  hours: 60,
  days: 24 * 60,
} as const;

/** A period as the person typed it: a number and a unit. */
export interface SandboxPeriodDraft {
  readonly value: string;
  readonly unit: SandboxPeriodUnit;
}

/** A stored period in its largest whole unit, for the inputs. */
export function sandboxPeriodDraft(minutes: number | null): SandboxPeriodDraft {
  // The server spells never `0`.
  if (minutes === null || minutes === 0) return { value: "", unit: "never" };
  if (minutes % SANDBOX_PERIOD_UNIT_MINUTES.days === 0) {
    return {
      value: String(minutes / SANDBOX_PERIOD_UNIT_MINUTES.days),
      unit: "days",
    };
  }
  if (minutes % SANDBOX_PERIOD_UNIT_MINUTES.hours === 0) {
    return {
      value: String(minutes / SANDBOX_PERIOD_UNIT_MINUTES.hours),
      unit: "hours",
    };
  }
  return { value: String(minutes), unit: "minutes" };
}

/**
 * The draft in minutes: `null` for never, `NaN` for a number that is empty,
 * not whole and positive, or too large to be exact (refused before save, never
 * clamped).
 */
export function sandboxPeriodMinutes(draft: SandboxPeriodDraft): number | null {
  if (draft.unit === "never") return null;
  const text = draft.value.trim();
  if (!/^\d+$/.test(text)) return Number.NaN;
  const minutes = Number(text) * SANDBOX_PERIOD_UNIT_MINUTES[draft.unit];
  return minutes > 0 && Number.isSafeInteger(minutes) ? minutes : Number.NaN;
}

/** Why a draft is refused, or `null` when it may be saved. */
export function sandboxPeriodRefusal(
  kind: SandboxPeriodKind,
  draft: SandboxPeriodDraft,
): string | null {
  const minutes = sandboxPeriodMinutes(draft);
  if (minutes === null) return null;
  if (Number.isNaN(minutes)) return "Enter a whole number.";
  return kind === "idle" && minutes < SANDBOX_MIN_IDLE_MINUTES
    ? "At least 2 minutes."
    : null;
}

// ── Links out ───────────────────────────────────────────────────────────────

/** The credits top-up page: the team's billing for a team row, never Personal's. */
export function sandboxAddCreditsUrl(
  signInUrl: string,
  configuration: SandboxPageConfiguration,
): string {
  const base = resolvePlatformBaseUrl(signInUrl);
  return configuration.kind === "team"
    ? `${base}/team/${encodeURIComponent(configuration.teamName)}/billing`
    : `${base}/billing`;
}

/** `Team usage and credits ↗`: the dashboard's team usage page, under the team's environment. */
export function sandboxTeamUsageUrl(
  signInUrl: string,
  teamName: string,
): string {
  return `${resolvePlatformBaseUrl(signInUrl)}/team/${encodeURIComponent(teamName)}/environment/usage`;
}

/**
 * A row's region as the server labels it (`United States (West)`), never its
 * id: `null` from a server that sends no label, and the surface then says no
 * region at all.
 */
export function sandboxRegionLabel(summary: SandboxSummary): string | null {
  const label = summary.regionLabel;
  return label === null || label.length === 0 ? null : label;
}
