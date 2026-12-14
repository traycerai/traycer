import type { Chat, Computer, Task } from "../client";
import { panels, sectionFor, type Page, type Panel } from "./navigation";

export interface Saved {
  account: string;
  host: string;
  ids: string[];
  focus: { taskId: string; chatId: string | null; panel: Panel } | null;
}

function validPanel(value: unknown): value is Panel {
  return typeof value === "string" && Object.hasOwn(panels, value);
}

export function readSession(
  raw: string | null,
  userId: string | null,
): Saved | null {
  if (!userId || !raw) return null;
  try {
    const saved: unknown = JSON.parse(raw);
    if (
      typeof saved !== "object" ||
      !saved ||
      !("account" in saved) ||
      saved.account !== userId ||
      !("host" in saved) ||
      typeof saved.host !== "string" ||
      !saved.host ||
      !("ids" in saved) ||
      !Array.isArray(saved.ids)
    )
      return null;
    const ids = [
      ...new Set(
        saved.ids.filter((id): id is string => typeof id === "string" && !!id),
      ),
    ].slice(-20);
    const f = "focus" in saved ? saved.focus : null;
    const focus =
      f &&
      typeof f === "object" &&
      "taskId" in f &&
      typeof f.taskId === "string" &&
      ids.includes(f.taskId) &&
      "panel" in f &&
      validPanel(f.panel) &&
      "chatId" in f &&
      (f.chatId === null ||
        (typeof f.chatId === "string" && f.chatId.length > 0))
        ? { taskId: f.taskId, chatId: f.chatId, panel: f.panel }
        : null;
    return { account: userId, host: saved.host, ids, focus };
  } catch {
    return null;
  }
}

// This client only sees connectable personal relay hosts. The shared selection
// authority breaks ties between hosts on the same route by stable identifier.
export function orderHosts(
  computers: readonly Computer[],
  preferred: string | null,
): Computer[] {
  return [...computers].sort(
    (a, b) =>
      Number(b.hostId === preferred) - Number(a.hostId === preferred) ||
      (a.hostId < b.hostId ? -1 : a.hostId > b.hostId ? 1 : 0),
  );
}

export function resumePage(
  tabs: readonly Task[],
  focus: Saved["focus"],
  chats: readonly Chat[],
): Page {
  const fresh: Page = { type: "create", kind: "task", task: null };
  if (!focus) return fresh;
  const task = tabs.find((tab) => tab.id === focus.taskId);
  if (!task) return fresh;
  if (focus.chatId === null)
    return { type: "task", task, chat: null, panel: focus.panel };
  const chat = chats.find((c) => !c.archived && c.id === focus.chatId);
  return chat ? { type: "task", task, chat, panel: sectionFor(chat) } : fresh;
}
