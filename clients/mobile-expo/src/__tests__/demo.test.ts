import "../live/__tests__/browser-globals";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { effectiveChatAccessVerdict } from "@/stores/chats/chat-session-store";
import type { Chat, ComputerClient, Thread } from "../client";
import { demo } from "../demo";

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {},
  Platform: { OS: "ios" },
}));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

async function signIn() {
  const account = await demo.signIn(() => {
    throw new Error("Sample mode requested device authorization");
  }, new AbortController().signal);
  onTestFinished(() => account.signOut());
  const [sample] = await account.computers();
  return { account, computer: await account.connect(sample.hostId) };
}

async function open(computer: ComputerClient, taskId: string, chatId: string) {
  const thread = computer.open(taskId, chatId);
  await vi.advanceTimersByTimeAsync(200);
  return thread;
}

/** Sends, and leaves the reply still to come. */
async function ask(thread: Thread, words: string) {
  const sent = thread.send(words);
  await vi.advanceTimersByTimeAsync(200);
  await sent;
}

/** Each row's role and the words in it, once nothing more is on its way. */
function transcript(thread: Thread) {
  const { messages, liveAssistantMessage } = thread.records.getSnapshot();
  expect(liveAssistantMessage).toBeNull();
  return messages.map((message) => ({
    role: message.role,
    words: JSON.stringify(
      message.role === "user" ? message.message : message.blocks,
      // Each sign-in dates its examples from the moment it starts.
      (key, value) => (/timestamp|At$/.test(key) ? undefined : value),
    ),
  }));
}

const running = (thread: Thread) =>
  thread.session.store.getState().activeTurn !== null;

const task = { id: "design", title: "Review designs" };
const bot: Chat = { id: "review", title: "Reviewer", kind: "bot" };

it("creates a task and bot, then keeps the initial conversation after a rename", async () => {
  const { computer } = await signIn();
  computer.addSample?.(task, null, "");
  expect(await computer.tasks()).toContainEqual(expect.objectContaining(task));
  computer.addSample?.(task, bot, "Check the layout");
  const renamed = { ...bot, title: "Layout reviewer" };
  computer.editSample?.(task.id, renamed);
  expect(await computer.chats(task.id)).toEqual([renamed]);
  expect(transcript(await open(computer, task.id, renamed.id))).toMatchObject([
    { role: "user", words: expect.stringContaining("Check the layout") },
    { role: "assistant" },
  ]);
});

it("finishes a reply while another chat is open and restores it on return", async () => {
  const { computer } = await signIn();
  const other = { ...bot, id: "copy", title: "Copy reviewer" };
  computer.addSample?.(task, bot, "");
  computer.addSample?.(task, other, "");
  const first = await open(computer, task.id, bot.id);
  await ask(first, "Check spacing");
  expect(running(first)).toBe(true);
  first.close();
  const second = await open(computer, task.id, other.id);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(transcript(second)).toEqual([]);
  second.close();
  const back = await open(computer, task.id, bot.id);
  expect(running(back)).toBe(false);
  expect(transcript(back)).toMatchObject([
    { role: "user", words: expect.stringContaining("Check spacing") },
    { role: "assistant", words: expect.stringContaining("sample reply") },
  ]);
});

it("keeps a stopped reply in its own sample session", async () => {
  const { account, computer } = await signIn();
  const [example] = await computer.tasks();
  const [chat] = await computer.chats(example.id);
  const first = await open(computer, example.id, chat.id);
  const initial = transcript(first);
  await ask(first, "Try again");
  expect(running(first)).toBe(true);
  first.session.store.getState().stopTurn();
  await vi.advanceTimersByTimeAsync(5_000);
  const stopped = transcript(first);
  expect(running(first)).toBe(false);
  expect(stopped.slice(initial.length)).toMatchObject([
    { role: "user", words: expect.stringContaining("Try again") },
    { role: "assistant" },
  ]);
  first.close();
  expect(transcript(await open(computer, example.id, chat.id))).toEqual(
    stopped,
  );
  await account.signOut();
  const { computer: fresh } = await signIn();
  expect(transcript(await open(fresh, example.id, chat.id))).toEqual(initial);
});

it("lets the person write in every chat of every sample task", async () => {
  const { computer } = await signIn();
  const verdicts: [string, string][] = [];
  for (const { id } of await computer.tasks()) {
    for (const chat of await computer.chats(id)) {
      const thread = await open(computer, id, chat.id);
      verdicts.push([
        `${id}/${chat.id}`,
        effectiveChatAccessVerdict(thread.session.store.getState()).kind,
      ]);
    }
  }
  expect(verdicts).not.toEqual([]);
  expect(verdicts.filter(([, verdict]) => verdict !== "allowed")).toEqual([]);
});
