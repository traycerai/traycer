import type {
  FactoryWorkItemKind,
  WorkItemStatus,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";

const KIND_NAMES: Readonly<Record<FactoryWorkItemKind, string>> = {
  pull_request: "Pull request",
  review: "Review",
  artifact: "Artifact",
  answer: "Answer",
  other: "Other",
};

const STATUS_NAMES: Readonly<Record<WorkItemStatus, string | null>> = {
  draft: "Draft",
  delivered: null,
  revising: "Revising",
  recalled: "Recalled",
};

const AGENT_KIND_NAMES: Readonly<
  Record<WorkItemSummary["producer"]["agentKind"], string>
> = {
  bot: "Bot",
  thread: "Thread",
  worker: "Worker",
  person: "Person",
};

/** The item's kind, and its state unless it is simply delivered. */
export function workItemSubtitle(item: WorkItemSummary): string {
  const status = STATUS_NAMES[item.status];
  return status === null
    ? KIND_NAMES[item.kind]
    : `${KIND_NAMES[item.kind]} · ${status}`;
}

/** What produced the item, and whether it was another task. */
export function producerFallback(
  item: WorkItemSummary,
  epicId: string,
): string {
  if (item.producer.epicId !== epicId) return "Another task";
  return AGENT_KIND_NAMES[item.producer.agentKind];
}

const DELIVERED_DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** The day an item was first delivered, as its reader's calendar has it. */
export function formatDeliveredDay(at: number): string {
  return DELIVERED_DAY_FORMAT.format(at);
}
