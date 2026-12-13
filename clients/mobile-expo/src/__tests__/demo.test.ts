import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { Chat, ComputerClient, Conversation } from "../client";
import { demo } from "../demo";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function signIn() {
  const account = await demo.signIn(() => {
    throw new Error("Sample mode requested device authorization");
  }, new AbortController().signal);
  onTestFinished(() => account.signOut());
  const [sample] = await account.computers();
  return account.connect(sample.hostId);
}

function open(computer: ComputerClient, taskId: string, chatId: string) {
  let current: Conversation | undefined;
  const thread = computer.open(taskId, chatId, (state) => {
    current = state;
  });
  return { thread, latest: () => current };
}

const task = { id: "design", title: "Review designs" };
const bot: Chat = { id: "review", title: "Reviewer", kind: "bot" };

it("creates a task and bot, then keeps the initial conversation after a rename", async () => {
  const computer = await signIn();
  computer.addSample?.(task, null, "");
  expect(await computer.tasks()).toContainEqual(expect.objectContaining(task));
  computer.addSample?.(task, bot, "Check the layout");
  const renamed = { ...bot, title: "Layout reviewer" };
  computer.editSample?.(task.id, renamed);
  expect(await computer.chats(task.id)).toEqual([renamed]);
  expect(open(computer, task.id, renamed.id).latest()?.messages).toMatchObject([
    { role: "user", text: "Check the layout" },
    { role: "assistant", text: expect.any(String) },
  ]);
});

it("finishes a reply while another chat is open and restores it on return", async () => {
  const computer = await signIn();
  const other = { ...bot, id: "copy", title: "Copy reviewer" };
  computer.addSample?.(task, bot, "");
  computer.addSample?.(task, other, "");
  const first = open(computer, task.id, bot.id);
  await first.thread.send("Check spacing");
  expect(first.latest()?.working).toBe(true);
  first.thread.close();
  const second = open(computer, task.id, other.id);
  vi.runAllTimers();
  expect(second.latest()).toMatchObject({ working: false, messages: [] });
  second.thread.close();
  expect(open(computer, task.id, bot.id).latest()).toMatchObject({
    working: false,
    messages: [
      { role: "user", text: "Check spacing" },
      { role: "assistant", text: expect.stringMatching(/\S/) },
    ],
  });
});

it("keeps a stopped reply in its own sample session", async () => {
  const computer = await signIn();
  const [example] = await computer.tasks();
  const [chat] = await computer.chats(example.id);
  const first = open(computer, example.id, chat.id);
  const initial = first
    .latest()
    ?.messages.map(({ role, text }) => ({ role, text }));
  await first.thread.send("Try again");
  vi.advanceTimersToNextTimer();
  first.thread.stop?.();
  const stopped = first.latest();
  expect(stopped?.working).toBe(false);
  expect(stopped?.messages.slice(-2)).toMatchObject([
    { role: "user", text: "Try again" },
    { role: "assistant" },
  ]);
  first.thread.close();
  vi.runAllTimers();
  expect(open(computer, example.id, chat.id).latest()).toEqual(stopped);
  const fresh = await signIn();
  expect(open(fresh, example.id, chat.id).latest()).toMatchObject({
    working: false,
    messages: initial,
  });
});
