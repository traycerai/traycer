import type { HistoryItem } from "@/components/home/data/home-page.data";

/** A History row's item: the viewer's own, unpinned cloud task. */
export function historyItem(overrides: Partial<HistoryItem>): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: "history-epic-1",
    epicId: "epic-from-history",
    taskType: "epic",
    title: "Open from landing",
    initialUserPrompt: "",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    updatedLabel: "about 2 hours ago",
    updatedBucket: "today",
    recentAtMs: 1_700_000_000_000,
    recentLabel: "about 2 hours ago",
    recentBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
    ...overrides,
  };
}

/** One of the viewer's own cloud tasks, with no agent anywhere. */
export function historyTask(
  epicId: string,
  title: string,
  overrides: Partial<HistoryItem>,
): HistoryItem {
  return historyItem({
    listedByPeerId: "host-test",
    id: `history-${epicId}`,
    epicId,
    title,
    chatHostIds: [],
    ...overrides,
  });
}
