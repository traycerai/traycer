import { createBrowserSessionsHostDirectory } from "../../browser-sessions/browser-sessions-transport";
import { directoryLogin } from "../../host/registered-host-list";
import {
  DesktopAuthorityIdentitySource,
  DesktopHostFleetSource,
} from "../../selection/desktop-selection-ports";
import { fetchRegisteredHostsUnpinned } from "@traycer-clients/shared/host-client/remote-fetcher";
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
  hostVerificationCode,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { log } from "../../app/logger";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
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
  confirm: vi.fn(async () => ({ response: 1 })),
  handlers: new Map<string, InvokeHandler>(),
}));

vi.mock("electron", () => ({
  dialog: { showMessageBox: electronState.confirm },
  app: {
    getVersion: (): string => "1.0.0",
    getPath: (): string => electronState.userDataPath,
  },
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
  owner: { kind: "user", id: "user-a" },
  pqPublicKey: null,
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
  electronState.confirm.mockClear();
  electronState.userDataPath = mkdtempSync(join(tmpdir(), "desktop-list-"));
  installDesktopHostKeyPins();
});

afterEach(() => {
  clearHostKeyPinStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(electronState.userDataPath, { recursive: true, force: true });
});

function allowWindows(bridge: RunnerIpcBridge) {
  vi.spyOn(
    bridge.windowRegistry,
    "getRecordByWebContentsId",
  ).mockImplementation((id) => ({
    windowId: String(id),
    webContentsId: id,
    window: { ...window },
    initialRoute: null,
  }));
}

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

it("lets one post-verification claim adopt a just-completed read for two seconds with its original coverage", async () => {
  const { bridge } = verifiedBridge();
  const authSession = bridge.authSession;
  const identity = new DesktopAuthorityIdentitySource(authSession);
  const list = electronState.handlers.get(RunnerHostInvoke.listRegisteredHosts);
  if (!list) throw new Error("handler missing");
  const numbered = { ...PINNED, registrationRevision: "7" };
  const initial = () =>
    list(
      RENDERER,
      "token-1",
      "registry-directory:cold-start",
      "hostRecovery.v1",
    );
  let now = 1000;
  let revision: number | undefined;
  const fleet = new DesktopHostFleetSource({
    identity,
    authSession,
    host: bridge.options.host,
    authnBaseUrl: bridge.options.authnBaseUrl,
    listRegisteredHosts: fetchRegisteredHostsUnpinned,
    publishRegistryResponse: (push) => {
      revision = push.fleetRevision;
    },
    now: () => now,
    log: { debug: vi.fn(), warn: vi.fn() },
  });
  bridge.claimVerifiedFleet = () => fleet.claimVerifiedFleet();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => Response.json({ hosts: [numbered] }));
  vi.stubGlobal("fetch", fetcher);
  try {
    await fleet.refresh("desktop-verify:cold-start");
    now += 2000;
    expect(revision).toBeGreaterThan(0);
    const first = await initial();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({
      kind: "ok",
      response: { hosts: [numbered] },
      adoptedInFleetRevision: revision,
      directory: { complete: true },
    });
    expect(fleet.confirmsAbsent("another")).toBe(true);
    await initial();
    expect(fetcher).toHaveBeenCalledTimes(2);

    await fleet.refresh("desktop-verify:cold-start");
    now += 2001;
    await initial();
    expect(fetcher).toHaveBeenCalledTimes(4);

    fetcher.mockResolvedValueOnce(
      Response.json({ hosts: [numbered, numbered] }),
    );
    await fleet.refresh("desktop-verify:cold-start");
    await initial();
    expect(fetcher).toHaveBeenCalledTimes(6);

    await fleet.refresh("desktop-verify:cold-start");
    await fleet.acceptPushedRows({
      response: { hosts: [numbered] },
      readAtMs: now,
      openedAtGeneration: identity.current().generation,
    });
    await initial();
    expect(fetcher).toHaveBeenCalledTimes(8);

    await fleet.refresh("desktop-verify:cold-start");
    const legacy = await list(
      RENDERER,
      "token-1",
      "registry-directory:cold-start",
    );
    expect(legacy).toEqual({
      kind: "ok",
      response: { hosts: [PINNED] },
      adoptedInFleetRevision: revision,
    });
    expect(fetcher).toHaveBeenCalledTimes(9);
    await fleet.refresh("desktop-verify:cold-start");
    authSession.revokeVerification("token-1");
    expect(fleet.claimVerifiedFleet()).toBeNull();
  } finally {
    fleet.dispose();
    identity.dispose();
  }
});

it.each(["both", "static", "pq", "incomplete"])(
  "reconnects Linux after a restart when keys change (%s)",
  async (change) => {
    const { bridge } = verifiedBridge();
    allowWindows(bridge);
    const list = electronState.handlers.get(
      RunnerHostInvoke.listRegisteredHosts,
    );
    if (!list) throw new Error("handler missing");
    const computer = (
      hostId: string,
      pair: string,
      registrationRevision: string,
    ): HostListItem => ({
      ...PINNED,
      hostId,
      kind: "machine",
      platform: "Linux",
      displayName: hostId,
      publicKey: staticKeyHex(pair),
      pqPublicKey: pqKeyWire(pair),
      registrationRevision,
    });
    const original = computer("linux", "first", "7");
    const neighbor = computer("neighbor", "other", "3");
    const replacement = {
      ...computer("linux", "second", "15"),
      ...(change === "pq" ? { publicKey: original.publicKey } : {}),
      ...(change === "static" ? { pqPublicKey: original.pqPublicKey } : {}),
    };
    const notices = vi.spyOn(log, "info").mockClear();
    const read = (hosts: HostListItem[], event: typeof RENDERER) => {
      vi.stubGlobal("fetch", async () => Response.json({ hosts }));
      return list(event, "token-1", "registry-query:timer", "hostRecovery.v1");
    };
    expect(await read([original, neighbor], RENDERER)).toMatchObject({
      kind: "ok",
      response: { hosts: [original, neighbor] },
    });
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    if (change === "incomplete") {
      const partial = { ...replacement, pqPublicKey: null };
      expect(await read([partial], RENDERER)).toMatchObject({
        response: {
          hosts: [],
          blockedHosts: [
            { hostId: "linux", displayName: "linux", canVerify: false },
          ],
        },
      });
    }
    const other = { sender: { id: 1 }, senderFrame: { parent: null } };
    const browser = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => bridge.options.authnBaseUrl,
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: () => directoryLogin(bridge.authSession),
      listRegisteredHosts: fetchRegisteredHostsUnpinned,
      now: Date.now,
    });
    const hosts = [replacement, neighbor];
    const answer = Promise.withResolvers<void>();
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(new URL(url).searchParams.get("include") ?? "");
      if (requests.length === 3) answer.resolve();
      await answer.promise;
      return Response.json({ hosts });
    });
    const windowRead = (event: typeof RENDERER) =>
      list(event, "token-1", "registry-query:timer", "hostRecovery.v1");
    const [first, second, page] = await Promise.all([
      windowRead(RENDERER),
      windowRead(other),
      browser.resolve("linux"),
    ]);
    expect([first, second]).toMatchObject([
      { response: { hosts } },
      { response: { hosts } },
    ]);
    expect(page).toMatchObject({
      kind: "remote",
      registrationRevision: "15",
      publicKey: replacement.publicKey,
    });
    expect(requests).toEqual(
      Array(3).fill("sandboxState,owner,pqKey,registrationRevision"),
    );
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    const reopened = await read([replacement, neighbor], RENDERER);
    expect(reopened).toMatchObject({
      response: { hosts: [replacement, neighbor] },
    });
    expect(reopened).not.toHaveProperty("response.blockedHosts");
    expect(
      notices.mock.calls.filter(
        ([line]) => line === "[host-key-pin] accepted changed key host=linux",
      ),
    ).toHaveLength(1);
  },
);

describe.each(["to a team", "to a person"])(
  "computer transferred %s",
  (direction) => {
    const team = { kind: "team", id: "team-a", name: "Team A" } as const;
    const original: HostListItem = {
      ...PINNED,
      hostId: "linux",
      kind: "machine",
      displayName: "Linux",
      owner: direction === "to a team" ? PINNED.owner : team,
      registrationRevision: "7",
      pqPublicKey: pqKeyWire("first"),
    };
    const replacement: HostListItem = {
      ...original,
      owner: direction === "to a team" ? team : PINNED.owner,
      publicKey: staticKeyHex("new"),
      pqPublicKey: pqKeyWire("new"),
      registrationRevision: "15",
    };
    const partial = { ...replacement, pqPublicKey: null };
    const blocked = {
      hosts: [],
      blockedHosts: [
        { hostId: original.hostId, displayName: "Linux", canVerify: false },
      ],
    };

    async function read(row: HostListItem) {
      const list = electronState.handlers.get(
        RunnerHostInvoke.listRegisteredHosts,
      );
      if (!list) throw new Error("handler missing");
      vi.stubGlobal("fetch", async () => Response.json({ hosts: [row] }));
      return list(
        RENDERER,
        "token-1",
        "registry-query:timer",
        "hostRecovery.v1",
      );
    }

    beforeEach(async () => {
      const { bridge } = verifiedBridge();
      allowWindows(bridge);
      expect(await read(original)).toMatchObject({
        response: { hosts: [original] },
      });
    });

    it("shows the warning until the transferred registration has both keys", async () => {
      expect(await read(partial)).toMatchObject({ response: blocked });
      expect(await read(partial)).toMatchObject({ response: blocked });
      const completed = await read(replacement);
      expect(completed).toMatchObject({ response: { hosts: [replacement] } });
      expect(completed).not.toHaveProperty("response.blockedHosts");
    });

    it("remembers the pending transfer across a restart and refuses a lower registration", async () => {
      expect(await read(partial)).toMatchObject({ response: { hosts: [] } });
      clearHostKeyPinStore();
      installDesktopHostKeyPins();
      const older = await read({
        ...replacement,
        registrationRevision: "11",
        publicKey: staticKeyHex("late"),
        pqPublicKey: pqKeyWire("late"),
      });
      expect(older).toMatchObject({ response: { hosts: [] } });
      expect(older).not.toHaveProperty("response.blockedHosts");
      expect(await read(replacement)).toMatchObject({
        response: { hosts: [replacement] },
      });
    });

    it("warns on a conflicting transfer at the current registration", async () => {
      expect(
        await read({ ...replacement, registrationRevision: "7" }),
      ).toMatchObject({ response: blocked });
    });
  },
);

it("withholds a duplicate across owners before pinning and still serves the neighbour", async () => {
  verifiedBridge();
  const list = electronState.handlers.get(RunnerHostInvoke.listRegisteredHosts);
  if (!list) throw new Error("handler not registered");
  const second = {
    ...PINNED,
    owner: { kind: "team", id: "team-a", name: "Team A" },
    publicKey: staticKeyHex("team"),
  };
  const neighbour = { ...PINNED, hostId: "neighbour" };
  const missing = { ...PINNED, hostId: "missing", owner: undefined };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ hosts: [PINNED, neighbour, second, missing] }),
    )
    .mockResolvedValueOnce(Response.json({ hosts: [second, neighbour] }));
  vi.stubGlobal("fetch", fetcher);
  expect(await list(RENDERER, "token-1")).toEqual({
    kind: "ok",
    response: { hosts: [neighbour] },
  });
  expect(await list(RENDERER, "token-1")).toMatchObject({
    kind: "ok",
    response: { hosts: [second, neighbour] },
  });
});

it("discards a retired window read before it learns a key", async () => {
  verifiedBridge();
  const list = electronState.handlers.get(RunnerHostInvoke.listRegisteredHosts);
  if (!list) throw new Error("handler not registered");
  const sent = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const next = { ...PINNED, publicKey: staticKeyHex("current") };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(() => {
      sent.resolve();
      return late.promise;
    })
    .mockImplementation(async () => Response.json({ hosts: [next] }));
  vi.stubGlobal("fetch", fetcher);
  const retired = list(RENDERER, "token-1");
  await sent.promise;
  expect(await list(RENDERER, "token-1")).toMatchObject({
    kind: "ok",
    response: { hosts: [next] },
  });
  late.resolve(Response.json({ hosts: [PINNED] }));
  expect(await retired).toMatchObject({
    kind: "network-error",
    discarded: true,
  });
  expect(await list(RENDERER, "token-1")).toMatchObject({
    kind: "ok",
    response: { hosts: [next] },
  });
});

it("discards a delayed arrival after navigation and never pins its old key", async () => {
  verifiedBridge();
  const list = electronState.handlers.get(RunnerHostInvoke.listRegisteredHosts);
  if (!list) throw new Error("handler not registered");
  const sender = { id: 0, mainFrame: RENDERER.senderFrame };
  const sent = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<Response>();
  const replacement = {
    ...PINNED,
    publicKey: staticKeyHex("after navigation"),
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => {
        sent.resolve();
        return reply.promise;
      })
      .mockResolvedValueOnce(Response.json({ hosts: [replacement] })),
  );
  const retired = list(
    { ...RENDERER, sender },
    "token-1",
    "arrival",
    "hostRecovery.v1",
  );
  await sent.promise;
  sender.mainFrame = { parent: null };
  reply.resolve(Response.json({ hosts: [PINNED] }));
  expect(await retired).toMatchObject({
    kind: "network-error",
    discarded: true,
  });
  expect(
    await list({ sender, senderFrame: sender.mainFrame }, "token-1"),
  ).toEqual({ kind: "ok", response: { hosts: [replacement] } });
});

it("checks a window registry independently, returning only the pinned IPC result and dropping its base on rotation", async () => {
  const { rotate } = verifiedBridge();
  const handler = electronState.handlers.get(
    RunnerHostInvoke.listRegisteredHosts,
  );
  if (!handler) throw new Error("handler not registered");
  const data = { hosts: [PINNED] };
  const digest = listAnswerDigest(
    "hosts",
    { include: "sandboxState,owner,pqKey,registrationRevision" },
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
  const query = { include: "sandboxState,owner,pqKey,registrationRevision" };
  const base = listAnswerDigest("hosts", query, seed);
  const digest = listAnswerDigest("hosts", query, updated);

  async function pendingCheck() {
    const { rotate, bridge } = verifiedBridge();
    allowWindows(bridge);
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
      );
    vi.stubGlobal("fetch", fetcher);
    const frames = [RENDERER.senderFrame, { parent: null }];
    const read = (id: number) =>
      handler(
        { senderFrame: frames[id], sender: { id } },
        "token-1",
        "registry-directory:ring",
      );
    await read(0);
    fetcher
      .mockClear()
      .mockResolvedValueOnce(
        Response.json(seed, { headers: { [LIST_CHECK_HEADER]: "hosts/1" } }),
      )
      .mockImplementationOnce(() => {
        sent.resolve();
        return reply.promise;
      });
    await read(1);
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
      if (id === 0)
        expect(await older).toMatchObject({
          kind: "network-error",
          discarded: true,
        });
      else expect(await older).toStrictEqual(newer);
      expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
        "GET",
        "POST",
        "POST",
        "GET",
        ...(id === 0 ? [] : ["GET"]),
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

it("gives each arriving window its own answer", async () => {
  const { bridge } = verifiedBridge();
  allowWindows(bridge);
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
  const read = (id: number) =>
    handler(
      { senderFrame: { parent: null }, sender: { id } },
      "token-1",
      "arrival",
    );
  const first = read(0);
  await started.promise;
  expect(await read(1)).toEqual({ kind: "ok", response: { hosts: [] } });
  held.resolve(Response.json({ hosts: [PINNED] }));
  expect(await first).not.toHaveProperty("joined");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

const pause = vi.hoisted(() => ({
  read: null as null | (() => Promise<void>),
  stage: null as null | (() => Promise<void>),
}));
vi.mock("../../app/json-file-store", async (orig) => {
  const real = await orig<typeof import("../../app/json-file-store")>();
  return {
    ...real,
    createJsonFileStore: <T>(
      path: string,
      fallback: T,
      parse: (value: unknown) => T,
    ) => {
      const file = real.createJsonFileStore(path, fallback, parse);
      return {
        ...file,
        loadStrict: async () => {
          const value = await file.loadStrict();
          if (path.endsWith("host-key-pins.json")) await pause.read?.();
          return value;
        },
      };
    },
  };
});
vi.mock("../../app/durable-file-write", async (orig) => {
  const real = await orig<typeof import("../../app/durable-file-write")>();
  return {
    ...real,
    writeFileDurably: async (
      ...args: Parameters<typeof real.writeFileDurably>
    ) => {
      await real.writeFileDurably(...args);
      if (args[0].includes("host-key-pins.json")) await pause.stage?.();
    },
  };
});

describe("reviewing a changed computer key", () => {
  const old = {
    ...PINNED,
    kind: "machine" as const,
    pqPublicKey: pqKeyWire("first"),
  };
  const next = {
    ...old,
    publicKey: staticKeyHex("second"),
    pqPublicKey: pqKeyWire("second"),
  };
  async function read(row: HostListItem | null) {
    const list = electronState.handlers.get(
      RunnerHostInvoke.listRegisteredHosts,
    );
    if (!list) throw Error("missing list");
    vi.stubGlobal("fetch", async () =>
      Response.json({ hosts: row ? [row] : [] }),
    );
    return list(RENDERER, "token-1", "registry-query:timer", "hostRecovery.v1");
  }
  function review() {
    const verify = electronState.handlers.get(RunnerHostInvoke.verifyHostKey);
    if (!verify) throw Error("missing review");
    return verify(
      RENDERER,
      next.hostId,
      hostVerificationCode(next.hostId, next.publicKey, next.pqPublicKey),
    );
  }
  beforeEach(async () => {
    const { bridge } = verifiedBridge();
    allowWindows(bridge);
    expect(await read(old)).toMatchObject({ response: { hosts: [old] } });
  });
  it("admits the verified replacement on the next connection", async () => {
    expect(await read(next)).toMatchObject({
      response: { hosts: [], blockedHosts: [{ canVerify: true }] },
    });
    expect(await review()).toBe(true);
    expect(electronState.confirm).toHaveBeenCalledOnce();
    expect(await read(next)).toMatchObject({ response: { hosts: [next] } });
  });
  it("leaves an equal numbered change blocked and a higher one to the directory", async () => {
    await read({ ...old, registrationRevision: "0" });
    expect(await read({ ...next, registrationRevision: "0" })).toMatchObject({
      response: { hosts: [], blockedHosts: [{ canVerify: false }] },
    });
    expect(await review()).toBe(false);
    expect(electronState.confirm).not.toHaveBeenCalled();
    expect(await read({ ...next, registrationRevision: "1" })).toMatchObject({
      response: { hosts: [{ registrationRevision: "1" }] },
    });
  });
  it("remembers a zero first returned by the confirmation read", async () => {
    await read(next);
    electronState.confirm.mockImplementationOnce(async () => {
      vi.stubGlobal("fetch", async () =>
        Response.json({ hosts: [{ ...old, registrationRevision: "0" }] }),
      );
      return { response: 1 };
    });
    expect(await review()).toBe(false);
    clearHostKeyPinStore();
    installDesktopHostKeyPins();
    expect(await read(next)).toMatchObject({ response: { hosts: [] } });
    expect(await review()).toBe(false);
    expect(electronState.confirm).toHaveBeenCalledOnce();
  });
  it("never offers a team key for personal approval", async () => {
    const team = { kind: "team" as const, id: "team-a", name: "Team A" };
    await read({ ...old, owner: team });
    expect(await read({ ...next, owner: team })).toMatchObject({
      response: { hosts: [], blockedHosts: [{ canVerify: false }] },
    });
    expect(await review()).toBe(false);
    expect(electronState.confirm).not.toHaveBeenCalled();
  });
  it.each(["complete", "pending"])(
    "honors a %s zero arriving in the dialog and after restart",
    async (kind) => {
      expect(await read(next)).toMatchObject({
        response: { blockedHosts: [{ canVerify: true }] },
      });
      electronState.confirm.mockImplementationOnce(async () => {
        await read({
          ...old,
          registrationRevision: "0",
          pqPublicKey: kind === "pending" ? null : old.pqPublicKey,
        });
        vi.stubGlobal("fetch", async () => Response.json({ hosts: [next] }));
        return { response: 1 };
      });
      expect(await review()).toBe(false);
      expect(electronState.confirm).toHaveBeenCalledOnce();
      clearHostKeyPinStore();
      installDesktopHostKeyPins();
      expect(await read(next)).toMatchObject({ response: { hosts: [] } });
      expect(await review()).toBe(false);
      expect(electronState.confirm).toHaveBeenCalledOnce();
    },
  );

  it.each(["absent", "team", "other pair", "unchanged"])(
    "checks the directory again during the approval save (%s)",
    async (kind) => {
      await read(next);
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const step = kind === "absent" ? "stage" : "read";
      pause[step] = () => {
        pause[step] = null;
        entered.resolve();
        return resume.promise;
      };
      const pending = review();
      const team = {
        ...next,
        owner: { kind: "team" as const, id: "team-a", name: "Team A" },
      };
      const rows: Record<string, HostListItem | null> = {
        absent: null,
        team,
        "other pair": { ...next, publicKey: staticKeyHex("third") },
        unchanged: next,
      };
      try {
        await entered.promise;
        expect(electronState.confirm).toHaveBeenCalledOnce();
        const result = await read(rows[kind] ?? null);
        expect(result).toMatchObject(
          kind === "absent"
            ? { kind: "ok", directory: { complete: true } }
            : {
                kind: "ok",
                response: { blockedHosts: [{ canVerify: kind !== "team" }] },
              },
        );
      } finally {
        pause[step] = null;
        resume.resolve();
      }
      expect(await pending).toBe(kind === "unchanged");
      clearHostKeyPinStore();
      installDesktopHostKeyPins();
      if (kind === "team")
        expect(await read(team)).toMatchObject({ response: { hosts: [] } });
      else {
        const pinned = kind === "unchanged" ? next : old;
        expect(await read(pinned)).toMatchObject({
          response: { hosts: [pinned] },
        });
      }
    },
  );
});
