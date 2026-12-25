import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import {
  SANDBOX_DEFAULT_IDLE_MINUTES,
  formatSandboxAge,
  formatSandboxDate,
  formatSandboxUtcDay,
  sandboxFailedToStart,
  sandboxIdleKind,
  sandboxMemberName,
  sandboxPeriodLabel,
  sandboxRegionLabel,
  sandboxReportedAt,
  sandboxRestingUnreported,
  sandboxRetentionIsWithdrawn,
  sandboxShapeLine,
  sandboxSupportReferenceLine,
  sandboxWakeCancelled,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  KEPT_UNTIL_YOU_DESTROY_IT,
  SETUP_BUILD_REMOVAL_CLAUSE,
  STOPPED_UNEXPECTEDLY_VERB,
  WAITING_FOR_CAPACITY,
  formatSandboxCost,
  idleClause,
  sandboxAfterFailedWake,
  sandboxStoppedFromAwakeByFailure,
  sandboxStoppedUnexpectedly,
} from "@/lib/sandboxes/sandbox-strings";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  HOST_FROZEN_WORD,
  sandboxRowStateWord,
} from "@traycer/protocol/host/host-status";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  type SandboxCost,
  type SandboxCostSegment,
  type SandboxHistoryEntry,
  type SandboxOperation,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

/**
 * One sandbox's status, history and diagnostics, as the desktop app's
 * `sandbox-details-provider.ts` words them. That module reads through the
 * desktop's own host runtime, so only its wording is here, and a test holds the
 * two together.
 */
export interface HistoryInput {
  readonly summary: SandboxSummary;
  readonly cost: SandboxCost | null;
  /** What a Suspend keeps, where the catalogue says. */
  readonly wakeString: string | null;
  readonly viewerUserId: string | null;
  /** The sandbox is the viewer's own, so an unnamed creator is them. */
  readonly personal: boolean;
  readonly now: number;
}

interface Fact {
  readonly label: string;
  readonly value: string;
}

interface HistoryEvent {
  /** Null where the server gives no time for it. */
  readonly at: number | null;
  readonly label: string;
  readonly value: string;
}

/** Nothing here carries a secret, a session name or a path. */
export interface Diagnostics {
  readonly kind: "sandbox";
  readonly sandboxId: string;
  readonly exportedAt: number;
  readonly status: Readonly<Record<string, string>>;
  readonly history: readonly {
    readonly at: string | null;
    readonly event: string;
    readonly detail: string;
  }[];
}

const FIRST_SHELL = "the first shell";

type Starter = Pick<HistoryInput, "summary" | "viewerUserId" | "personal">;

function creatorName({
  summary,
  viewerUserId,
  personal,
}: Starter): string | null {
  if (summary.createdBy !== null)
    return sandboxMemberName(summary.createdBy, viewerUserId);
  return personal ? "you" : null;
}

/** Who or what started it, or null where the row does not say. */
export function starterOf(input: Starter): string | null {
  if (input.summary.kind === "automation") return FIRST_SHELL;
  return input.summary.burst ? "An agent" : creatorName(input);
}

/**
 * The day the server destroys it. Only a resting deadline moves with use: a
 * frozen sandbox keeps its day, and a withdrawal has one day for everyone.
 */
export function destroyedOn(row: SandboxSummary): string | null {
  if (row.destroyAt !== null) {
    const day = formatSandboxDate(row.destroyAt, true);
    return row.frozen ? day : `${day} unless used`;
  }
  return row.withdrawalEndsAt === null
    ? null
    : formatSandboxUtcDay(row.withdrawalEndsAt);
}

function idleFacts(row: SandboxSummary): readonly Fact[] {
  const idle = row.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES;
  if (row.kind === "automation")
    return [
      { label: "Idle", value: `released after ${idle} idle min · files kept` },
    ];
  switch (sandboxIdleKind(row)) {
    case "destroys":
      return [
        { label: "Idle", value: `destroys itself after ${idle} idle min` },
      ];
    case "setup-build":
      return [{ label: "Idle", value: SETUP_BUILD_REMOVAL_CLAUSE }];
    case "suspends":
      break;
  }
  const suspends = { label: "Idle", value: idleClause(idle) };
  if (sandboxRetentionIsWithdrawn(row) || sandboxRestingUnreported(row))
    return [suspends];
  const kept = row.destroyAfterRestingMinutes;
  return [
    suspends,
    {
      label: "Suspended or stopped for",
      value:
        kept === null || kept === 0
          ? KEPT_UNTIL_YOU_DESTROY_IT
          : `destroyed after ${sandboxPeriodLabel(kept)}`,
    },
  ];
}

function statusFacts(input: HistoryInput): readonly Fact[] {
  const { summary: row, now, viewerUserId } = input;
  const reportedAt = sandboxReportedAt(row.lastActivityAt);
  const region = sandboxRegionLabel(row);
  const starter = starterOf(input);
  const gone = destroyedOn(row);
  const facts: Fact[] = [
    {
      label: "State",
      value:
        sandboxCapacityWait(row) === null
          ? sandboxRowStateWord(row)
          : WAITING_FOR_CAPACITY,
    },
    {
      label: "Last report",
      value:
        reportedAt === null
          ? "No report yet"
          : formatSandboxAge(reportedAt, now),
    },
    { label: "Shape", value: sandboxShapeLine(row) },
  ];
  if (region !== null) facts.push({ label: "Region", value: region });
  if (input.wakeString !== null)
    facts.push({ label: "Suspend", value: input.wakeString });
  if (starter !== null) facts.push({ label: "Started by", value: starter });
  if (row.keptBy !== null)
    facts.push({
      label: "Kept by",
      value: sandboxMemberName(row.keptBy, viewerUserId),
    });
  facts.push(...idleFacts(row));
  if (gone !== null) facts.push({ label: "Destroyed on", value: gone });
  if (row.frozen && row.frozenAt !== null)
    facts.push({
      label: HOST_FROZEN_WORD,
      value: `since ${formatSandboxDate(row.frozenAt, true)}; destroyed on ${formatSandboxDate(frozenDestroyAt(row.frozenAt), true)}`,
    });
  if (row.state === "failed")
    facts.push({
      label: "Failed",
      value: sandboxFailedToStart(row.failureCode),
    });
  if (row.guestConfigured === false)
    facts.push({ label: "Settings", value: "didn't apply" });
  facts.push({
    label: "Support reference",
    value: sandboxSupportReferenceLine(row.failureCode, row.id),
  });
  return facts;
}

const SEGMENT_LABEL: Record<SandboxCostSegment["state"], string> = {
  awake: "Awake",
  suspended: "Suspended",
  stopped: "Stopped",
};

const GESTURE_LABEL: Record<
  NonNullable<SandboxHistoryEntry["gesture"]>,
  string
> = {
  "open-terminal": "Open terminal",
  send: "Send",
  "open-files": "Open files",
};

const RESTING: ReadonlySet<string> = new Set([
  "suspending",
  "suspended",
  "stopping",
  "stopped",
  "released",
]);

/** An operation here has no outcome yet, so it is no line until it lands. */
const MOVING: ReadonlySet<string> = new Set([
  "creating",
  "suspending",
  "stopping",
  "resuming",
  "starting",
  "destroying",
]);

const LANDED: ReadonlySet<string> = new Set([
  "suspended",
  "stopped",
  "released",
  "failed",
]);

/** The `outcomeDetail` of a Suspend or Stop that found the guest in use. */
const IN_USE = "busy";
/** One of a move that stopped before it began, bare or followed by `:` and why. */
const MOVE_UNARMED = "move-unarmed";

/**
 * A request refused, or rolled back to the state it left. The sandbox never
 * moved, so its time and its charge belong to the line before it.
 */
function returnedUnmoved(entry: SandboxOperation): boolean {
  const detail = entry.outcomeDetail ?? "";
  return (
    entry.state === entry.fromState &&
    entry.state !== "failed" &&
    entry.fromState !== "creating" &&
    entry.cause !== "freeze" &&
    detail !== SANDBOX_CAPACITY_WAIT_CANCELLED &&
    (entry.outcomeCause === "failure" ||
      detail === IN_USE ||
      detail === MOVE_UNARMED ||
      detail.startsWith(`${MOVE_UNARMED}:`))
  );
}

/** The rests a wake can fail back to. */
const FAILED_WAKE_RESTS: Partial<Record<SandboxOperation["state"], string>> = {
  suspended: "Suspended",
  stopped: "Stopped",
  released: "Released",
};

/** A failed wake says so; the other requests that did nothing are no line. */
function unmovedVerb(entry: SandboxOperation): string | null {
  const rest = FAILED_WAKE_RESTS[entry.state];
  return entry.outcomeCause === "failure" && rest !== undefined
    ? sandboxAfterFailedWake(rest)
    : null;
}

function stoppedUnasked(entry: SandboxOperation): boolean {
  return (
    (entry.state === "stopping" || entry.state === "stopped") &&
    sandboxStoppedUnexpectedly(entry.outcomeDetail)
  );
}

function stoppedVerb(entry: SandboxOperation): string {
  if (stoppedUnasked(entry)) return STOPPED_UNEXPECTEDLY_VERB;
  if (sandboxStoppedFromAwakeByFailure(entry)) return "Stopped";
  return entry.outcomeCause === "failure"
    ? sandboxAfterFailedWake("Stopped")
    : "Stopped";
}

/** What an operation did, or null for one that is no line of its own. */
function operationVerb(entry: SandboxOperation): string | null {
  if (entry.outcomeDetail === SANDBOX_CAPACITY_WAIT_CANCELLED)
    return "Wake cancelled";
  if (entry.state === "failed")
    return sandboxFailedToStart(entry.outcomeDetail);
  if (entry.fromState === "creating") return "Created";
  if (entry.cause === "freeze") return HOST_FROZEN_WORD;
  if (returnedUnmoved(entry)) return unmovedVerb(entry);
  switch (entry.state) {
    case "suspending":
    case "suspended":
      return "Suspended";
    case "stopping":
    case "stopped":
      return stoppedVerb(entry);
    case "released":
      return "Released";
    case "destroying":
    case "destroyed":
      return "Destroyed";
    default:
      return entry.fromState === "stopped" || entry.fromState === "stopping"
        ? "Started"
        : "Resumed";
  }
}

/** Who or what caused it. A stop nobody asked for names no one. */
function operationCause(
  entry: SandboxHistoryEntry,
  { summary, viewerUserId }: HistoryInput,
): string | null {
  if (stoppedUnasked(entry)) return null;
  if (entry.actor !== null && !sandboxStoppedFromAwakeByFailure(entry)) {
    const who = `by ${sandboxMemberName(entry.actor, viewerUserId)}`;
    return entry.gesture === null
      ? who
      : `${who} (${GESTURE_LABEL[entry.gesture]})`;
  }
  if (entry.fromState === "creating") {
    if (summary.kind === "automation") return `by ${FIRST_SHELL}`;
    return summary.burst ? "by an agent" : null;
  }
  return entry.cause === "idle" || entry.cause === "burst-idle"
    ? `after ${summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES} idle minutes`
    : null;
}

function operationEvent(
  entry: SandboxHistoryEntry,
  label: string,
  input: HistoryInput,
): HistoryEvent {
  if (returnedUnmoved(entry)) return { at: entry.at, label, value: "" };
  const cause = operationCause(entry, input);
  const resting = RESTING.has(entry.state);
  const cost = formatSandboxCost(entry.millicredits);
  const parts = ((): readonly (string | null)[] => {
    if (
      entry.state === "failed" ||
      entry.state === "destroying" ||
      entry.state === "destroyed"
    )
      return [cause];
    if (entry.untilAt === null)
      return [cause, resting ? "resting from then" : "awake from then"];
    const until = `until ${formatSandboxDate(entry.untilAt, true)}`;
    return resting
      ? [cause === null ? until : `${cause} ${until}`, cost]
      : [cause, `awake ${until}`, cost];
  })();
  return {
    at: entry.at,
    label,
    value: parts.filter((part) => part !== null).join(" · "),
  };
}

interface Line {
  entry: SandboxHistoryEntry;
  readonly label: string;
}

/**
 * The operations that are lines, oldest first. One that returned unmoved, or
 * still moves, hands its time and charge to the last line that has a span: the
 * awake time around a refused Suspend reads as one.
 */
function linesOf(history: readonly SandboxHistoryEntry[]): readonly Line[] {
  const lines: Line[] = [];
  let holder: Line | null = null;
  for (const entry of history) {
    const moving = entry.untilAt === null && MOVING.has(entry.state);
    const label = moving ? null : operationVerb(entry);
    const unmoved = moving || returnedUnmoved(entry);
    if (unmoved && holder !== null)
      holder.entry = {
        ...holder.entry,
        untilAt: entry.untilAt,
        millicredits: holder.entry.millicredits + entry.millicredits,
      };
    if (label === null) continue;
    const line: Line = { entry, label };
    lines.push(line);
    if (!unmoved) holder = line;
  }
  return lines;
}

/** The row's own current operation, for a server that sent no history. */
function currentEvent(input: HistoryInput): HistoryEvent | null {
  const { operation } = input.summary;
  if (
    operation === null ||
    !LANDED.has(operation.state) ||
    operation.cause === "freeze" ||
    // A create that landed is the Created line, and only a create can fail.
    (operation.fromState === "creating") !== (operation.state === "failed")
  )
    return null;
  const label = operationVerb(operation);
  return label === null
    ? null
    : operationEvent(
        { ...operation, untilAt: null, millicredits: 0 },
        label,
        input,
      );
}

function createdEvent(input: HistoryInput): HistoryEvent | null {
  const { summary } = input;
  const { operation } = summary;
  if (
    summary.state === "creating" ||
    (operation?.fromState === "creating" && operation.state === "failed")
  )
    return null;
  const creator = summary.burst ? "an agent" : creatorName(input);
  const by = summary.kind === "automation" ? FIRST_SHELL : creator;
  return {
    at: summary.createdAt,
    label: "Created",
    value: by === null ? "" : `by ${by}`,
  };
}

function byTime(a: HistoryEvent, b: HistoryEvent): number {
  if (a.at === null || b.at === null)
    return (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0);
  return a.at - b.at;
}

/** What happened to it, oldest first; events without a time come last. */
export function historyOf(input: HistoryInput): readonly HistoryEvent[] {
  const { summary, cost, viewerUserId } = input;
  const kept = (at: number | null): readonly HistoryEvent[] =>
    summary.keptBy === null
      ? []
      : [
          {
            at,
            label: "Kept",
            value: `by ${sandboxMemberName(summary.keptBy, viewerUserId)}`,
          },
        ];
  if (cost !== null && cost.history.length > 0)
    return [
      ...linesOf(cost.history).map(({ entry, label }) =>
        operationEvent(entry, label, input),
      ),
      ...kept(summary.keptAt),
    ].sort(byTime);
  const created = createdEvent(input);
  const current = currentEvent(input);
  return [
    ...(created === null ? [] : [created]),
    ...(cost?.segments ?? []).map((segment) => ({
      at: segment.fromAt,
      label: SEGMENT_LABEL[segment.state],
      value: `until ${formatSandboxDate(segment.toAt, true)} · ${formatSandboxCost(segment.millicredits)}`,
    })),
    ...(current === null ? [] : [current]),
    ...(summary.frozenAt === null
      ? []
      : [{ at: summary.frozenAt, label: HOST_FROZEN_WORD, value: "" }]),
    ...kept(null),
    ...(summary.destroyedAt === null
      ? []
      : [{ at: summary.destroyedAt, label: "Destroyed", value: "" }]),
  ].sort(byTime);
}

/** The export for support, with the raw code of the last failed operation. */
export function diagnosticsOf(
  input: HistoryInput,
  operationFailureCode: string | null,
): Diagnostics {
  const { summary } = input;
  return {
    kind: "sandbox",
    sandboxId: summary.id,
    exportedAt: input.now,
    status: {
      ...Object.fromEntries(
        statusFacts(input).map(({ label, value }) => [label, value]),
      ),
      ...(summary.failureCode === null || sandboxWakeCancelled(summary)
        ? {}
        : { "Failure code": summary.failureCode }),
      ...(operationFailureCode === null
        ? {}
        : { "Operation failure code": operationFailureCode }),
    },
    history: historyOf(input).map(({ at, label, value }) => ({
      at: at === null ? null : new Date(at).toISOString(),
      event: label,
      detail: value,
    })),
  };
}
