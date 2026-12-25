import type { Chat, Task } from "../client";

export const panels = {
  bots: "Bots",
  artifacts: "Artifacts",
  chats: "Workers",
  threads: "Threads",
  terminals: "Terminals",
  browsers: "Browsers",
  simulators: "Mobile simulators",
  "git-diff": "Git Diff",
  "pull-requests": "Pull Requests",
  "file-tree": "File Tree",
  sharing: "Sharing",
  comments: "Comments",
};
export type Panel = keyof typeof panels;
export function sectionFor(chat: Chat): Panel {
  return chat.kind === "worker"
    ? "chats"
    : chat.kind === "thread"
      ? "threads"
      : "bots";
}

export function groupByDay(tasks: readonly Task[], now: number) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const groups: Record<string, Task[]> = {
    Pinned: [],
    Today: [],
    Yesterday: [],
    Earlier: [],
  };
  for (const item of tasks) {
    const time = item.recentAt ?? item.updatedAt ?? 0;
    const label = item.pinned
      ? "Pinned"
      : time >= today.getTime()
        ? "Today"
        : time >= yesterday.getTime()
          ? "Yesterday"
          : "Earlier";
    groups[label].push(item);
  }
  return Object.entries(groups)
    .filter(([, rows]) => rows.length)
    .map(([title, data]) => ({ title, data }));
}

export function mergeRows<T extends { id: string }>(
  rows: readonly T[],
  added: readonly T[],
): T[] {
  return Array.from(
    new Map([...rows, ...added].map((item) => [item.id, item])).values(),
  );
}

// A later navigation or query supersedes an in-flight host read.
export function createRequestTracker() {
  let version = 0;
  return {
    start() {
      const current = ++version;
      return () => version === current;
    },
    cancel() {
      version++;
    },
  };
}
