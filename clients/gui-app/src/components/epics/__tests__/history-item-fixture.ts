import type { HistoryItem } from "@/components/home/data/home-page.data";

/** One of the viewer's own cloud tasks, with no agent anywhere. */
export function historyTask(
  epicId: string,
  title: string,
  overrides: Partial<HistoryItem>,
): HistoryItem {
  return {
    listedByPeerId: "host-test",
    id: `history-${epicId}`,
    epicId,
    taskType: "epic",
    title,
    initialUserPrompt: "",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    updatedLabel: "about 2 hours ago",
    updatedBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: [],
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
    ...overrides,
  };
}
