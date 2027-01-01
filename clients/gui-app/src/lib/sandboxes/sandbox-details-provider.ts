import { withListTrigger } from "@/lib/list-reads";
import { SANDBOX_CAPACITY_WAIT_CANCELLED } from "@traycer/protocol/host/sandbox-control";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxCostQueryOptions } from "@/hooks/sandboxes/use-sandbox-cost-query";
import type {
  SandboxCost,
  SandboxCostSegment,
  SandboxHistoryEntry,
  SandboxListResponse,
  SandboxOperation,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxPayerLost } from "@/lib/sandboxes/sandbox-payer";
import {
  HOST_FROZEN_WORD,
  sandboxRowStateWord,
} from "@traycer/protocol/host/host-status";
import { sandboxQueryKeys } from "@/lib/query-keys";
import type {
  DetailsEntry,
  DetailsHistory,
  DetailsProviderContext,
  DetailsStatus,
  DetailsSubject,
} from "@/lib/settings-details-entry";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import {
  SANDBOX_DEFAULT_IDLE_MINUTES,
  formatSandboxAge,
  formatSandboxDate,
  formatSandboxUtcDay,
  sandboxIdleKind,
  sandboxFailedToStart,
  sandboxMemberName,
  sandboxPeriodLabel,
  sandboxRegionLabel,
  sandboxReportedAt,
  sandboxRestingUnreported,
  sandboxRetentionIsWithdrawn,
  sandboxShapeLine,
  sandboxSupportReferenceLine,
  sandboxWakeCancelled,
  sandboxFrozenWord,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  KEPT_UNTIL_YOU_DESTROY_IT,
  STOPPED_UNEXPECTEDLY_VERB,
  SANDBOX_LIST_FAILED,
  SETUP_BUILD_REMOVAL_CLAUSE,
  WAITING_FOR_CAPACITY,
  formatSandboxCost,
  idleClause,
  sandboxAfterFailedWake,
  sandboxStoppedFromAwakeByFailure,
  sandboxStoppedUnexpectedly,
} from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Status, History and a sanitized Export for ONE sandbox, read from the
 * control plane's row and its cost ledger, never from the host. Reading it
 * never wakes or spends.
 *
 * Settings ▸ Hosts ▸ Overview draws it for a sandbox, and
 * `sandboxDetailsProvider` hands the same entry to the Settings Details
 * drawer as its `sandbox` kind.
 */

/** One line of a section: what it is, and what it says. */
export interface SandboxDetailsRow {
  readonly label: string;
  readonly value: string;
}

/** One History event, oldest first; untimed events after the timed ones. */
export interface SandboxDetailsEvent {
  /** `null` when the summary carries no time for it (Kept). */
  readonly at: number | null;
  readonly label: string;
  readonly value: string;
}

/**
 * The export: the two sections as typed data. No values, credentials,
 * sessions or paths: guest-authored failure text and the host's routes are
 * left out, since either can carry a path or a value.
 */
export interface SandboxDetailsExport {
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

export interface SandboxDetailsEntry {
  readonly kind: "sandbox";
  readonly status: readonly SandboxDetailsRow[];
  readonly history: readonly SandboxDetailsEvent[];
  export(): SandboxDetailsExport;
}

export interface SandboxDetailsInput {
  readonly summary: SandboxSummary;
  readonly cost: SandboxCost | null;
  readonly wakeString: string | null;
  readonly viewerUserId: string | null;
  /**
   * The sandbox is the viewer's Personal one, so a row naming no creator was
   * started by them. Otherwise an unnamed creator is left unsaid.
   */
  readonly personal: boolean;
  /** The viewer is no longer in the team that pays for it. */
  readonly payerLost: boolean;
  readonly now: number;
}

const SEGMENT_LABEL: Record<SandboxCostSegment["state"], string> = {
  awake: "Awake",
  suspended: "Suspended",
  stopped: "Stopped",
};

/** Who created the sandbox, or `null` when the row does not say. */
function creatorName(
  input: Pick<SandboxDetailsInput, "summary" | "viewerUserId" | "personal">,
): string | null {
  const { summary } = input;
  if (summary.createdBy !== null) {
    return sandboxMemberName(summary.createdBy, input.viewerUserId);
  }
  return input.personal ? "you" : null;
}

/** What starts Automations: its row is made by the first shell opened on it. */
const AUTOMATIONS_STARTER = "the first shell";

/** Who or what started it, inside a line; `null` when the row does not say. */
export function sandboxStarter(
  input: Pick<SandboxDetailsInput, "summary" | "viewerUserId" | "personal">,
): string | null {
  if (input.summary.kind === "automation") return AUTOMATIONS_STARTER;
  if (input.summary.burst) return "an agent";
  return creatorName(input);
}

/**
 * Idle, then Resting. A failed agent's sandbox never rests, it destroys
 * itself; a setup build's sandbox is removed when its build ends; and
 * Automations never rests either: it is released, its files kept.
 *
 * A withdrawn row gets no Resting row: how long it is kept is decided by its
 * own `destroyAt` where one is set and by the announced date otherwise, never
 * by its resting policy, so a resting promise here would contradict it either
 * way — and this surface carries no withdrawal notice of its own to read it
 * against. Nor does an agent's sandbox whose resting is unreported.
 */
function idleRows(summary: SandboxSummary): SandboxDetailsRow[] {
  const idle = summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES;
  if (summary.kind === "automation") {
    return [
      { label: "Idle", value: `released after ${idle} idle min · files kept` },
    ];
  }
  switch (sandboxIdleKind(summary)) {
    case "destroys":
      return [
        { label: "Idle", value: `destroys itself after ${idle} idle min` },
      ];
    case "setup-build":
      return [{ label: "Idle", value: SETUP_BUILD_REMOVAL_CLAUSE }];
    case "suspends":
      break;
  }
  const idleRow = { label: "Idle", value: idleClause(idle) };
  if (sandboxRetentionIsWithdrawn(summary) || sandboxRestingUnreported(summary))
    return [idleRow];
  return [
    idleRow,
    {
      label: "Suspended or stopped for",
      value:
        summary.destroyAfterRestingMinutes === null ||
        summary.destroyAfterRestingMinutes === 0
          ? KEPT_UNTIL_YOU_DESTROY_IT
          : `destroyed after ${sandboxPeriodLabel(summary.destroyAfterRestingMinutes)}`,
    },
  ];
}

/**
 * The day the server destroys this sandbox, or `null` while none is set.
 *
 * `destroyAt` wins wherever the server sends one, because it is the day the
 * server will actually act on. A withdrawal does not suppress every
 * `destroyAt`: a FROZEN row keeps its day-30 deadline, which is its own
 * approved policy and is decided before the withdrawal is consulted
 * (`destroyAtOf`), so a frozen withdrawn row carries both. Reading the
 * withdrawal first there would name the later day while the Frozen row
 * just below named the earlier one, and the server destroyed on the
 * earlier one.
 *
 * The announced day answers only when there is no `destroyAt` to state,
 * which is the ordinary withdrawn row: unfrozen, its resting deadline
 * held.
 *
 * `unless used` belongs to ONE of these days: the resting deadline, which
 * a wake really does reset — landing awake clears `restingSince`, so the
 * clock starts over. It is false on the other two, for different reasons.
 *
 * Nothing the person does postpones a withdrawal. And a frozen row's
 * day-30 day belongs to the freeze EPISODE, counted from its `frozenAt`:
 * nothing moves that day later. What can remove it — a top-up, or, on a
 * team row, a wake its payer's gate admits (`thawForWake`) — ENDS the
 * episode and the deadline with it rather than deferring the day. So
 * there is no postponement to offer: use either leaves this date exactly
 * where it is or clears it outright, and the row states the bare day here
 * exactly as the Frozen row below states it.
 */
export function sandboxDestroyedOn(summary: SandboxSummary): string | null {
  if (summary.destroyAt !== null) {
    const day = formatSandboxDate(summary.destroyAt, true);
    return summary.frozen ? day : `${day} unless used`;
  }
  return summary.withdrawalEndsAt === null
    ? null
    : formatSandboxUtcDay(summary.withdrawalEndsAt);
}

function statusRows(input: SandboxDetailsInput): SandboxDetailsRow[] {
  const { summary, now, viewerUserId } = input;
  const reportedAt = sandboxReportedAt(summary.lastActivityAt);
  const rows: SandboxDetailsRow[] = [
    {
      label: "State",
      value:
        sandboxCapacityWait(summary) === null
          ? sandboxRowStateWord(summary)
          : WAITING_FOR_CAPACITY,
    },
    {
      label: "Last report",
      value:
        reportedAt === null
          ? "No report yet"
          : formatSandboxAge(reportedAt, now),
    },
    { label: "Shape", value: sandboxShapeLine(summary) },
  ];
  const regionLabel = sandboxRegionLabel(summary);
  if (regionLabel !== null) {
    rows.push({ label: "Region", value: regionLabel });
  }
  if (input.wakeString !== null) {
    rows.push({ label: "Suspend", value: input.wakeString });
  }
  const startedBy = sandboxStarter(input);
  if (startedBy !== null) rows.push({ label: "Started by", value: startedBy });
  if (summary.keptBy !== null) {
    rows.push({
      label: "Kept by",
      value: sandboxMemberName(summary.keptBy, viewerUserId),
    });
  }
  rows.push(...idleRows(summary));
  const destroyedOn = sandboxDestroyedOn(summary);
  if (destroyedOn !== null) {
    rows.push({ label: "Destroyed on", value: destroyedOn });
  }
  const frozenWord = sandboxFrozenWord(summary, input.payerLost);
  if (frozenWord !== null && summary.frozenAt !== null) {
    rows.push({
      label: frozenWord,
      value: `since ${formatSandboxDate(summary.frozenAt, true)}; destroyed on ${formatSandboxDate(frozenDestroyAt(summary.frozenAt), true)}`,
    });
  }
  if (summary.state === "failed") {
    rows.push({
      label: "Failed",
      value: sandboxFailedToStart(summary.failureCode),
    });
  }
  if (summary.guestConfigured === false) {
    rows.push({ label: "Settings", value: "didn't apply" });
  }
  rows.push({
    label: "Support reference",
    value: sandboxSupportReferenceLine(summary.failureCode, summary.id),
  });
  return rows;
}

const GESTURE_LABEL: Record<
  NonNullable<SandboxHistoryEntry["gesture"]>,
  string
> = {
  "open-terminal": "Open terminal",
  send: "Send",
  "open-files": "Open files",
};

const RESTING_STATES: ReadonlySet<string> = new Set([
  "suspending",
  "suspended",
  "stopping",
  "stopped",
  "released",
]);

/** The `outcomeDetail` of a Suspend or Stop that found the guest in use. */
const OUTCOME_GUEST_IN_USE = "busy";

/**
 * The `outcomeDetail` of a move to another machine that stopped before it
 * began, bare or followed by `:` and why.
 */
const OUTCOME_MOVE_UNARMED = "move-unarmed";

/**
 * States an operation stands in while it is still moving. It has no outcome
 * yet (a Suspend can still be refused, a create can still fail), so it is no
 * line until it lands.
 */
const MOVING_STATES: ReadonlySet<string> = new Set([
  "creating",
  "suspending",
  "stopping",
  "resuming",
  "starting",
  "destroying",
]);

/**
 * A request refused or rolled back to the state it left: a Suspend or Stop
 * that found the guest in use, a move that stopped before it began, a Resume
 * that failed back to suspended, a Start that failed back to stopped. The row
 * never moved, so the request holds no span of its own. What an earlier verb
 * names (a failed start, a create, a freeze, a cancelled wake) is never one:
 * its line keeps its own span and detail.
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
      detail === OUTCOME_GUEST_IN_USE ||
      detail === OUTCOME_MOVE_UNARMED ||
      detail.startsWith(`${OUTCOME_MOVE_UNARMED}:`))
  );
}

/** The rests a wake can fail back to, by the word History names them with. */
const FAILED_WAKE_RESTS: Partial<Record<SandboxOperation["state"], string>> = {
  suspended: "Suspended",
  stopped: "Stopped",
  released: "Released",
};

/**
 * What a request that returned unmoved says: a wake that failed back to its
 * rest says so, since the person pressed it and it did not work. The others
 * did nothing to say.
 */
function unmovedVerb(entry: SandboxOperation): string | null {
  const rest = FAILED_WAKE_RESTS[entry.state];
  return entry.outcomeCause === "failure" && rest !== undefined
    ? sandboxAfterFailedWake(rest)
    : null;
}

/** A stop nobody asked for: its node was deleted, or its provider lost it. */
function stoppedUnasked(entry: SandboxOperation): boolean {
  return (
    (entry.state === "stopping" || entry.state === "stopped") &&
    sandboxStoppedUnexpectedly(entry.outcomeDetail)
  );
}

/**
 * What a stop did: `Stopped unexpectedly` for one nobody asked for,
 * `Stopped after a failed wake` for a wake rolled back to stopped, else
 * `Stopped`.
 */
function stoppedVerb(entry: SandboxOperation): string {
  if (stoppedUnasked(entry)) return STOPPED_UNEXPECTEDLY_VERB;
  if (sandboxStoppedFromAwakeByFailure(entry)) return "Stopped";
  return entry.outcomeCause === "failure"
    ? sandboxAfterFailedWake("Stopped")
    : "Stopped";
}

/**
 * What an operation did: `Created`, `Resumed`, `Suspended`, `Stopped`, or
 * `Failed to start (SBX-0412)` for a create or a start that failed, by its
 * support reference. `null` for a request that returned unmoved and is no
 * line of its own; a cancelled wake keeps the line that says so.
 */
function operationVerb(entry: SandboxOperation): string | null {
  if (entry.outcomeDetail === SANDBOX_CAPACITY_WAIT_CANCELLED)
    return "Wake cancelled";
  if (entry.state === "failed") {
    return sandboxFailedToStart(entry.outcomeDetail);
  }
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

/**
 * Who or what started it: `by you (Open terminal)`, `after 10 idle minutes`,
 * or nothing for the control plane's own moves. A stop nobody asked for names
 * no one, even when it cut short a Resume or Suspend someone pressed.
 */
function operationCause(
  entry: SandboxHistoryEntry,
  input: SandboxDetailsInput,
): string | null {
  const { summary, viewerUserId } = input;
  if (stoppedUnasked(entry)) return null;
  if (entry.actor !== null && !sandboxStoppedFromAwakeByFailure(entry)) {
    const who = `by ${sandboxMemberName(entry.actor, viewerUserId)}`;
    return entry.gesture === null
      ? who
      : `${who} (${GESTURE_LABEL[entry.gesture]})`;
  }
  if (entry.fromState === "creating") {
    if (summary.kind === "automation") return `by ${AUTOMATIONS_STARTER}`;
    if (summary.burst) return "by an agent";
    return null;
  }
  if (entry.cause === "idle" || entry.cause === "burst-idle") {
    const idle = summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES;
    return `after ${idle} idle minutes`;
  }
  // A freeze has none: its verb is already Out of credits.
  return null;
}

/**
 * One History line: `Suspended by you until Oct 25 at 09:55 · under $0.01`,
 * `Resumed by you (Open terminal) · awake until Oct 25 at 10:01 · $0.02`, or
 * on the current operation `· resting from then` / `· awake from then`. A
 * request that returned unmoved says only what it was: its time and its
 * charge belong to the line before it.
 */
function historyEntryEvent(
  entry: SandboxHistoryEntry,
  label: string,
  input: SandboxDetailsInput,
): SandboxDetailsEvent {
  if (returnedUnmoved(entry)) return { at: entry.at, label, value: "" };
  const cause = operationCause(entry, input);
  const resting = RESTING_STATES.has(entry.state);
  const ended = entry.state === "destroying" || entry.state === "destroyed";
  const cost = formatSandboxCost(entry.millicredits);
  let span: readonly (string | null)[];
  if (entry.state === "failed" || ended) {
    span = [cause];
  } else if (entry.untilAt === null) {
    span = [cause, resting ? "resting from then" : "awake from then"];
  } else if (resting) {
    const until = `until ${formatSandboxDate(entry.untilAt, true)}`;
    span = [cause === null ? until : `${cause} ${until}`, cost];
  } else {
    span = [
      cause,
      `awake until ${formatSandboxDate(entry.untilAt, true)}`,
      cost,
    ];
  }
  return {
    at: entry.at,
    label,
    value: span.filter((part): part is string => part !== null).join(" · "),
  };
}

interface HistoryLine {
  entry: SandboxHistoryEntry;
  readonly label: string;
}

/**
 * The operations that are lines, oldest first. A request that returned
 * unmoved, and the current one while it is still moving, hands its span and
 * its charges to the last line that holds one: the awake time around a
 * refused Suspend reads as one span costing what both cost, the Suspended
 * time around a failed Resume stays one span, and a pending Suspend leaves
 * the awake line running on.
 */
function historyLines(
  history: readonly SandboxHistoryEntry[],
): readonly HistoryLine[] {
  const lines: HistoryLine[] = [];
  let spanHolder: HistoryLine | undefined;
  for (const entry of history) {
    // The cost read can lag a Cancel too: a wake still moving there has no
    // outcome yet either.
    const moving = entry.untilAt === null && MOVING_STATES.has(entry.state);
    const label = moving ? null : operationVerb(entry);
    const unmoved = moving || returnedUnmoved(entry);
    if (unmoved && spanHolder !== undefined) {
      spanHolder.entry = {
        ...spanHolder.entry,
        untilAt: entry.untilAt,
        millicredits: spanHolder.entry.millicredits + entry.millicredits,
      };
    }
    if (label === null) continue;
    const line: HistoryLine = { entry, label };
    lines.push(line);
    if (!unmoved) spanHolder = line;
  }
  return lines;
}

/** The states a row's current operation can have landed in at rest, or failed in. */
const LANDED_ROW_STATES: ReadonlySet<string> = new Set([
  "suspended",
  "stopped",
  "released",
  "failed",
]);

/**
 * A resting row's current operation, or a failed create, when no operations
 * were read, read as the operations read it once they arrive. The summary's
 * `restingSince` is set by every rest, the person's Suspend as well as the
 * idle rule's, so it names no cause. Out of credits has its own line, and an
 * operation still moving has no outcome yet.
 */
function currentOperationEvent(
  input: SandboxDetailsInput,
): SandboxDetailsEvent | null {
  const operation = input.summary.operation;
  if (
    operation === null ||
    !LANDED_ROW_STATES.has(operation.state) ||
    operation.cause === "freeze"
  )
    return null;
  // A create is drawn only when it failed: one that landed is the Created
  // line. A failure is drawn only for a create: nothing else that landed
  // failed was a start that failed.
  if ((operation.fromState === "creating") !== (operation.state === "failed"))
    return null;
  const label = operationVerb(operation);
  return label === null
    ? null
    : historyEntryEvent(
        { ...operation, untilAt: null, millicredits: 0 },
        label,
        input,
      );
}

/**
 * The Created line when no operations were read, from the row's own create
 * time. None while the create is still moving, and none for a create that
 * failed: its line is Failed to start, as in the full History.
 */
function createdEvent(input: SandboxDetailsInput): SandboxDetailsEvent | null {
  const { summary } = input;
  const operation = summary.operation;
  if (
    summary.state === "creating" ||
    (operation?.fromState === "creating" && operation.state === "failed")
  )
    return null;
  const creator = creatorName(input);
  let created = "";
  if (summary.kind === "automation") created = `by ${AUTOMATIONS_STARTER}`;
  else if (summary.burst) created = "by an agent";
  else if (creator !== null) created = `by ${creator}`;
  return { at: summary.createdAt, label: "Created", value: created };
}

function historyEvents(input: SandboxDetailsInput): SandboxDetailsEvent[] {
  const { summary, cost, viewerUserId } = input;
  // Prefer recorded operations. Older ledgers describe the timeline as segments.
  if (cost !== null && cost.history.length > 0) {
    const events = historyLines(cost.history).map(({ entry, label }) =>
      historyEntryEvent(entry, label, input),
    );
    if (summary.keptBy !== null) {
      events.push({
        at: summary.keptAt,
        label: "Kept",
        value: `by ${sandboxMemberName(summary.keptBy, viewerUserId)}`,
      });
    }
    return events.sort(byTime);
  }
  const events: SandboxDetailsEvent[] = [];
  const created = createdEvent(input);
  if (created !== null) events.push(created);
  for (const segment of cost?.segments ?? []) {
    events.push({
      at: segment.fromAt,
      label: SEGMENT_LABEL[segment.state],
      value: `until ${formatSandboxDate(segment.toAt, true)} · ${formatSandboxCost(segment.millicredits)}`,
    });
  }
  const current = currentOperationEvent(input);
  if (current !== null) events.push(current);
  if (summary.frozenAt !== null) {
    events.push({
      at: summary.frozenAt,
      label: sandboxFrozenWord(summary, input.payerLost) ?? HOST_FROZEN_WORD,
      value: "",
    });
  }
  if (summary.keptBy !== null) {
    // The summary carries no keep time, and `lastTransitionAt` moves on
    // every later transition.
    events.push({
      at: null,
      label: "Kept",
      value: `by ${sandboxMemberName(summary.keptBy, viewerUserId)}`,
    });
  }
  if (summary.destroyedAt !== null) {
    events.push({ at: summary.destroyedAt, label: "Destroyed", value: "" });
  }
  return events.sort(byTime);
}

function byTime(a: SandboxDetailsEvent, b: SandboxDetailsEvent): number {
  if (a.at === null || b.at === null) {
    return (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0);
  }
  return a.at - b.at;
}

export function sandboxDetailsEntry(
  input: SandboxDetailsInput,
): SandboxDetailsEntry {
  const status = statusRows(input);
  const history = historyEvents(input);
  return {
    kind: "sandbox",
    status,
    history,
    export: () => ({
      kind: "sandbox",
      sandboxId: input.summary.id,
      exportedAt: input.now,
      status: Object.fromEntries(exportStatusEntries(status, input.summary)),
      history: history.map((event) => ({
        at: event.at === null ? null : new Date(event.at).toISOString(),
        event: event.label,
        detail: event.value,
      })),
    }),
  };
}

/**
 * The export's status: the rows, then the raw failure code, which the rows
 * show only as its support reference.
 */
function exportStatusEntries(
  status: readonly SandboxDetailsRow[],
  summary: SandboxSummary,
): [string, string][] {
  const entries = status.map((row): [string, string] => [row.label, row.value]);
  if (summary.failureCode !== null && !sandboxWakeCancelled(summary)) {
    entries.push(["Failure code", summary.failureCode]);
  }
  return entries;
}

/**
 * Refetches the signed-in user's queries of one family and returns what they
 * answered: only answers newer than this read, so a failed refetch, or an
 * earlier account's entry, never stands in for the control plane's word.
 * `null` when the refetch failed or no query answered.
 */
async function freshAnswers(
  context: DetailsProviderContext,
  family: readonly unknown[],
  userId: string | null,
): Promise<SandboxListResponse[] | null> {
  const startedAt = Date.now();
  // The family's per-account keys end with the account service and the user.
  const filters = {
    queryKey: family,
    predicate: (query: { readonly queryKey: readonly unknown[] }) =>
      query.queryKey.length === family.length + 2 &&
      query.queryKey.at(-1) === userId,
  };
  const { queryClient } = context;
  const cache = queryClient.getQueryCache();
  const queries = cache.findAll(filters);
  try {
    const answers = await Promise.all(
      queries.map(async (query) => {
        // The old entry and this load can share a millisecond. Require an
        // update from the refetch or its own replacement before reading it.
        const updates = query.state.dataUpdateCount;
        await withListTrigger(queryClient, "sandbox-query:user-action", () =>
          queryClient.refetchQueries(
            { queryKey: query.queryKey, exact: true },
            { throwOnError: true },
          ),
        );
        if (
          cache.get(query.queryHash) !== query ||
          query.state.dataUpdateCount <= updates ||
          query.state.dataUpdatedAt < startedAt
        )
          return null;
        return queryClient.getQueryData<SandboxListResponse | null>(
          query.queryKey,
        );
      }),
    );
    const fresh = answers.filter(
      (answer) => answer !== null && answer !== undefined,
    );
    return fresh.length === 0 ? null : fresh;
  } catch {
    return null;
  }
}

/** Why the sandbox needs attention, or `null` when nothing does. */
function sandboxReason(
  summary: SandboxSummary,
  payerLost: boolean,
): string | null {
  if (summary.state === "failed") {
    return sandboxFailedToStart(summary.failureCode);
  }
  const frozenWord = sandboxFrozenWord(summary, payerLost);
  if (frozenWord !== null) return frozenWord;
  if (summary.guestConfigured === false) return "Settings didn't apply";
  return null;
}

function detailsStatus(
  summary: SandboxSummary,
  payerLost: boolean,
): DetailsStatus {
  const state =
    sandboxCapacityWait(summary) === null
      ? sandboxRowStateWord(summary)
      : WAITING_FOR_CAPACITY;
  const reason = sandboxReason(summary, payerLost);
  return {
    summary: [state, sandboxShapeLine(summary), sandboxRegionLabel(summary)]
      .filter((part): part is string => part !== null)
      .join(" · "),
    currentVersion: null,
    changedBy: null,
    changedAt: summary.lastTransitionAt,
    reason,
    hosts: [
      {
        hostId: summary.hostId,
        name: summary.displayName,
        item: null,
        state,
        reason,
        at: summary.lastTransitionAt,
        lastReportedAt: summary.lastActivityAt,
        recovery: null,
      },
    ],
  };
}

function detailsHistory(entry: SandboxDetailsEntry): DetailsHistory {
  return {
    readerScope: "full",
    // The drawer's history is timed; Kept, which carries no time, stays in
    // the Status rows.
    entries: entry.history.flatMap((event) =>
      event.at === null
        ? []
        : [
            {
              at: event.at,
              actor: null,
              operation: event.label,
              outcome: event.value,
              hosts: [],
            },
          ],
    ),
  };
}

async function readSandboxLedger(
  context: DetailsProviderContext,
  userId: string | null,
  sandboxId: string,
): Promise<SandboxCost | null> {
  const { auth, queryClient } = context;
  if (auth === null) return null;
  try {
    return await queryClient.fetchQuery(
      sandboxCostQueryOptions(auth, userId, sandboxId),
    );
  } catch {
    // The list from an older server may still carry this sandbox's ledger.
    return (
      queryClient
        .getQueryData<UserSandboxCost>(sandboxQueryKeys.costs(auth, userId))
        ?.sandboxes.find((cost) => cost.sandboxId === sandboxId) ?? null
    );
  }
}

/**
 * The Settings Details drawer's `sandbox` provider, for the sandbox
 * `subject.key` names. Every load, an export's included, refetches the
 * signed-in user's list and this sandbox's ledger, so a reader never sees
 * a row the server no longer returns or another account's ledger.
 */
export async function sandboxDetailsProvider(
  subject: DetailsSubject,
  context: DetailsProviderContext,
): Promise<DetailsEntry> {
  const viewerUserId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const [lists, cost] = await Promise.all([
    freshAnswers(context, sandboxQueryKeys.listAll(), viewerUserId),
    readSandboxLedger(context, viewerUserId, subject.key),
  ]);
  if (
    lists === null ||
    (useAuthStore.getState().contextMetadata?.userId ?? null) !== viewerUserId
  ) {
    throw new Error(SANDBOX_LIST_FAILED);
  }
  const summary = lists
    .flatMap((list) => list.sandboxes)
    .find((row) => row.id === subject.key);
  if (summary === undefined) {
    throw new Error("This sandbox is no longer listed: it was destroyed.");
  }
  const { status: signedIn, shareableTeams } = useAuthStore.getState();
  const payerLost = sandboxPayerLost(summary, signedIn, shareableTeams);
  const entry = sandboxDetailsEntry({
    summary,
    cost,
    wakeString: null,
    viewerUserId,
    // The configuration is not known here: an unnamed creator is left
    // unsaid rather than called "you".
    personal: false,
    payerLost,
    now: Date.now(),
  });
  const status = detailsStatus(summary, payerLost);
  const history = detailsHistory(entry);
  return {
    subject,
    title: summary.displayName,
    status: () => status,
    history: () => history,
    exportDiagnostics: async () => {
      // Retrieval rechecks the list, even while the drawer stays open.
      const fresh = await sandboxDetailsProvider(subject, context);
      return {
        subject,
        title: fresh.title,
        exportedAt: Date.now(),
        status: fresh.status(),
        history: fresh.history(),
      };
    },
  };
}
