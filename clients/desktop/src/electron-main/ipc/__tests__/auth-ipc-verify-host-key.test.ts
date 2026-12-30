import type { DirectoryGet } from "@traycer-clients/shared/host-client/directory-get-timing";
/**
 * The verifyHostKey handler over the real durable pin store: whose changed key
 * it will take to the confirmation prompt. Only Electron and the registry read
 * are faked.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
  hostVerificationCode,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import { installDesktopHostKeyPins } from "../../host/host-key-pins";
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

const electronState = vi.hoisted(() => ({
  userDataPath: "",
  handlers: new Map<string, InvokeHandler>(),
}));

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "1.0.0",
    getPath: (): string => electronState.userDataPath,
  },
  dialog: { showMessageBox: async () => ({ response: 1 }) },
  ipcMain: {
    handle: (channel: string, handler: InvokeHandler): void => {
      electronState.handlers.set(channel, handler);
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

const PINNED: HostListItem = {
  hostId: "sbx-host",
  displayName: null,
  platform: null,
  kind: "sandbox",
  publicKey: staticKeyHex("original"),
  createdAt: "2026-01-01T00:00:00.000Z",
  status: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
  updatePolicy: "manual",
};

beforeEach(() => {
  electronState.userDataPath = mkdtempSync(join(tmpdir(), "verify-host-key-"));
  installDesktopHostKeyPins();
});

afterEach(() => {
  clearHostKeyPinStore();
  vi.unstubAllGlobals();
  rmSync(electronState.userDataPath, { recursive: true, force: true });
});

describe("the verifyHostKey handler", () => {
  it.each([
    {
      owned: "the signed-in person's",
      owner: { kind: "user" as const, id: "user-a" },
      verified: true,
    },
    {
      owned: "a team's",
      owner: { kind: "team" as const, id: "team-1", name: "Platform" },
      verified: false,
    },
    {
      owned: "another person's",
      owner: { kind: "user" as const, id: "user-b" },
      verified: false,
    },
    { owned: "an unowned", owner: undefined, verified: false },
  ])(
    "answers $verified for a changed key on $owned sandbox",
    async ({ owner, verified }) => {
      const bridge = new RunnerIpcBridge({
        host: new IdleHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window,
      });
      registerAuthIpc(bridge);
      bridge.authSession.setVerified(
        {
          status: "signed-in",
          token: "token-1",
          profile: {
            userId: "user-a",
            userName: "user-a",
            email: "user-a@example.com",
          },
          credentialVersion: 0,
        },
        bridge.authSession.beginSet(),
      );
      await applyHostKeyPins([{ ...PINNED, owner }]);
      const changed = {
        ...PINNED,
        owner,
        publicKey: staticKeyHex("replacement"),
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          async () => new Response(JSON.stringify({ hosts: [changed] })),
        ),
      );
      const handler = electronState.handlers.get(
        RunnerHostInvoke.verifyHostKey,
      );
      if (handler === undefined) throw new Error("handler not registered");

      await expect(
        handler(
          RENDERER,
          changed.hostId,
          hostVerificationCode(
            changed.hostId,
            Buffer.from(changed.publicKey, "hex").toString("base64"),
            null,
          ),
        ),
      ).resolves.toBe(verified);
    },
  );
});

describe("the listRegisteredHosts handler", () => {
  it("tells the asking window when its directory GET left and when it ended", async () => {
    const bridge = new RunnerIpcBridge({
      host: new IdleHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window,
    });
    registerAuthIpc(bridge);
    bridge.authSession.setVerified(
      {
        status: "signed-in",
        token: "token-1",
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
        credentialVersion: 0,
      },
      bridge.authSession.beginSet(),
    );
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => answer.promise),
    );
    const handler = electronState.handlers.get(
      RunnerHostInvoke.listRegisteredHosts,
    );
    if (handler === undefined) throw new Error("handler not registered");
    const published = Promise.withResolvers<void>();
    const send = vi.fn((_channel: string, _event: DirectoryGet) =>
      published.resolve(),
    );
    const event = {
      sender: { id: 0, send, isDestroyed: () => false },
      senderFrame: RENDERER.senderFrame,
    };

    const listing = handler(event, "token-1");
    await published.promise;
    const issued = {
      sequence: expect.any(Number),
      path: "directory",
      start: expect.any(Number),
    };
    expect(send.mock.calls).toEqual([
      [RunnerHostEvent.directoryGetTiming, issued],
    ]);

    answer.resolve(new Response(JSON.stringify({ hosts: [] })));
    await expect(listing).resolves.toMatchObject({ kind: "ok" });
    const [first, second] = send.mock.calls;
    if (!first) throw new Error("Missing start receipt");
    expect(send).toHaveBeenCalledTimes(2);
    expect(second).toEqual([
      RunnerHostEvent.directoryGetTiming,
      { ...first[1], end: expect.any(Number) },
    ]);
  });
});
