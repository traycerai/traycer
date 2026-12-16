import type {
  FactoryWorkItemKind,
  HostWorkItemsListResponse,
  WorkItemQuality,
  WorkItemStatus,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { formatCount } from "@/lib/factory-dashboard/factory-dashboard-model";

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

export interface WorkItemQualityBadge {
  readonly label: string;
  readonly variant: "destructive" | "warning" | "info" | "muted";
}

const QUALITY_BADGES: Readonly<
  Record<Exclude<WorkItemQuality, "none">, WorkItemQualityBadge>
> = {
  confirmed_open: { label: "Defect open", variant: "destructive" },
  reported: { label: "Reported", variant: "warning" },
  resolved: { label: "Defect resolved", variant: "info" },
  dismissed: { label: "Dismissed", variant: "muted" },
};

/** The item's kind, and its state unless it is simply delivered. */
export function workItemSubtitle(item: WorkItemSummary): string {
  const status = STATUS_NAMES[item.status];
  return status === null
    ? KIND_NAMES[item.kind]
    : `${KIND_NAMES[item.kind]} · ${status}`;
}

export function workItemQualityBadge(
  quality: WorkItemQuality,
): WorkItemQualityBadge | null {
  return quality === "none" ? null : QUALITY_BADGES[quality];
}

/** What produced the item, and whether it was another task. */
export function producerFallback(
  item: WorkItemSummary,
  epicId: string,
): string {
  if (item.producer.epicId !== epicId) return "Another task";
  return AGENT_KIND_NAMES[item.producer.agentKind];
}

/** How many items the list holds, or that it shows the latest of more. */
export function recentWorkCountLabel(data: HostWorkItemsListResponse): string {
  const count = data.items.length;
  if (data.nextCursor !== null) return `Latest ${formatCount(count)}`;
  return `${formatCount(count)} ${count === 1 ? "item" : "items"}`;
}
