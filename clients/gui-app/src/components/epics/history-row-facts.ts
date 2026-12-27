import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import {
  historyPullRequestQueryNumber,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { namesHostOutsideSurface } from "@/components/epics/sweep-host-model";
import { compareLabels } from "@/components/organization/label-order";

/**
 * The one label a row names, and how many more the task has: one of the labels
 * being filtered on when the task has it, else the first in the order every
 * surface draws them.
 */
export function historyRowLabel(
  labels: ReadonlyArray<LabelDefinition>,
  filteredNames: ReadonlyArray<string>,
): { readonly label: LabelDefinition; readonly others: number } | null {
  if (labels.length === 0) return null;
  const ordered = [...labels].sort(compareLabels);
  const filtered = new Set(filteredNames.map(labelNameKey));
  const matched = ordered.find((label) =>
    filtered.has(labelNameKey(label.name)),
  );
  return { label: matched ?? ordered[0], others: labels.length - 1 };
}

/** Whether a task can have labels, a type and a team: not a phase, a local task or a deleted one. */
export function historyItemIsOrganizable(item: HistoryItem): boolean {
  return (
    item.taskType !== "phase" &&
    item.isLocalHome !== true &&
    item.isPreservedOrphan !== true
  );
}

/**
 * Whether a row offers Sweep: for any worktree this host lists for the task, or
 * a chat on a machine it does not list. The dialog asks which host and proves
 * each worktree itself, so the row only hints that there is something to sweep.
 */
export function canSweepHistoryRow(row: {
  readonly item: HistoryItem;
  readonly worktrees: readonly WorktreeHostEntryV12[] | undefined;
  readonly surfaceHostId: string | null;
}): boolean {
  return (
    row.item.taskType !== "phase" &&
    ((row.worktrees?.length ?? 0) > 0 ||
      namesHostOutsideSurface({
        hostIds: row.item.chatHostIds,
        surfaceHostId: row.surfaceHostId,
      }))
  );
}

/** `owner/repo` as a row names it. */
export function historyRepoName(repo: string): string {
  return repo.slice(repo.lastIndexOf("/") + 1);
}

export interface HistorySearchMatch {
  readonly field: "Branch" | "Pull request" | "Repository";
  readonly text: string;
}

/**
 * What a search found in a task whose title does not have it, or null when the
 * title does or the row cannot tell.
 */
export function historySearchMatch(
  item: HistoryItem,
  query: string,
): HistorySearchMatch | null {
  const wanted = query.trim().toLowerCase();
  if (wanted.length === 0) return null;
  const has = (text: string): boolean => text.toLowerCase().includes(wanted);
  if (has(historyItemDisplayTitle(item))) return null;
  const branch = item.worktreeBranches.find(has);
  if (branch !== undefined) return { field: "Branch", text: branch };
  const pullRequest = historyPullRequestQueryNumber(query);
  if (
    pullRequest !== null &&
    item.pullRequestNumbers.includes(String(pullRequest))
  ) {
    return { field: "Pull request", text: `#${pullRequest}` };
  }
  const repo = item.linkedRepos.find(has);
  if (repo === undefined) return null;
  const name = historyRepoName(repo);
  return { field: "Repository", text: has(name) ? name : repo };
}

/** `text` split around the first place `query` is found in it. */
export function splitAtMatch(
  text: string,
  query: string,
): {
  readonly before: string;
  readonly match: string;
  readonly after: string;
} {
  // "PR #7431" finds the "#7431" the row shows.
  const number = historyPullRequestQueryNumber(query);
  const wanted = [query.trim(), ...(number === null ? [] : [String(number)])];
  for (const candidate of wanted) {
    if (candidate.length === 0) continue;
    // Not `toLowerCase`: that can change a text's length, and so its offsets.
    const found = new RegExp(escapeRegExp(candidate), "iu").exec(text);
    if (found === null) continue;
    const [match] = found;
    return {
      before: text.slice(0, found.index),
      match,
      after: text.slice(found.index + match.length),
    };
  }
  return { before: text, match: "", after: "" };
}

function escapeRegExp(value: string): string {
  return value.replace(/[$()*+./?[\\\]^{|}]/g, "\\$&");
}
