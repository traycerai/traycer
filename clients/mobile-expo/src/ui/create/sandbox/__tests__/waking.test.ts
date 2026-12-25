import "../../../../live/__tests__/browser-globals";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../../client";
import { paragraphs } from "../../../../live/sample/records";
import { createAccountReads } from "../../../settings/accountReads";
import { fakeRemote } from "../../__tests__/fake-remote";
import type { deliver } from "../deliver";
import { openSampleBot } from "./sample-chat";

const stored = vi.hoisted(() => new Map<string, string>());
/** Stand-ins for the sandbox service, which costs credits, and the send. */
const mocks = vi.hoisted(() => ({
  createSandbox: vi.fn(),
  wakeSandbox: vi.fn(),
  deliver: vi.fn(),
  giveFiles: vi.fn(),
}));

vi.mock("../../../auth/account-scope", () => ({ onAccountLeft: vi.fn() }));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: () => new Promise(() => undefined),
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => stored.get(key) ?? null,
    setItemSync: (key: string, value: string) => void stored.set(key, value),
    removeItemSync: (key: string) => void stored.delete(key),
    getAllKeysSync: () => [...stored.keys()],
  },
}));
vi.mock("../../../../native/iap", () => ({
  readIapKey: null,
  iapProxyToken: async () => null,
}));
vi.mock("../../../tools/sandbox", () => ({
  createSandbox: mocks.createSandbox,
  wakeSandbox: mocks.wakeSandbox,
  SandboxStartError: class extends Error {},
}));
vi.mock("../../../../live/directory/hosts", () => ({
  hostDirectory: () => ({ refresh: async () => undefined }),
}));
vi.mock("../deliver", () => ({ deliver: mocks.deliver }));
vi.mock("../../home/files", () => ({
  giveFiles: mocks.giveFiles,
  FileNotGiven: class extends Error {},
}));
vi.mock("../../../chat/composer/uploads", () => ({
  ImageMissing: class extends Error {},
  withImageBytes: async (content: JsonContent) => content,
}));

const chat = {
  taskId: "task-1",
  chatId: "chat-1",
  kind: "bot",
  hostId: "host-1",
  name: "Test sandbox",
} as const;
const address = { epicId: chat.taskId, chatId: chat.chatId };
const settings = chatRunSettingsSchema.parse({
  harnessId: "codex",
  model: "test-model",
  agentMode: "regular",
  reasoningEffort: null,
  permissionMode: "auto",
});
const said = (words: string) => {
  const content = paragraphs(words);
  return {
    content,
    typed: content,
    settings,
    source: "enter" as const,
    detailed: false,
  };
};

let sample: Awaited<ReturnType<typeof openSampleBot>>;
let connection = new AbortController();

function computerFor(userId: string): ComputerClient {
  return {
    ...sample.computer,
    remote: { ...fakeRemote(7).remote, userId, signal: connection.signal },
    accountReads: createAccountReads(
      "https://auth.example.test",
      () => null,
      new AbortController().signal,
    ),
    open: () => ({ ...sample.thread, close: () => undefined }),
  };
}

/** The modules as a fresh run of the app loads them. */
async function run() {
  vi.resetModules();
  const waking = await import("../waking");
  const drafts = await import("@/stores/composer/composer-draft-store");
  const { SandboxStartError } = await import("../../../tools/sandbox");
  const { FileNotGiven } = await import("../../home/files");
  const key = waking.sleepingKey(chat);
  return {
    ...waking,
    SandboxStartError,
    FileNotGiven,
    computer: computerFor("user-1"),
    field: () => drafts.readComposerDraftSnapshot(address).content,
    type: (words: string) =>
      drafts.useComposerDraftStore
        .getState()
        .replaceDraft(address, paragraphs(words), null),
    running: () => waking.useWaking.getState().running[key],
    stopped: () => waking.useWaking.getState().stopped[key],
  };
}

/** A sandbox that wakes when told to, and gives up when aborted. */
function sleeping() {
  let wake: () => void = () => undefined;
  mocks.wakeSandbox.mockImplementation(
    (
      computer: ComputerClient,
      _hostId: string,
      { signal }: { signal: AbortSignal },
    ) =>
      new Promise((resolve, reject) => {
        wake = () => resolve(computer);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  return { wake: () => wake() };
}

const flush = () => vi.advanceTimersByTimeAsync(10);
const sent = (call: number): Parameters<typeof deliver>[0] =>
  mocks.deliver.mock.calls[call][0];

beforeEach(async () => {
  vi.useFakeTimers();
  stored.clear();
  localStorage.clear();
  vi.resetAllMocks();
  connection = new AbortController();
  mocks.giveFiles.mockResolvedValue(undefined);
  mocks.deliver.mockResolvedValue(null);
  sample = await openSampleBot();
});

afterEach(async () => {
  sample.thread.close();
  await sample.close();
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

it("refuses a second message while one is held", async () => {
  const app = await run();
  const sandbox = sleeping();
  expect(app.wakeChat(app.computer, chat, said("First"))).toBe(true);
  expect(app.wakeChat(app.computer, chat, said("Second"))).toBe(false);
  sandbox.wake();
  await flush();
  expect(mocks.deliver).toHaveBeenCalledTimes(1);
  expect(sent(0).content).toEqual(paragraphs("First"));
});

it("takes a message while another person's waits for the same chat", async () => {
  const app = await run();
  sleeping();
  app.wakeChat(app.computer, chat, said("Theirs"));
  connection.abort();
  await flush();
  connection = new AbortController();
  const sandbox = sleeping();
  expect(app.wakeChat(computerFor("user-2"), chat, said("Mine"))).toBe(true);
  sandbox.wake();
  await flush();
  expect(sent(0).content).toEqual(paragraphs("Mine"));

  connection.abort();
  connection = new AbortController();
  const again = sleeping();
  app.resumeHeld(computerFor("user-1"));
  again.wake();
  await flush();
  expect(sent(1).message).toMatchObject({ typed: paragraphs("Theirs") });
});

it("sends a message given while a plain start is running", async () => {
  const app = await run();
  const sandbox = sleeping();
  app.wakeChat(app.computer, chat, null);
  expect(app.wakeChat(app.computer, chat, said("Later"))).toBe(true);
  sandbox.wake();
  await flush();
  expect(mocks.wakeSandbox).toHaveBeenCalledTimes(1);
  expect(sent(0).content).toEqual(paragraphs("Later"));
  expect(app.running()).toBeUndefined();
});

it("puts a cancelled message before what was typed since", async () => {
  const app = await run();
  sleeping();
  app.wakeChat(app.computer, chat, said("First"));
  app.type("Since");
  app.cancelWaking(chat);
  await flush();
  expect(app.field().content).toEqual([
    ...(paragraphs("First").content ?? []),
    ...(paragraphs("Since").content ?? []),
  ]);
  expect(app.stopped()).toBeUndefined();
  expect(mocks.deliver).not.toHaveBeenCalled();
});

it("does not cancel a message that has left", async () => {
  const app = await run();
  const sandbox = sleeping();
  mocks.deliver.mockImplementation(
    ({ onSending }: Parameters<typeof deliver>[0]) => {
      onSending();
      return new Promise(() => undefined);
    },
  );
  app.type("Since");
  app.wakeChat(app.computer, chat, said("First"));
  sandbox.wake();
  await flush();
  app.cancelWaking(chat);
  await flush();
  expect(sent(0).signal.aborted).toBe(false);
  expect(app.running()?.sending).toBe(true);
  expect(app.field()).toEqual(paragraphs("Since"));
});

it("gives the text back with a reason when the start fails", async () => {
  const app = await run();
  mocks.wakeSandbox.mockRejectedValue(
    new app.SandboxStartError("Out of credits.", null, false),
  );
  app.wakeChat(app.computer, chat, said("First"));
  await flush();
  expect(app.field()).toEqual(paragraphs("First"));
  expect(app.stopped()?.reason).toBe("Out of credits.");
});

it("does not send a message whose file did not upload", async () => {
  const app = await run();
  const sandbox = sleeping();
  mocks.giveFiles.mockRejectedValue(
    new app.FileNotGiven("Couldn't upload build.log."),
  );
  app.wakeChat(app.computer, chat, said("First"));
  sandbox.wake();
  await flush();
  expect(mocks.deliver).not.toHaveBeenCalled();
  expect(app.field()).toEqual(paragraphs("First"));
  expect(app.stopped()?.reason).toBe("Couldn't upload build.log.");
});

/** A message held when the app closed, `ago` milliseconds back. */
async function heldBeforeRestart(ago: number) {
  const before = await run();
  sleeping();
  before.wakeChat(before.computer, chat, said("First"));
  const [row] = [...stored.values()];
  const { messageId, clientActionId } = JSON.parse(row);
  vi.setSystemTime(Date.now() + ago);
  mocks.wakeSandbox.mockClear();
  return { app: await run(), ids: { messageId, clientActionId } };
}

it("goes on with a recent held message after a restart", async () => {
  const { app, ids } = await heldBeforeRestart(60_000);
  const sandbox = sleeping();
  app.resumeHeld(app.computer);
  sandbox.wake();
  await flush();
  expect(sent(0).message).toMatchObject(ids);
  expect(sent(0).content).toEqual(paragraphs("First"));
});

it("gives an old held message back without waking anything", async () => {
  const { app } = await heldBeforeRestart(16 * 60_000);
  app.resumeHeld(app.computer);
  await flush();
  expect(mocks.wakeSandbox).not.toHaveBeenCalled();
  expect(app.field()).toEqual(paragraphs("First"));
  expect(app.stopped()?.reason).toBeTruthy();
});

it("leaves another person's held message alone", async () => {
  const { app } = await heldBeforeRestart(16 * 60_000);
  const kept = [...stored];
  app.resumeHeld(computerFor("user-2"));
  await flush();
  expect(mocks.wakeSandbox).not.toHaveBeenCalled();
  expect(app.stopped()).toBeUndefined();
  expect([...stored]).toEqual(kept);
});

it("keeps the message held when the connection ends", async () => {
  const app = await run();
  sleeping();
  app.wakeChat(app.computer, chat, said("First"));
  const field = app.field();
  connection.abort();
  await flush();
  assert(app.running() === undefined);
  expect(app.stopped()).toBeUndefined();
  expect(app.field()).toEqual(field);
  expect(app.wakeChat(app.computer, chat, said("Second"))).toBe(false);
});
