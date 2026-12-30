/**
 * The registry and verifyHostKey handlers over the real durable pin store: whose changed key
 * it will take to the confirmation prompt. Only Electron and the registry read
 * are faked.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST_CHECK_HEADER,
  listAnswerDigest,
} from "@traycer/protocol/common/list-check";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
  hostVerificationCode,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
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

function verifiedBridge() {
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
  const verify = (token: string) =>
    bridge.authSession.setVerified(
      {
        status: "signed-in",
        token,
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
        credentialVersion: 0,
      },
      bridge.authSession.beginSet(),
    );

  verify("token-1");
  return { rotate: verify, bridge };
}

it("checks a window registry independently, returning only the pinned IPC result and dropping its base on rotation", async () => {
  const { rotate } = verifiedBridge();
  const handler = electronState.handlers.get(
    RunnerHostInvoke.listRegisteredHosts,
  );
  if (!handler) throw new Error("handler not registered");
  const data = { hosts: [PINNED] };
  const digest = listAnswerDigest(
    "hosts",
    { include: "sandboxState,owner,pqKey" },
    data,
  );
  const fetcher = vi.fn<typeof fetch>(async (_input, init) =>
    init?.method === "POST"
      ? Response.json({ rev: 1, kind: "unchanged", base: digest, digest })
      : Response.json(data, { headers: { [LIST_CHECK_HEADER]: "hosts/1" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const read = (token: string) =>
    handler(RENDERER, token, "registry-query:timer");
  const first = await read("token-1");
  expect(first).toMatchObject({ kind: "ok", response: data });
  expect(await read("token-1")).toStrictEqual(first);
  rotate("token-2");
  expect(await read("token-2")).toStrictEqual(first);
  expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
    "GET",
    "POST",
    "GET",
  ]);
  expect(first).not.toHaveProperty("candidate");
});

describe("overlapping window registry checks", () => {
  const seed = { hosts: [PINNED] };
  const updated = { hosts: [{ ...PINNED, displayName: "Updated" }] };
  const query = { include: "sandboxState,owner,pqKey" };
  const base = listAnswerDigest("hosts", query, seed);
  const digest = listAnswerDigest("hosts", query, updated);

  async function pendingCheck() {
    const { rotate, bridge } = verifiedBridge();
    vi.spyOn(
      bridge.windowRegistry,
      "getRecordByWebContentsId",
    ).mockImplementation((id) => ({
      windowId: String(id),
      webContentsId: id,
      window: { ...window },
      initialRoute: null,
    }));
    const handler = electronState.handlers.get(
      RunnerHostInvoke.listRegisteredHosts,
    );
    if (!handler) throw new Error("handler not registered");
    const sent = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(seed, { headers: { [LIST_CHECK_HEADER]: "hosts/1" } }),
      )
      .mockImplementationOnce(() => {
        sent.resolve();
        return reply.promise;
      });
    vi.stubGlobal("fetch", fetcher);
    const read = (id: number) =>
      handler(
        { ...RENDERER, sender: { id } },
        "token-1",
        "registry-directory:ring",
      );
    await read(0);
    const older = read(0);
    await sent.promise;
    async function finishNewerFallback(id: number) {
      fetcher
        .mockResolvedValueOnce(Response.json({}, { status: 404 }))
        .mockResolvedValueOnce(Response.json(updated));
      const newer = await read(id);
      expect(newer).toMatchObject({ kind: "ok", response: updated });
      return newer;
    }
    return { rotate, fetcher, read, older, reply, finishNewerFallback };
  }

  it.each([1, 0])(
    "recovers a late 404 after renderer %i has finished its own fallback",
    async (id) => {
      const { fetcher, finishNewerFallback, older, reply } =
        await pendingCheck();
      const newer = await finishNewerFallback(id);
      fetcher.mockResolvedValueOnce(Response.json(updated));
      reply.resolve(Response.json({}, { status: 404 }));
      expect(await older).toStrictEqual(newer);
      expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
        "GET",
        "POST",
        "POST",
        "GET",
        "GET",
      ]);
    },
  );

  it.each(["before", "during"])(
    "rejects a late fallback when the credential rotates %s recovery",
    async (when) => {
      const { rotate, fetcher, finishNewerFallback, older, reply } =
        await pendingCheck();
      await finishNewerFallback(1);
      const recovery = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();
      fetcher.mockImplementationOnce(() => {
        started.resolve();
        return recovery.promise;
      });
      if (when === "before") rotate("token-2");
      reply.resolve(Response.json({}, { status: 404 }));
      if (when === "during") {
        await started.promise;
        rotate("token-2");
      }
      recovery.resolve(Response.json(updated));
      expect(await older).toMatchObject({ kind: "network-error" });
      expect(fetcher).toHaveBeenCalledTimes(when === "before" ? 4 : 5);
    },
  );

  it("checks pins on the late caller's recovery without installing its hint", async () => {
    const { fetcher, read, finishNewerFallback, older, reply } =
      await pendingCheck();
    await finishNewerFallback(1);
    const changed = { ...PINNED, publicKey: staticKeyHex("replacement") };
    fetcher
      .mockResolvedValueOnce(
        Response.json(
          { hosts: [changed] },
          { headers: { [LIST_CHECK_HEADER]: "hosts/1" } },
        ),
      )
      .mockResolvedValueOnce(Response.json(updated));
    reply.resolve(Response.json({}, { status: 404 }));
    expect(await older).toMatchObject({
      kind: "ok",
      response: { hosts: [], blockedHosts: [{ hostId: PINNED.hostId }] },
    });
    await read(1);
    expect(fetcher.mock.calls[5][1]?.method).toBe("GET");
  });

  it.each(["patch", "whole"])(
    "delivers a late valid %s without a recovery GET",
    async (kind) => {
      const { fetcher, read, older, reply } = await pendingCheck();
      const answer = {
        rev: 1,
        kind,
        base,
        digest,
        ...(kind === "patch" ? { order: updated.hosts } : { data: updated }),
      };
      fetcher.mockResolvedValueOnce(Response.json(answer));
      const newer = await read(1);
      expect(newer).toMatchObject({ kind: "ok", response: updated });
      reply.resolve(Response.json(answer));
      expect(await older).toStrictEqual(newer);
      expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
        "GET",
        "POST",
        "POST",
      ]);
    },
  );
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
      verifiedBridge();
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

it.each([true, false])(
  "marks only the joining window on an arrival read (rotate %s)",
  async (replace) => {
    const { bridge, rotate } = verifiedBridge();
    vi.spyOn(
      bridge.windowRegistry,
      "getRecordByWebContentsId",
    ).mockImplementation((id) => ({
      windowId: String(id),
      webContentsId: id,
      window: { ...window },
      initialRoute: null,
    }));
    const handler = electronState.handlers.get(
      RunnerHostInvoke.listRegisteredHosts,
    );
    if (!handler) throw new Error("handler not registered");
    const held = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => {
        started.resolve();
        return held.promise;
      })
      .mockImplementation(async () => Response.json({ hosts: [] }));
    vi.stubGlobal("fetch", fetcher);
    const read = (id: number, token: string) =>
      handler({ ...RENDERER, sender: { id } }, token, "arrival");
    const first = read(0, "token-1");
    await started.promise;
    const second = read(1, "token-1");
    if (!replace) {
      held.resolve(Response.json({ hosts: [] }));
      expect(await first).not.toHaveProperty("joined");
      expect(await second).toMatchObject({ kind: "ok", joined: true });
      expect(fetcher).toHaveBeenCalledOnce();
      return;
    }
    rotate("token-2");
    expect(await read(1, "token-2")).toMatchObject({ kind: "ok" });
    held.resolve(Response.json({ hosts: [PINNED] }));
    expect(await Promise.all([first, second])).toEqual([
      { kind: "network-error" },
      { kind: "network-error", joined: true },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);
