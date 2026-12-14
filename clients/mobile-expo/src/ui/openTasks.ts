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
  preserveUntilNavigation?: boolean;
  tabs: readonly Task[];
  page: Page;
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
  // Revalidate every tab, including older tasks beyond the first History page.
  const result = await remote.session.sendUnary(
    "epic.getTaskContexts",
    { taskIds: saved.ids },
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  const tabs = saved.ids.flatMap((id): Task[] => {
    const row = result.tasks[id];
    if (row?.status !== "found" || row.task.epic?.light?.id !== id) return [];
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
  const focus = saved.focus;
  const chats =
    focus?.chatId && tabs.some((t) => t.id === focus.taskId)
      ? await computer.chats(focus.taskId)
      : [];
  return { tabs, page: resumePage(tabs, focus, chats) };
}

// Never persist chat content or run a creation action when resuming a tab.
// Serialize writes so a slower, older keychain operation can't win a race.
let pending = Promise.resolve();
export function saveOpenTasks(
  computer: ComputerClient,
  tabs: readonly Task[],
  page: Page,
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
  const ids = tabs.map((t) => t.id).filter((id) => id !== focus?.taskId);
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
