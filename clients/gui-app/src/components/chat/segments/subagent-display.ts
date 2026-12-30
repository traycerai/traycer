import { rowWorkers } from "@/stores/chats/subagent-rows";
// Shared subagent display helpers consumed by BOTH the subagent renderer
// (`subagent-segment.tsx`) and the chat search projection (`chat-find.ts`).
// Keeping a single source means what the projection indexes can't drift from
// what the card actually renders (the previous duplication did exactly that).

import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  backgroundSectionCounts,
  buildBackgroundTree,
  buildRememberedBackgroundNodes,
  dedupeByTaskId,
} from "@/lib/chat/background-item-tree";
import type {
  ChatMessage as ChatMessageModel,
  SubagentChildSegment,
  SubagentSegment,
} from "@/stores/composer/chat-store";

export interface ProgressUpdateItem {
  readonly key: string;
  readonly text: string;
}

/**
 * The Result panel's presence rule: hidden whenever the card has at least one
 * child TEXT block, shown otherwise. Presence, never text comparison - the
 * result is the last all-text MESSAGE while a child is one BLOCK, and the same
 * text also comes back as the spawn tool's result under the CLI's hand-back
 * header, so any equality test breaks on whitespace or a multi-block final and
 * draws the answer twice. A browser-session row is a text block that carries no
 * prose, so it does not count.
 */
export function subagentHasChildText(
  children: ReadonlyArray<SubagentChildSegment>,
): boolean {
  return children.some(
    (child) => child.kind === "text" && child.browserSession === undefined,
  );
}

/**
 * The progress timeline a card draws: its lines minus every line whose trimmed
 * text is a child text block's trimmed text (an import records the subagent's
 * prose as progress too, and that prose now renders in the child list), then
 * adjacent-deduped. A line that matches no child - a model-authored summary -
 * stays. Which lines are per-tool noise is decided at the host, where the
 * provenance exists; this removes only what the child list already shows.
 */
export function subagentProgressItems(
  progressUpdates: ReadonlyArray<string>,
  children: ReadonlyArray<SubagentChildSegment>,
): ReadonlyArray<ProgressUpdateItem> {
  const childTexts = new Set(
    children.flatMap((child) =>
      child.kind === "text" ? [child.markdown.trim()] : [],
    ),
  );
  if (childTexts.size === 0) {
    return adjacentDedupedProgressItems(progressUpdates);
  }
  return adjacentDedupedProgressItems(
    progressUpdates.filter((update) => !childTexts.has(update.trim())),
  );
}

/**
 * Every card from the transcript root down to the card `id` names - the
 * open-as-chat breadcrumb trail - or `null` when no rendered row holds it
 * (the row left the loaded window, or the chat moved on).
 */
export function subagentCardPath(
  messages: ReadonlyArray<ChatMessageModel>,
  id: string,
): ReadonlyArray<SubagentSegment> | null {
  for (const message of messages) {
    const path = rowWorkers(message).paths.get(id);
    if (path) return path;
  }
  return null;
}

/** The name a card is called by wherever it stands for a whole conversation. */
export function subagentCardName(card: SubagentSegment): string {
  return cleanSubagentNotificationText(card.name) ?? "Subagent";
}

/**
 * How much running background work belongs to `card`: what the subagent
 * started, at any depth. The card's own item is not part of it - that row is
 * the subagent itself.
 *
 * Two signals decide ownership, because no harness fills in both. An item is
 * the card's when its block is drawn inside the card's conversation (Codex
 * reports every item as a root, so the transcript is the only place its owner
 * is written), or when its `parentTaskId` chain reaches one that is, or
 * reaches the card (a nested Claude agent's own work, which need not have a
 * row here).
 *
 * Counted by the Background header's own function over the owned items alone,
 * so the unit is the header's: one per group with something running in it. An
 * agent and the commands under it are one, and a scheduled wake or cron job
 * is waiting, not running.
 */
export function subagentOwnedBackgroundItemCount(
  card: SubagentSegment,
  items: ReadonlyArray<BackgroundItem>,
): number {
  const ownedBlockIds = new Set<string>();
  collectChildBlockIds(card.children, ownedBlockIds);
  const deduped = dedupeByTaskId(items);
  const itemByTaskId = new Map(deduped.map((item) => [item.taskId, item]));
  const ownedByBlock = (item: BackgroundItem): boolean =>
    ownedBlockIds.has(item.blockId) &&
    (card.sourceMessageId === undefined || needsBlockOwner(item, itemByTaskId));
  const owned = (item: BackgroundItem): boolean => {
    if (ownedByBlock(item)) return true;
    const visited = new Set<string>([item.taskId]);
    let parentTaskId = item.parentTaskId;
    while (parentTaskId !== null && !visited.has(parentTaskId)) {
      const parent = itemByTaskId.get(parentTaskId);
      if (parent === undefined) return false;
      const isCard =
        parent.blockId === card.id &&
        (card.sourceMessageId === undefined || parent.kind === "subagent");
      if (isCard || ownedByBlock(parent)) {
        return true;
      }
      visited.add(parentTaskId);
      parentTaskId = parent.parentTaskId;
    }
    return false;
  };
  const ownedItems = deduped.filter(owned);
  const ownedTaskIds = new Set(ownedItems.map((item) => item.taskId));
  // A listed parent outside the owned set is the card itself or an ancestor of
  // it: for this count the item is a root, not a member of that parent's
  // group. A parent that has left the list keeps its children grouped, as the
  // header groups them under the row it remembers.
  const rooted = ownedItems.map((item) =>
    item.parentTaskId === null ||
    ownedTaskIds.has(item.parentTaskId) ||
    !itemByTaskId.has(item.parentTaskId)
      ? item
      : { ...item, parentTaskId: null },
  );
  return backgroundSectionCounts({
    tree: buildBackgroundTree(
      rooted,
      buildRememberedBackgroundNodes(rooted, new Map()),
    ),
    runningManagedCommandIds: [],
    heldManagedCommandIds: [],
    portForwardCount: 0,
  }).runningCount;
}

// Listed workers take precedence. A completed ancestor may have left the
// list, leaving only the child's block as evidence of who started the job.
function needsBlockOwner(
  item: BackgroundItem,
  listed: ReadonlyMap<string, BackgroundItem>,
): boolean {
  if (item.parentTaskId === null) return true;
  let id: string | null = item.parentTaskId;
  const visited = new Set<string>();
  while (id !== null && !visited.has(id)) {
    visited.add(id);
    const parent = listed.get(id);
    if (!parent) return true;
    if (parent.kind === "subagent") return false;
    id = parent.parentTaskId;
  }
  // A chain of commands can reach a root without naming a worker.
  // A non-null id here means the chain looped instead.
  return id === null;
}

/** A listed parent decides ownership. Without one the bare child id
 * must have at most one owner across the loaded conversations. */
export function unambiguousBackgroundItems(
  messages: readonly ChatMessageModel[],
  items: readonly BackgroundItem[],
): readonly BackgroundItem[] {
  const listed = new Map(items.map((item) => [item.taskId, item]));
  return items.filter((item) => {
    if (!needsBlockOwner(item, listed)) return true;
    let found = false;
    for (const row of messages) {
      const owner = rowWorkers(row).owners.get(item.blockId);
      if (owner === undefined) continue;
      if (owner === null || found) return false;
      found = true;
    }
    return true;
  });
}

function collectChildBlockIds(
  children: ReadonlyArray<SubagentChildSegment>,
  into: Set<string>,
): void {
  for (const child of children) {
    into.add(child.id);
    if (child.kind === "subagent") collectChildBlockIds(child.children, into);
  }
}

/**
 * Strip Traycer task-notification wrapper markup from a subagent name / type /
 * task string, returning the human-readable inner text (or null when empty).
 * Plain strings pass through trimmed.
 */
export function cleanSubagentNotificationText(
  input: string | null,
): string | null {
  if (input === null) return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  if (!trimmed.toLowerCase().includes("<task-notification")) return trimmed;
  const message =
    extractTagText(trimmed, "message") ??
    extractTagText(trimmed, "prompt") ??
    extractTagText(trimmed, "task") ??
    extractTagText(trimmed, "summary") ??
    extractTagText(trimmed, "task-notification");
  const cleaned = stripMonitorEventPrefix(
    message ?? stripTaskNotificationMarkup(trimmed),
  ).trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Collapse runs of adjacent identical progress lines into one item, mirroring
 * exactly what the rendered progress list shows. Each surviving line gets a
 * stable key (content hash + nth-occurrence) so React reconciles in place.
 */
export function adjacentDedupedProgressItems(
  progressUpdates: ReadonlyArray<string>,
): ReadonlyArray<ProgressUpdateItem> {
  const seenCounts = new Map<string, number>();
  return progressUpdates.reduce<ProgressUpdateItem[]>((acc, update) => {
    if (acc.at(-1)?.text !== update) {
      const count = (seenCounts.get(update) ?? 0) + 1;
      seenCounts.set(update, count);
      acc.push({
        key: `${stableProgressUpdateHash(update)}:${count}`,
        text: update,
      });
    }
    return acc;
  }, []);
}

function extractTagText(input: string, tagName: string): string | null {
  const match = new RegExp(
    `<${tagName}\\b[^>]*>([\\s\\S]*?)</${tagName}>`,
    "i",
  ).exec(input);
  if (match === null) return null;
  const value = match[1].trim();
  return value.length > 0 ? value : null;
}

function stripTaskNotificationMarkup(input: string): string {
  return input
    .replace(/<task-id>[\s\S]*?<\/task-id>/gi, "")
    .replace(/<task-notification\b[^>]*>/gi, "")
    .replace(/<\/task-notification>/gi, "")
    .replace(/<\/?(summary|message|prompt|task)>/gi, "");
}

function stripMonitorEventPrefix(input: string): string {
  return input.replace(/^Monitor event:\s*/i, "");
}

function stableProgressUpdateHash(update: string): string {
  let hash = 0;
  for (const char of update) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash.toString(36);
}
