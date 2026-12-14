import { expect, it } from "vitest";
import type { Chat } from "../../client";
import { orderHosts, readSession, resumePage } from "../startup";

const task = { id: "task", title: "Review checkout" };
const other = { id: "other", title: "Review search" };
const chat: Chat = { id: "worker", title: "Check totals", kind: "worker" };
const sibling = { ...chat, id: "sibling" };
const session = { account: "alice", host: "mac", ids: [other.id, task.id] };
const focus = { taskId: task.id, chatId: chat.id, panel: "chats" } as const;
const newTask = { type: "create", kind: "task", task: null };

it("tries the preferred host first and orders remaining hosts by id", () => {
  const a = { hostId: "a", name: "Studio" };
  const b = { hostId: "b", name: "Laptop" };
  const c = { hostId: "c", name: "Desktop" };
  const hosts = [c, b, a] as const;
  expect(orderHosts(hosts, b.hostId)).toEqual([b, a, c]);
  expect(orderHosts(hosts, "offline")).toEqual([a, b, c]);
  expect(orderHosts(hosts, null)).toEqual([a, b, c]);
});

it("keeps v1 tabs but opens New Task without a saved focus", () => {
  const saved = readSession(JSON.stringify(session), session.account);
  expect(saved).toEqual({ ...session, focus: null });
  expect(resumePage([other, task], saved?.focus ?? null, [chat])).toEqual(
    newTask,
  );
});

it("rejects damaged session data and sessions belonging to another account", () => {
  const raw = JSON.stringify(session);
  expect(readSession(null, session.account)).toBeNull();
  expect(readSession("{", session.account)).toBeNull();
  expect(readSession(raw, null)).toBeNull();
  expect(readSession(raw, "bob")).toBeNull();
  const malformed = JSON.stringify({ ...session, account: [session.account] });
  expect(readSession(malformed, session.account)).toBeNull();
});

it.each([
  { ...focus, panel: "constructor" },
  { ...focus, chatId: 42 },
  { ...focus, taskId: "closed" },
])("ignores malformed focus %j without losing saved tabs", (invalid) => {
  const raw = JSON.stringify({ ...session, focus: invalid });
  expect(readSession(raw, session.account)).toEqual({
    ...session,
    focus: null,
  });
});

it("restores the exact task and active chat even when neither is first", () => {
  const raw = JSON.stringify({ ...session, focus });
  const saved = readSession(raw, session.account);
  expect(
    resumePage([other, task], saved?.focus ?? null, [sibling, chat]),
  ).toEqual({
    type: "task",
    task,
    chat,
    panel: "chats",
  });
});

it("opens New Task if the previously focused task is unavailable", () => {
  expect(resumePage([other], focus, [chat])).toEqual(newTask);
});

it("restores a panel without selecting a chat", () => {
  const panel = { ...focus, chatId: null, panel: "artifacts" } as const;
  expect(resumePage([task], panel, [chat])).toEqual({
    type: "task",
    task,
    panel: "artifacts",
    chat: null,
  });
});

it("opens New Task instead of a sibling when the saved chat is gone or archived", () => {
  expect(resumePage([task], focus, [sibling])).toEqual(newTask);
  expect(
    resumePage([task], focus, [{ ...chat, archived: true }, sibling]),
  ).toEqual(newTask);
});
