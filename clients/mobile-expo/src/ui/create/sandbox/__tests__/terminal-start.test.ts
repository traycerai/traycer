import { assert, beforeEach, expect, it, vi } from "vitest";
import type { ComputerClient, Task } from "../../../../client";
import { createAccountReads } from "../../../settings/accountReads";
import type { TerminalSandbox } from "../terminal-start";

/** Stand-ins for the sandbox service, which costs credits, and every call. */
const mocks = vi.hoisted(() => ({
  createSandbox: vi.fn(),
  wakeSandbox: vi.fn(),
  call: vi.fn(),
  toast: vi.fn(),
  tellCreated: vi.fn(),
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
vi.mock("../../../../live/directory/rpc", () => ({
  call: mocks.call,
  linkOf: () => ({ hostId: "host-new" }),
}));
vi.mock("../../../tools/terminal/authority", () => ({
  scopeOf: () => ({ kind: "independent" }),
  terminalAuthority: () => ({ create: () => "terminal-1" }),
}));
vi.mock("../../../tools/terminal/session", () => ({
  likelyGrid: () => ({ cols: 80, rows: 24 }),
}));
vi.mock("../../../auth/account-scope", () => ({ onAccountLeft: vi.fn() }));
vi.mock("../../../parts", () => ({ toast: mocks.toast }));
vi.mock("../../home/sandbox-starts", () => ({
  tellCreated: mocks.tellCreated,
}));

const computer: ComputerClient = {
  name: "Test computer",
  account: null,
  pool: () => null,
  remote: null,
  accountReads: createAccountReads(
    "https://auth.example.test",
    () => null,
    new AbortController().signal,
  ),
  tasks: async () => [],
  chats: async () => [],
  copies: () => null,
  open: () => {
    throw new Error("Not opened here");
  },
  dispose: () => undefined,
};

function newSandbox(): TerminalSandbox {
  return {
    kind: "new",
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
  };
}

async function load() {
  vi.resetModules();
  const starts = await import("../terminal-start");
  const { SandboxStartError } = await import("../../../tools/sandbox");
  const open = vi.fn();
  return {
    ...starts,
    SandboxStartError,
    open,
    start: (sandbox: TerminalSandbox, task: Task | null) =>
      starts.startTerminal({ computer, task, sandbox, open }),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const requestId = (call: number): string =>
  mocks.createSandbox.mock.calls[call][2];

beforeEach(() => {
  vi.resetAllMocks();
});

it.each([
  ["reuses the request of the same choice", false, true],
  ["asks afresh when the failure needs it", true, false],
])("on a retry %s", async (_name, needsFreshRequest, same) => {
  const app = await load();
  const sandbox = newSandbox();
  mocks.createSandbox.mockRejectedValue(
    new app.SandboxStartError("No room.", null, needsFreshRequest),
  );
  app.start(sandbox, null);
  await flush();
  assert(app.useTerminalStarts.getState().stopped[""] === "No room.");
  app.start(sandbox, null);
  await flush();
  expect(mocks.createSandbox).toHaveBeenCalledTimes(2);
  expect(requestId(1) === requestId(0)).toBe(same);
});

it("wakes the sandbox a failed start already made instead of making one", async () => {
  const app = await load();
  const sandbox = newSandbox();
  mocks.createSandbox.mockImplementation(
    async (
      _computer: ComputerClient,
      _choice: unknown,
      _requestId: string,
      { onCreated }: { onCreated: (hostId: string) => void },
    ) => {
      onCreated("host-new");
      throw new app.SandboxStartError("Too slow.", null, false);
    },
  );
  mocks.wakeSandbox.mockReturnValue(new Promise(() => undefined));
  app.start(sandbox, null);
  await flush();
  app.start(sandbox, null);
  expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
  expect(mocks.wakeSandbox.mock.calls[0][1]).toBe("host-new");
});

it("runs one start per task", async () => {
  const app = await load();
  mocks.createSandbox.mockReturnValue(new Promise(() => undefined));
  const task = { id: "task-1", title: "Task", updatedAt: 1 };
  app.start(newSandbox(), task);
  app.start(newSandbox(), task);
  expect(mocks.createSandbox).toHaveBeenCalledTimes(1);
  app.start(newSandbox(), null);
  expect(mocks.createSandbox).toHaveBeenCalledTimes(2);
});

it("opens nothing once a start is cancelled", async () => {
  const app = await load();
  let made: () => void = () => undefined;
  mocks.createSandbox.mockReturnValue(
    new Promise((resolve) => {
      made = () => resolve(computer);
    }),
  );
  mocks.call.mockResolvedValue({ homeCwd: "/home/test" });
  const watcher = vi.fn();
  app.watchStart("", watcher);
  app.start(newSandbox(), null);
  app.cancelTerminal("");
  made();
  await flush();
  expect(app.useTerminalStarts.getState().running[""]).toBeUndefined();
  expect(mocks.call).not.toHaveBeenCalled();
  expect(watcher).not.toHaveBeenCalled();
  expect(app.open).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
});
