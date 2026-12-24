import type {
  HostWorkItemsReadResponseV11,
  WorkItemHistoryEntryV11,
  WorkItemReport,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";

/** Who did it, as far as the reader may know. */
export interface TimelineActor {
  /** The agent's own task; `null` where the reader may not know it. */
  readonly epicId: string | null;
  readonly agentId: string | null;
  /** What to call it when its name cannot be read. */
  readonly fallback: string;
}

/** One line of an item's history: `lead by actor tail`. */
export interface TimelineStep {
  readonly key: string;
  readonly at: number;
  readonly when: string;
  readonly defect: boolean;
  readonly lead: string;
  readonly actor: TimelineActor | null;
  readonly tail: string;
  /** The reporter's own words; `null` where the computer sends none. */
  readonly reason: string | null;
}

const ACTOR_NAMES: Readonly<
  Record<WorkItemHistoryEntryV11["actorKind"], string>
> = {
  bot: "a bot",
  thread: "a thread",
  worker: "a worker",
  person: "a person",
};

function timelineActor(
  actor: {
    readonly epicId: string | null;
    readonly agentId: string | null;
    readonly kind: WorkItemHistoryEntryV11["actorKind"];
  },
  epicId: string,
): TimelineActor {
  return {
    epicId: actor.epicId,
    agentId: actor.agentId,
    fallback:
      actor.epicId === epicId ? ACTOR_NAMES[actor.kind] : "another task",
  };
}

function entryActor(
  entry: WorkItemHistoryEntryV11,
  epicId: string,
): TimelineActor {
  return timelineActor(
    {
      epicId: entry.actorEpicId,
      agentId: entry.actorAgentId,
      kind: entry.actorKind,
    },
    epicId,
  );
}

/** What an entry other than a counted revision did; `null` leaves it out. */
function entryLead(
  entry: WorkItemHistoryEntryV11,
  reported: boolean,
): string | null {
  switch (entry.transition) {
    case "register":
      return entry.statusAfter === "draft" ? "Started as a draft" : "Delivered";
    case "deliver":
      return "Delivered";
    case "iterate":
    case "labels":
      return null;
    case "report":
      return reported ? null : "Defect reported";
    case "confirm":
      return reported ? null : "Defect confirmed";
    case "resolve":
      return reported ? null : "Defect fixed";
    case "dismiss":
      return "Report dismissed";
    case "recall":
      return "Recalled";
  }
}

function entryStep(
  entry: WorkItemHistoryEntryV11,
  epicId: string,
  reported: boolean,
): TimelineStep | null {
  const lead = entryLead(entry, reported);
  if (lead === null) return null;
  return {
    key: `change-${String(entry.version)}`,
    at: entry.occurredAt,
    when: formatChangeTime(entry.occurredAt),
    defect: entry.transition === "report",
    lead,
    actor: entryActor(entry, epicId),
    tail: "",
    reason: null,
  };
}

function reportStep(report: WorkItemReport, epicId: string): TimelineStep {
  return {
    key: `report-${report.reportId}`,
    at: report.reportedAt,
    when: formatChangeTime(report.reportedAt),
    defect: true,
    lead: "Defect reported",
    actor: timelineActor(report.reporter, epicId),
    tail: "",
    reason: report.reason,
  };
}

/** The revisions between two other changes, as one line. */
function revisionsStep(
  revisions: readonly WorkItemHistoryEntryV11[],
): TimelineStep {
  const [first] = revisions;
  const last = revisions[revisions.length - 1];
  const count = revisions.length;
  return {
    key: `revisions-${String(first.version)}`,
    at: first.occurredAt,
    when:
      count === 1
        ? formatChangeTime(first.occurredAt)
        : formatDays(first.occurredAt, last.occurredAt),
    defect: false,
    lead: count === 1 ? "Revised" : `Revised ${formatCount(count)} times`,
    actor: null,
    tail: "",
    reason: null,
  };
}

interface Fix {
  readonly step: TimelineStep;
  /**
   * The revision that fixed it, which the fix speaks for: the one the report
   * names, else the only one since the report; with several and none named,
   * the fix names none.
   */
  readonly revision: WorkItemHistoryEntryV11 | null;
}

function fixOf(
  report: WorkItemReport,
  resolvedAt: number,
  data: HostWorkItemsReadResponseV11,
): Fix {
  const { item, history } = data;
  const epicId = item.producer.epicId;
  const revisions = history.filter((entry) => entry.iterationCounted);
  const { ref } = report;
  const named =
    ref === null
      ? undefined
      : revisions.find(
          (entry) =>
            entry.ref !== null &&
            JSON.stringify(entry.ref) === JSON.stringify(ref),
        );
  const since = revisions.filter(
    (entry) =>
      entry.occurredAt >= report.reportedAt && entry.occurredAt <= resolvedAt,
  );
  const revision = named ?? (since.length === 1 ? since[0] : null);
  const after =
    revision === null
      ? []
      : revisions.filter((entry) => entry.version > revision.version);
  const resolved = history.find(
    (entry) =>
      entry.transition === "resolve" && entry.occurredAt === resolvedAt,
  );
  return {
    step: {
      key: `fixed-${report.reportId}`,
      at: resolvedAt,
      when: formatChangeTime(resolvedAt),
      defect: false,
      lead: "Fixed",
      actor: resolved === undefined ? null : entryActor(resolved, epicId),
      tail:
        revision === null
          ? ""
          : ` in revision ${formatCount(item.iterationCount - after.length)}`,
      reason: null,
    },
    revision,
  };
}

const BEING_REVISED = "Being revised.";

/**
 * The revision being made now, which counts from its start, where the line
 * for now tells it; under an open defect that line tells the defect.
 */
function runningRevision(
  data: HostWorkItemsReadResponseV11,
): WorkItemHistoryEntryV11 | undefined {
  if (workItemNow(data.item) !== BEING_REVISED) return undefined;
  return data.history.findLast(
    (entry) => entry.iterationCounted && entry.statusAfter === "revising",
  );
}

/**
 * An item's history oldest first, as a person tells it. Revisions with nothing
 * between them are one line; one that fixed a defect is told by the fix, and
 * one still being made by where the item stands.
 * The reports tell their own half; without them, from an older computer, the
 * history's entries stand in and say no reason.
 */
export function workItemTimeline(
  data: HostWorkItemsReadResponseV11,
): readonly TimelineStep[] {
  const { item, history, reports } = data;
  const epicId = item.producer.epicId;
  const fixes = (reports ?? []).flatMap((report) =>
    report.resolvedAt === null ? [] : [fixOf(report, report.resolvedAt, data)],
  );
  const toldElsewhere = new Set([
    ...fixes.map((fix) => fix.revision?.version),
    runningRevision(data)?.version,
  ]);
  const told = [
    ...history.flatMap((entry) => {
      if (entry.iterationCounted) return [];
      const step = entryStep(entry, epicId, reports !== null);
      return step === null ? [] : [step];
    }),
    ...(reports ?? []).map((report) => reportStep(report, epicId)),
    ...fixes.map((fix) => fix.step),
  ].sort((a, b) => a.at - b.at);
  const revisions = history.filter(
    (entry) => entry.iterationCounted && !toldElsewhere.has(entry.version),
  );
  const between = told.map((step, index) =>
    revisions.filter(
      (entry) =>
        entry.occurredAt < step.at &&
        (index === 0 || entry.occurredAt >= told[index - 1].at),
    ),
  );
  const last = told.at(-1);
  const trailing = revisions.filter(
    (entry) => last === undefined || entry.occurredAt >= last.at,
  );
  return [
    ...told.flatMap((step, index) =>
      between[index].length === 0
        ? [step]
        : [revisionsStep(between[index]), step],
    ),
    ...(trailing.length === 0 ? [] : [revisionsStep(trailing)]),
  ];
}

/** Where the item stands when that is not simply delivered. */
export function workItemNow(item: WorkItemSummary): string | null {
  const { confirmedOpen, pending, resolved, dismissed } = item.reports;
  const every = confirmedOpen + pending + resolved + dismissed;
  if (confirmedOpen > 0) {
    if (every === 1) return "Not fixed yet.";
    return `${formatCount(confirmedOpen)} ${confirmedOpen === 1 ? "defect" : "defects"} not fixed yet.`;
  }
  if (pending > 0) {
    if (every === 1) return "Not confirmed yet.";
    return `${formatCount(pending)} ${pending === 1 ? "report" : "reports"} not confirmed yet.`;
  }
  switch (item.status) {
    case "draft":
      return "Not delivered yet.";
    case "revising":
      return BEING_REVISED;
    case "delivered":
    case "recalled":
      return null;
  }
}

/** Said when the host kept only the newest changes. */
export function historyShownNote(shown: number, total: number): string | null {
  if (total <= shown) return null;
  return `Showing the latest ${formatCount(shown)} of ${formatCount(total)} changes.`;
}

const TIME_OF_DAY = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
} as const;
const CHANGE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", TIME_OF_DAY);
const CHANGE_TIME_WITH_YEAR_FORMAT = new Intl.DateTimeFormat("en-US", {
  ...TIME_OF_DAY,
  year: "numeric",
});
const DAYS_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** A change's time, with its year once that is not this one. */
export function formatChangeTime(at: number): string {
  const thisYear = new Date(at).getFullYear() === new Date().getFullYear();
  return (thisYear ? CHANGE_TIME_FORMAT : CHANGE_TIME_WITH_YEAR_FORMAT).format(
    at,
  );
}

/** `Dec 20`, or `Dec 18 – 20` when the changes span days. */
function formatDays(from: number, to: number): string {
  return DAYS_FORMAT.formatRange(from, to);
}
