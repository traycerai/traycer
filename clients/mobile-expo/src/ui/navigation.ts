import type { Task, Chat } from "../client";

export const panels = {
  bots: "Bots",
  artifacts: "Artifacts",
  chats: "Workers",
  threads: "Threads",
  skills: "Skills",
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
export type Page =
  | { type: "history" | "notifications" }
  | { type: "settings"; section?: "Overview" | "Usage" }
  | { type: "task"; task: Task; chat: Chat | null; panel: Panel }
  | {
      type: "create";
      kind: "task" | "factory" | "bot" | "worker";
      task: Task | null;
    };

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

export interface Trail {
  pages: Page[];
  index: number;
}
export function visit(state: Trail, page: Page): Trail {
  const current = state.pages[state.index];
  // Returning to a completed creation form can issue a second create.
  const replace =
    (current.type === "create" && current.kind !== "task") ||
    (page.type === current.type && page.type !== "task");
  const pages = state.pages
    .slice(0, state.index + (replace ? 0 : 1))
    .slice(-49);
  return { pages: [...pages, page], index: pages.length };
}
export function closeTask(state: Trail, id: string): Trail {
  const pages = state.pages.filter(
    (page) => !("task" in page && page.task?.id === id),
  );
  const current = state.pages[state.index];
  const index = pages.indexOf(current);
  if (index >= 0) return { pages, index };
  const previous = state.pages
    .slice(0, state.index)
    .reverse()
    .find((page) => page.type === "task" && page.task.id !== id);
  const next = previous ?? pages.find((page) => page.type === "task");
  if (next) return { pages, index: pages.indexOf(next) };
  return { pages: [{ type: "create", kind: "task", task: null }], index: 0 };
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
