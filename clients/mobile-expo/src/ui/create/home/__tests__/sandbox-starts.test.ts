import "../../../../live/__tests__/browser-globals";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { assert, beforeEach, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../../client";
import { createAccountReads } from "../../../settings/accountReads";
import { fakeRemote } from "../../__tests__/fake-remote";
import type { NewSandboxPick } from "../../computers/new-sandbox";

const stored = vi.hoisted(() => new Map<string, string>());
/** Stand-ins for the sandbox service, which costs credits, and the send. */
const mocks = vi.hoisted(() => ({
  createSandbox: vi.fn(),
  wakeSandbox: vi.fn(),
  toast: vi.fn(),
  sendDraft: vi.fn(),
  giveFiles: vi.fn(async () => undefined),
}));

// The landing draft store opens the phone's database. Nothing here reads it.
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
  SandboxStartError: class extends Error {
    constructor(
      message: string,
      readonly outcome: null,
      readonly needsFreshRequest: boolean,
    ) {
      super(message);
    }
  },
}));
vi.mock("../../../../live/directory/hosts", () => ({
  hostDirectory: () => ({ refresh: async () => undefined }),
}));
vi.mock("../../../parts", () => ({ toast: mocks.toast }));
vi.mock("../send", () => ({ sendDraft: mocks.sendDraft }));
vi.mock("../files", () => ({
  giveFiles: mocks.giveFiles,
  FileNotGiven: class extends Error {},
}));

const content = { type: "doc", content: [] };
const settings = chatRunSettingsSchema.parse({
  harnessId: "codex",
  model: "test-model",
  agentMode: "regular",
  reasoningEffort: null,
  permissionMode: "auto",
});
const message = {
  content,
  typed: content,
  settings,
  source: "enter" as const,
};
const chosen = { settings, remembered: settings };
const pick: NewSandboxPick = {
  userId: "user-1",
  choice: {
    kind: "new",
    configuration: { kind: "personal" },
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "region-1",
      idleMinutes: 15,
      destroyAfterRestingMinutes: null,
    },
    name: "Test sandbox",
    wakeString: null,
  },
  requestId: null,
  hostId: null,
};
const landed = {
  task: { id: "task-1", title: "Task" },
  chat: { id: "chat-1", title: "Bot" },
  hostId: "host-1",
  watched: true,
};

let signIn = new AbortController();

function computerWith(remote: ComputerClient["remote"]): ComputerClient {
  return {
    name: "Test computer",
    account: null,
    pool: () => null,
    remote,
    accountReads: createAccountReads(
      "https://auth.example.test",
      () => null,
      signIn.signal,
    ),
    tasks: async () => [],
    chats: async () => [],
    copies: () => null,
    open: () => {
      throw new Error("Not opened here");
    },
    dispose: () => undefined,
  };
}

/** The modules as a fresh run of the app loads them. */
async function run() {
  vi.resetModules();
  const starts = await import("../sandbox-starts");
  const picks = await import("../../computers/new-sandbox");
  const { SandboxStartError } = await import("../../../tools/sandbox");
  const { CreateRefused } = await import("../../creation");
  const { FileNotGiven } = await import("../files");
  const computer = computerWith(null);
  return {
    ...starts,
    ...picks,
    SandboxStartError,
    CreateRefused,
    FileNotGiven,
    start: () =>
      starts.startSandbox({
        computer,
        draftId: "draft-1",
        hostId: null,
        name: "Test sandbox",
        message,
      }),
    running: () => starts.useSandboxStarts.getState().running["draft-1"],
    stopped: () => starts.useSandboxStarts.getState().stopped["draft-1"],
  };
}

function deferred() {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Every already-settled promise has run its callbacks after this. */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** What the `call`th `createSandbox` was asked with. */
function created(call: number) {
  const [, , requestId, options] = mocks.createSandbox.mock.calls[call];
  return { requestId, onCreated: options.onCreated };
}

beforeEach(() => {
  stored.clear();
  vi.resetAllMocks();
  signIn = new AbortController();
  mocks.createSandbox.mockReturnValue(new Promise(() => undefined));
});

it("reuses the request id until the service asks for a new one", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  mocks.createSandbox
    .mockRejectedValueOnce(new app.SandboxStartError("Lost.", null, false))
    .mockRejectedValueOnce(new app.SandboxStartError("Failed.", null, true));
  await expect(app.start()).resolves.toBe(false);
  expect(app.stopped()).toBe("Lost.");
  await expect(app.start()).resolves.toBe(false);
  expect(created(1).requestId).toBe(created(0).requestId);
  expect(app.readNewSandbox("draft-1")).toEqual(pick);
  void app.start();
  expect(created(2).requestId).not.toBe(created(0).requestId);
});

it("stores the request id before creating, so a killed app reuses it", async () => {
  const first = await run();
  first.keepNewSandbox("draft-1", pick);
  const atCall: unknown[] = [];
  mocks.createSandbox.mockImplementationOnce((_computer, _choice, id) => {
    atCall.push(stored.get("lab.sandbox.draft-1"), id);
    return new Promise(() => undefined);
  });
  void first.start();
  expect(atCall[0]).toBe(JSON.stringify({ ...pick, requestId: atCall[1] }));
  const second = await run();
  void second.start();
  expect(created(1).requestId).toBe(atCall[1]);
});

it("ignores a second start while a draft is starting", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  void app.start();
  await expect(app.start()).resolves.toBe(false);
  expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
  expect(mocks.wakeSandbox).not.toHaveBeenCalled();
  expect(app.running()).toBeDefined();
});

it("does not let a cancelled start's late failure end the next one", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  const first = deferred();
  const second = deferred();
  mocks.createSandbox
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const cancelled = app.start();
  app.cancelStart("draft-1");
  void app.start();
  await expect(cancelled).resolves.toBe(false);
  first.reject(new Error("Aborted"));
  await flush();
  expect(app.running()).toBeDefined();
  expect(app.stopped()).toBeUndefined();
  const client = computerWith(fakeRemote(7).remote);
  second.resolve(client);
  await flush();
  expect(app.running()?.client).toBe(client);
});

it("tells the person about a sandbox created after a cancel and keeps it", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  void app.start();
  app.cancelStart("draft-1");
  expect(mocks.toast).not.toHaveBeenCalled();
  created(0).onCreated("host-new");
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
    message: expect.stringContaining("Test sandbox was created"),
  });
  expect(app.readNewSandbox("draft-1")).toEqual({
    ...pick,
    requestId: created(0).requestId,
    hostId: "host-new",
  });
});

it("does not restore a sandbox choice the person has since dropped", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  void app.start();
  app.cancelStart("draft-1");
  app.dropNewSandbox("draft-1");
  created(0).onCreated("host-new");
  expect(mocks.toast).toHaveBeenCalledTimes(1);
  expect(app.readNewSandbox("draft-1")).toBeNull();
  expect(stored.size).toBe(0);
});

/** A start whose sandbox is up and waiting for its message to be sent. */
async function ready() {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  mocks.createSandbox.mockResolvedValueOnce(computerWith(fakeRemote(7).remote));
  const taken = app.start();
  await flush();
  assert(app.running()?.client);
  const send = deferred();
  mocks.sendDraft.mockReturnValueOnce(send.promise);
  return { app, taken, send };
}

it("keeps the message and the made sandbox when a file cannot be uploaded", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  const made = deferred();
  const upload = deferred();
  mocks.createSandbox.mockReturnValueOnce(made.promise);
  mocks.giveFiles.mockReturnValueOnce(upload.promise.then(() => undefined));
  const taken = app.start();
  created(mocks.createSandbox.mock.calls.length - 1).onCreated("host-1");
  made.resolve(computerWith(fakeRemote(7).remote));
  await flush();
  expect(app.running()?.client).toBeNull();
  upload.reject(new app.FileNotGiven("Couldn't upload build.log. Try again."));
  await expect(taken).resolves.toBe(false);
  expect(app.stopped()).toBe("Couldn't upload build.log. Try again.");
  expect(app.readNewSandbox("draft-1")?.hostId).toBe("host-1");
});

it("sends once, takes the message and drops the sandbox choice", async () => {
  const { app, taken, send } = await ready();
  const first = app.deliver("draft-1", chosen, null);
  await expect(app.deliver("draft-1", chosen, null)).resolves.toBeNull();
  send.resolve(landed);
  await expect(first).resolves.toBe(landed);
  await expect(taken).resolves.toBe(true);
  expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
  expect(app.running()).toBeUndefined();
  expect(app.readNewSandbox("draft-1")).toBeNull();
});

it("ends a refused send with the refusal and keeps the sandbox choice", async () => {
  const { app, taken, send } = await ready();
  const sent = app.deliver("draft-1", chosen, null);
  send.reject(new app.CreateRefused("Not allowed."));
  await expect(sent).resolves.toBeNull();
  await expect(taken).resolves.toBe(false);
  expect(app.stopped()).toBe("Not allowed.");
  expect(app.readNewSandbox("draft-1")).not.toBeNull();
});

it("cannot be cancelled once the message is being sent", async () => {
  const { app, taken, send } = await ready();
  const sent = app.deliver("draft-1", chosen, null);
  app.cancelStart("draft-1");
  expect(app.running()?.sending).toBe(true);
  send.resolve(landed);
  await sent;
  await expect(taken).resolves.toBe(true);
});

it("ends without a reason when the person signs out", async () => {
  const app = await run();
  app.keepNewSandbox("draft-1", pick);
  const taken = app.start();
  signIn.abort();
  await expect(taken).resolves.toBe(false);
  expect(app.running()).toBeUndefined();
  expect(app.stopped()).toBeUndefined();
});
