import { EventEmitter } from "node:events";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import { registerAuthIpc } from "../auth-ipc";
import {
  RunnerIpcBridge,
  type IpcHostLifecycle,
  type IpcManagedWindow,
} from "../runner-ipc-bridge";
import { FakeHostController } from "./fake-host-controller";

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

type InvokeHandler = (
  event: unknown,
  ...args: unknown[]
) => unknown | Promise<unknown>;

const handlers = vi.hoisted(() => new Map<string, InvokeHandler>());

vi.mock("electron", () => ({
  app: { getVersion: (): string => "1.0.0", getPath: (): string => "/tmp" },
  ipcMain: {
    handle: (channel: string, handler: InvokeHandler): void => {
      handlers.set(channel, handler);
    },
    on: vi.fn(),
    removeHandler: vi.fn(),
    removeListener: vi.fn(),
  },
  shell: {},
}));

/** The lifecycle `registerAuthIpc` never reads: a bridge needs one to exist. */
class IdleHost extends EventEmitter implements IpcHostLifecycle {
  readonly pidMetadataFile = "/tmp/idle-host/pid.json";
  readonly identityEnrollmentFile = "/tmp/idle-host/enrollment.json";
  readonly isDisposed = false;
  getSnapshot(): null {
    return null;
  }
  notifyRespawning(): void {}
  async reloadSnapshotFromDisk(): Promise<null> {
    return null;
  }
  noteEndpointAnswered(): void {}
  ensureWatcherInstalled(): void {}
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  async getRecentLogTail(): Promise<null> {
    return null;
  }
}

const window: IpcManagedWindow = {
  isDestroyed: () => false,
  isFocused: () => true,
  isVisible: () => true,
  show: (): void => {},
  focus: (): void => {},
  webContents: { send: (): void => {} },
};

/** The single-window shell's one trusted renderer (web contents id 0). */
const RENDERER = { sender: { id: 0 }, senderFrame: { parent: null } };

const SKILLS_ROUTES = [
  "list",
  "deleted",
  "history",
  "version",
  "files",
  "write",
] as const;

function skillsRequest(route: unknown): unknown {
  const handler = handlers.get(RunnerHostInvoke.skillsRequest);
  if (handler === undefined)
    throw new Error("skillsRequest handler not registered");
  return handler(RENDERER, "user-jwt", route, { caller: { as: "person" } });
}

function stubFetch(): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ skills: [] }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeAll(() => {
  registerAuthIpc(
    new RunnerIpcBridge({
      host: new IdleHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window,
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the skillsRequest handler", () => {
  it.each(SKILLS_ROUTES)(
    "sends the %s route to the server's skills API as the signed-in person",
    async (route) => {
      const fetchMock = stubFetch();

      await expect(skillsRequest(route)).resolves.toEqual({
        kind: "answered",
        status: 200,
        text: JSON.stringify({ skills: [] }),
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toMatch(new RegExp(`/api/skills/${route}$`));
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer user-jwt",
      );
    },
  );

  it.each(["admin", "../v3/user", "list/../write", "", 7, null])(
    "refuses %j, which is not one of the six routes, and sends nothing",
    async (route) => {
      const fetchMock = stubFetch();

      // The bridge answers a refused call with a fault the renderer reads, not a result.
      await expect(skillsRequest(route)).resolves.toEqual(
        expect.objectContaining({ runnerHostFault: expect.anything() }),
      );

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
