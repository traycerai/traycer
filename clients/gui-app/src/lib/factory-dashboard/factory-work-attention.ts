import {
  WORK_ITEM_ATTENTION_REASONS,
  type FactoryWorkLabel,
  type HostWorkItemsAttentionResponse,
  type WorkItemAttentionReason,
  type WorkItemHistoryEntry,
} from "@traycer/protocol/host/factory-dashboard";
import {
  formatCount,
  workLabelTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";

export type AttentionCounts = HostWorkItemsAttentionResponse["counts"];
export type AttentionRow = HostWorkItemsAttentionResponse["items"][number];

/** The queue's first page and each "Show more" after it. */
export const ATTENTION_PAGE_SIZE = 10;

const DAY_MS = 86_400_000;

export function staleAfterDays(staleAfterMs: number): number {
  return Math.max(1, Math.round(staleAfterMs / DAY_MS));
}

function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

export function attentionCount(
  counts: AttentionCounts,
  reason: WorkItemAttentionReason,
): number {
  switch (reason) {
    case "confirmed_open":
      return counts.confirmedOpen;
    case "pending_report":
      return counts.pendingReport;
    case "stale":
      return counts.stale;
  }
}

/**
 * A count chip's words. Every count is of distinct items, never of reports:
 * one item with three open defects counts once.
 */
export function attentionCountLabel(
  reason: WorkItemAttentionReason,
  count: number,
  staleDays: number,
): string {
  const items = plural(count, "item", "items");
  switch (reason) {
    case "confirmed_open":
      return `${items} with open defects`;
    case "pending_report":
      return `${items} with pending reports`;
    case "stale":
      return `${items} unchanged ${String(staleDays)}+ days`;
  }
}

interface AttentionReasonBadge {
  readonly label: string;
  readonly variant: "destructive" | "warning" | "muted";
}

export function attentionReasonBadge(
  reason: WorkItemAttentionReason,
  staleDays: number,
): AttentionReasonBadge {
  switch (reason) {
    case "confirmed_open":
      return { label: "Open defect", variant: "destructive" };
    case "pending_report":
      return { label: "Pending report", variant: "warning" };
    case "stale":
      return {
        label: `Unchanged ${String(staleDays)}+ days`,
        variant: "muted",
      };
  }
}

/**
 * What the queue covers. It ignores the period on purpose: an old defect
 * still needs its owner. Work labels do narrow it, and it says which.
 */
export function attentionScopeNote(
  labels: readonly FactoryWorkLabel[],
): string {
  if (labels.length === 0) return "Across all dates.";
  const named = labels.map(workLabelTitle).join(" and ");
  return `Across all dates. Only items labelled ${named}.`;
}

/** How much of the queue is on screen, so a first page never reads as all. */
export function attentionShownLabel(shown: number, total: number): string {
  if (shown >= total) return plural(total, "item", "items");
  return `Showing ${formatCount(shown)} of ${formatCount(total)}`;
}

/** Rows across pages, each item once: a later page never repeats a row. */
export function mergeAttentionPages(
  pages: readonly (HostWorkItemsAttentionResponse | undefined)[],
): readonly AttentionRow[] {
  const seen = new Set<string>();
  const rows: AttentionRow[] = [];
  for (const page of pages) {
    for (const row of page?.items ?? []) {
      if (seen.has(row.item.itemId)) continue;
      seen.add(row.item.itemId);
      rows.push(row);
    }
  }
  return rows;
}

const TRANSITION_LABELS: Readonly<
  Record<WorkItemHistoryEntry["transition"], string>
> = {
  register: "Registered",
  deliver: "Delivered",
  iterate: "Revised",
  labels: "Labels changed",
  report: "Defect reported",
  confirm: "Defect confirmed",
  dismiss: "Report dismissed",
  resolve: "Defect resolved",
  recall: "Recalled",
};

/** A change in the item's history, in the words of what it did. */
export function historyTransitionLabel(entry: WorkItemHistoryEntry): string {
  if (entry.transition === "register" && entry.statusAfter === "draft") {
    return "Started as a draft";
  }
  if (entry.transition === "iterate" && entry.statusAfter === "revising") {
    return "Revision started";
  }
  return TRANSITION_LABELS[entry.transition];
}

const ACTOR_NAMES: Readonly<Record<WorkItemHistoryEntry["actorKind"], string>> =
  {
    bot: "a bot",
    thread: "a thread",
    worker: "a worker",
    person: "a person",
  };

/** Who made a change: an actor from another task is named only as that. */
export function historyActorLabel(
  entry: WorkItemHistoryEntry,
  epicId: string,
): string {
  if (entry.actorEpicId !== epicId) return "another task";
  return ACTOR_NAMES[entry.actorKind];
}

/** Said when the host kept only the newest changes. */
export function historyShownNote(shown: number, total: number): string | null {
  if (total <= shown) return null;
  return `Showing the latest ${formatCount(shown)} of ${formatCount(total)} changes.`;
}

const CHANGE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const CHANGE_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

export function formatChangeTime(at: number): string {
  return CHANGE_TIME_FORMAT.format(at);
}

/**
 * Since when a row has waited, named for the reason the host ranked it by:
 * its most urgent reason among those asked for.
 */
export function attentionWaitingLabel(
  row: AttentionRow,
  requested: WorkItemAttentionReason | null,
): string {
  const ranked = WORK_ITEM_ATTENTION_REASONS.find(
    (reason) =>
      row.reasons.includes(reason) &&
      (requested === null || requested === reason),
  );
  const date = CHANGE_DATE_FORMAT.format(row.waitingSince);
  switch (ranked) {
    case "confirmed_open":
      return `Defect confirmed ${date}`;
    case "pending_report":
      return `Reported ${date}`;
    case "stale":
    case undefined:
      return `Last changed ${date}`;
  }
}
