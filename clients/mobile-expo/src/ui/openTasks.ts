import { taskFromRow } from "../live/tasks";
import * as SecureStore from "expo-secure-store";
import type { ComputerClient, Task } from "../client";
import type { Page } from "./navigation";
import { readSession, resumePage, type Saved } from "./startup";

const key = "lab.openTasks.v1";
export function loadSession(userId: string | null) {
  if (!userId) return null;
  try {
    return readSession(SecureStore.getItem(key), userId);
  } catch {
    return null;
  }
}

export interface InitialWorkspace {
  unresolved?: readonly string[];
  tabs: readonly Task[];
  page: Page;
}

export async function readOpenTasks(
  remote: NonNullable<ComputerClient["remote"]>,
  ids: readonly string[],
) {
  // Revalidate every tab, including older tasks beyond the first History page.
  const result = await remote.session.sendUnary(
    "epic.getTaskContexts",
    { taskIds: [...ids] },
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  const unresolved: string[] = [];
  const tabs = ids.flatMap((id): Task[] => {
    const row = result.tasks[id];
    if (!row || row.status === "unknown") {
      if (
        row?.reason !== "denied" &&
        row?.reason !== "not-found-or-not-permitted"
      )
        unresolved.push(id);
      return [];
    }
    if (row.status !== "found" || row.task.epic?.light?.id !== id) return [];
    const task = taskFromRow(
      {
        ...row.task,
        ...result.taskKindByTaskId?.[id],
        home: result.localHomedTaskIds?.includes(id) ? "local" : undefined,
        recentAt: result.recentAtByTaskId?.[id],
      },
      remote.hostId,
    );
    return task ? [task] : [];
  });
  return { tabs, unresolved };
}

export async function restoreWorkspace(
  computer: ComputerClient,
  saved: Saved | null,
): Promise<InitialWorkspace> {
  const { remote } = computer;
  const fresh = resumePage([], null, []);
  if (!remote)
    return { tabs: (await computer.tasks()).slice(0, 3), page: fresh };
  if (
    !saved ||
    remote.userId !== saved.account ||
    saved.host !== remote.hostId ||
    !saved.ids.length
  )
    return { tabs: [], page: fresh };
  const { tabs, unresolved } = await readOpenTasks(remote, saved.ids);
  const focus = saved.focus;
  if (focus?.chatId && tabs.some((t) => t.id === focus.taskId)) {
    try {
      const chats = await computer.chats(focus.taskId);
      return { tabs, page: resumePage(tabs, focus, chats), unresolved };
    } catch {
      // Chat discovery can fail after task access has already been checked.
      return { tabs, page: fresh, unresolved };
    }
  }
  return { tabs, page: resumePage(tabs, focus, []), unresolved };
}

// Never persist chat content or run a creation action when resuming a tab.
// Serialize writes so a slower, older keychain operation can't win a race.
let pending = Promise.resolve();
export function saveOpenTasks(
  computer: ComputerClient,
  tabs: readonly Task[],
  page: Page,
  unresolved: readonly string[],
) {
  const { remote } = computer;
  if (!remote) return;
  const focus =
    page.type === "task"
      ? {
          taskId: page.task.id,
          chatId: page.chat?.id ?? null,
          panel: page.panel,
        }
      : null;
  const ids = [...new Set([...unresolved, ...tabs.map((t) => t.id)])].filter(
    (id) => id !== focus?.taskId,
  );
  if (focus) ids.push(focus.taskId);
  const saved: Saved = {
    account: remote.userId,
    host: remote.hostId,
    ids: ids.slice(-20),
    focus,
  };
  pending = pending
    .then(() => SecureStore.setItemAsync(key, JSON.stringify(saved)))
    .catch(() => undefined);
}
