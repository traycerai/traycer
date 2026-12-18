import type { WorkItemHistoryEntry } from "@traycer/protocol/host/factory-dashboard";
import { formatCount } from "@/lib/factory-dashboard/factory-dashboard-model";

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

export function formatChangeTime(at: number): string {
  return CHANGE_TIME_FORMAT.format(at);
}
