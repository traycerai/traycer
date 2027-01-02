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
const OFFER = { offerSdp: "v=0 offer", input: "the briefing" };

function mint(request: unknown): unknown {
  const handler = handlers.get(RunnerHostInvoke.mintVoiceSession);
  if (handler === undefined) throw new Error("mint handler not registered");
  return handler(RENDERER, "user-jwt", request);
}

function stubFetch(): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ error: "x" }), { status: 500 }),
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

describe("the mintVoiceSession handler", () => {
  it("sends only the originating task for server-side home lookup", async () => {
    const fetchMock = stubFetch();
    await mint({ ...OFFER, taskId: "task", environmentId: "untrusted" });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      ...OFFER,
      taskId: "task",
    });
  });

  it("forwards voice and voicePolicy to the mint request body", async () => {
    const fetchMock = stubFetch();

    await mint({ ...OFFER, voice: "marin", voicePolicy: "exact" });

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      ...OFFER,
      voice: "marin",
      voicePolicy: "exact",
    });
  });

  it.each([
    ["absent", {}],
    ["null", { voice: null, voicePolicy: null }],
  ])(
    "sends today's body when voice and voicePolicy are %s",
    async (_n, extra) => {
      const fetchMock = stubFetch();

      await mint({ ...OFFER, ...extra });

      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(
        OFFER,
      );
    },
  );

  it.each([
    [
      "a voice that is not a voice name",
      { voice: "Not A Voice", voicePolicy: "fallback" },
      "mintVoiceSession.request.voice is not a voice name",
    ],
    [
      "a policy outside fallback and exact",
      { voice: "marin", voicePolicy: "strict" },
      "mintVoiceSession.request.voicePolicy is not a policy",
    ],
    [
      "exact with no voice",
      { voice: null, voicePolicy: "exact" },
      "mintVoiceSession.request: the exact policy names a voice",
    ],
  ])("refuses %s without calling the server", async (_n, extra, message) => {
    const fetchMock = stubFetch();

    await expect(mint({ ...OFFER, ...extra })).resolves.toEqual({
      runnerHostFault: { name: "Error", code: null },
      displayMessage: message,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the answerVoiceCard handler", () => {
  const REQUEST = {
    card: {
      kind: "approval",
      title: "Run the tests",
      fields: [],
      summary: null,
      candidate: null,
    },
    said: "yes",
  };

  function answer(...args: readonly unknown[]): unknown {
    const handler = handlers.get(RunnerHostInvoke.answerVoiceCard);
    if (handler === undefined) throw new Error("answer handler not registered");
    return handler(RENDERER, ...args);
  }

  it("sends the request to the session's answer route with the token and returns the result", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ outcome: "decision", decision: "allow" }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(answer("user-jwt", "vs_123", REQUEST)).resolves.toEqual({
      kind: "ok",
      answer: { outcome: "decision", decision: "allow" },
    });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/api\/voice\/sessions\/vs_123\/answer$/);
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer user-jwt",
    );
    expect(JSON.parse(String(init?.body))).toEqual(REQUEST);
  });

  it.each([
    [
      "a token that is not a string",
      [null, "vs_123", REQUEST],
      "answerVoiceCard.bearerToken",
    ],
    [
      "a session id that is not a string",
      ["user-jwt", 7, REQUEST],
      "answerVoiceCard.voiceSessionId",
    ],
    [
      "a request that is no card and words",
      ["user-jwt", "vs_123", { ...REQUEST, said: "" }],
      "answerVoiceCard.request is not a card and its words",
    ],
  ])("refuses %s without calling the server", async (_n, args, message) => {
    const fetchMock = stubFetch();

    await expect(answer(...args)).resolves.toMatchObject({
      displayMessage: expect.stringContaining(message),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
