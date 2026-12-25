import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextLoop } from "node:timers/promises";
import { vi } from "vitest";
import { z } from "zod";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { DesktopPublishedHostSnapshot } from "../../ipc-contracts/host-types";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../electron-main/auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../electron-main/desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../electron-main/desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../electron-main/desktop-state/desktop-state-service";
import { LandingSendStore } from "../../electron-main/desktop-state/landing-send-store";
import { nodeUndeliveredSendsFs } from "../../electron-main/desktop-state/undelivered-sends-store";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../electron-main/auth/__tests__/jws-fixture";
import { RecordingLogger } from "../../electron-main/desktop-state/__tests__/desktop-state-test-support";
import { __resetHostRemovalStateForTest } from "../../electron-main/host/host-removal-state";
import { RunnerIpcBridge } from "../../electron-main/ipc/register-runner-ipc";
import type { IpcHostLifecycle } from "../../electron-main/ipc/runner-ipc-bridge";
import {
  buildStoredCredentials,
  FakeAuthTokenStore,
} from "../../electron-main/ipc/__tests__/fake-auth-token-store";
import { FakeHostController } from "../../electron-main/ipc/__tests__/fake-host-controller";
import { BootWindow } from "../../electron-main/startup/__tests__/boot-fixtures";
import { DesktopStateStore } from "../../electron-main/windows/desktop-state-store";
import { EpicWindowOwnership } from "../../electron-main/windows/epic-window-ownership";
import {
  createEmptyPerWindowSnapshot,
  PerWindowState,
} from "../../electron-main/windows/per-window-state";
import { WindowRegistry } from "../../electron-main/windows/window-registry";
import type { DesktopPreloadBridge } from "../desktop-runner-host";

// A window's page over the real main: its bridge, sign-in, saved settings and
// saved tabs, through the real preload. Only Electron between the two, the
// credentials file and the local host are replaced.

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Listener = (event: unknown, payload: unknown) => void;
type SyncListener = (
  event: { returnValue: unknown },
  ...args: unknown[]
) => void;

/** One window's page, and what is on its way between it and main. */
export interface Page {
  readonly contents: EventEmitter & { readonly id: number };
  readonly listeners: Map<string, Set<Listener>>;
  /** Every question the page has sent, by its channel. */
  readonly asked: string[];
  readonly unanswered: Set<Promise<unknown>>;
  readonly notices: Array<() => void>;
  /** A question that reaches main only `until` then. */
  slow: { readonly channel: string; readonly until: Promise<void> } | null;
  exposed: DesktopPreloadBridge | null;
}

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  syncListeners: new Map<string, SyncListener>(),
  userData: "",
}));

vi.mock("@sentry/electron/main", () => ({}));
vi.mock("electron-updater", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  return { autoUpdater: new Emitter() };
});
vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  return {
    app: {
      getVersion: () => "1.0.0",
      getPath: () => electron.userData,
      on: () => undefined,
      off: () => undefined,
    },
    autoUpdater: new Emitter(),
    BrowserWindow: { fromWebContents: () => null },
    ipcMain: {
      handle: (channel: string, handler: Handler) => {
        electron.handlers.set(channel, handler);
      },
      removeHandler: (channel: string) => {
        electron.handlers.delete(channel);
      },
      on: (channel: string, listener: SyncListener) => {
        electron.syncListeners.set(channel, listener);
      },
      removeListener: (channel: string) => {
        electron.syncListeners.delete(channel);
      },
    },
  };
});

/** Electron as `page`'s preload sees it. */
export function electronOf(page: Page) {
  const event = () => ({
    returnValue: undefined,
    sender: page.contents,
    senderFrame: { parent: null },
  });
  return {
    contextBridge: {
      exposeInMainWorld: (_name: string, value: DesktopPreloadBridge) => {
        page.exposed = value;
      },
    },
    ipcRenderer: {
      invoke: (channel: string, ...args: unknown[]): Promise<unknown> => {
        page.asked.push(channel);
        const send = (): Promise<unknown> => {
          const answer = Promise.resolve()
            .then(() => electron.handlers.get(channel)?.(event(), ...args))
            .then((value) => structuredClone(value));
          const over = (): void => {
            page.unanswered.delete(answer);
          };
          page.unanswered.add(answer);
          answer.then(over, over);
          return answer;
        };
        return page.slow?.channel === channel
          ? page.slow.until.then(send)
          : send();
      },
      on: (channel: string, listener: Listener) => {
        const listeners = page.listeners.get(channel) ?? new Set();
        page.listeners.set(channel, listeners.add(listener));
      },
      removeListener: (channel: string, listener: Listener) => {
        page.listeners.get(channel)?.delete(listener);
      },
      sendSync: (channel: string, ...args: unknown[]): unknown => {
        const asked = event();
        electron.syncListeners.get(channel)?.(asked, ...args);
        return asked.returnValue ?? null;
      },
    },
    webUtils: { getPathForFile: () => "" },
  };
}

class StoppedHost extends EventEmitter implements IpcHostLifecycle {
  readonly pidMetadataFile = join(world.root, "pid.json");
  readonly identityEnrollmentFile = join(world.root, "enrollment.json");
  readonly isDisposed = false;

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return null;
  }
  noteEndpointAnswered(): void {}
  notifyRespawning(): void {}
  reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null> {
    return Promise.resolve(null);
  }
  ensureWatcherInstalled(): void {}
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  getRecentLogTail(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

export const LOCAL_HOST_ID = "host-1";
export const ALICE = "alice";
export const BOB = "bob";
export const savedTab = {
  id: "tab-saved",
  epicId: "epic-saved",
  name: "Saved",
};
export const movedTab = {
  id: "tab-moved",
  epicId: "epic-moved",
  name: "Moved",
};
export const aliceDraft: PerWindowLandingDraft = {
  id: "draft-alice",
  content: { type: "doc" },
  selection: null,
  lastTouchedAt: 0,
  settings: null,
  workspace: null,
  closed: null,
};

/** What the cloud knows of `id`, whose name is their id. */
function userRecord(id: string): AuthenticatedUser {
  const known = createAuthenticatedUserFixture(undefined);
  return { ...known, user: { ...known.user, id, name: id } };
}

const signingKey = createSigningKey("early-start", "bearer");

/** An access token of `accountId` that ends `inMs` from now. */
export function tokenOf(accountId: string, inMs: number): string {
  return signingKey.sign(userBearerClaims(accountId, Date.now() + inMs));
}

/** The cloud, as far as a window's start asks it: whose token is this? */
export function answerAsCloud(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Promise<Response> {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  if (pathname === "/api/jwks")
    return Promise.resolve(jwksResponse([signingKey.publicJwk]));
  const token = new Headers(init?.headers).get("Authorization") ?? "";
  if (pathname !== "/api/v3/user/negotiated" || token === "")
    return Promise.reject(new Error(`nobody answers ${pathname}`));
  const { id } = z
    .object({ id: z.string() })
    .parse(
      JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()),
    );
  return Promise.resolve(
    Response.json(userRecord(id), {
      headers: { "x-traycer-user-record-version": "2.0" },
    }),
  );
}

/** One test's saved files, its main and that main's windows. */
export const world: {
  root: string;
  windowsFile: string;
  credentials: () =>
    | StoredCredentials
    | null
    | Promise<StoredCredentials | null>;
  pages: Page[];
  /** Main's notices travel apart from its answers, so either can come first. */
  noticesFirst: boolean;
} = {
  root: "",
  windowsFile: "",
  credentials: () => null,
  pages: [],
  noticesFirst: false,
};

export interface Main {
  readonly authSession: DesktopAuthSession;
  readonly authTokenStore: FakeAuthTokenStore;
  readonly windows: PerWindowState;
  openWindow(windowId: string): Page;
  quit(): Promise<void>;
}

/** What each of Alice's windows had open when it was last saved. */
export const startPageOpen = {
  activeRoute: `/draft/${aliceDraft.id}`,
};
export const chatOpen = {
  activeTabId: savedTab.id,
  activeRoute: `/epics/${savedTab.epicId}/${savedTab.id}`,
  tabStripLayout: {
    version: 2,
    items: [
      {
        kind: "tab",
        id: `tab:epic:${savedTab.id}`,
        ref: { kind: "epic", id: savedTab.id },
      },
    ],
    activeItemId: `tab:epic:${savedTab.id}`,
    activationHistory: [{ kind: "epic", id: savedTab.id }],
    systemTabs: { history: null, settings: null },
  },
  canvasByTabId: {
    [savedTab.id]: {
      root: {
        kind: "pane",
        id: "pane-1",
        tabInstanceIds: ["tile-1"],
        activeTabId: "tile-1",
        previewTabId: null,
        activationHistory: ["tile-1"],
      },
      activePaneId: "pane-1",
      tilesByInstanceId: {
        "tile-1": {
          type: "chat",
          id: "chat-1",
          instanceId: "tile-1",
          name: "Chat",
          hostId: LOCAL_HOST_ID,
        },
      },
      sizesByGroupId: {},
    },
  },
};

/** This computer's host has run before; it isn't running now. */
export async function knowLocalHost(): Promise<void> {
  await writeFile(
    join(world.root, "enrollment.json"),
    JSON.stringify({ hostId: LOCAL_HOST_ID }),
  );
}

/** Leaves tabs and a start-page draft of Alice's for `windowId`. */
export async function saveWindows(
  windowIds: readonly string[],
  open: typeof startPageOpen | typeof chatOpen,
): Promise<void> {
  const file = new DesktopStateStore({
    filePath: world.windowsFile,
    logger: new RecordingLogger(),
  });
  await file.load();
  await file.mountLandingAccount(
    credentialAccountHash(ALICE),
    () => true,
    () => true,
  );
  const written = file.setWindowSnapshots(
    Object.fromEntries(
      windowIds.map((windowId) => [
        windowId,
        {
          ...createEmptyPerWindowSnapshot(),
          epicTabs: [savedTab],
          landingDrafts: [aliceDraft],
          activeLandingDraftId: aliceDraft.id,
          neutralActiveRoute: "/",
          ...open,
        },
      ]),
    ),
    [],
    null,
  );
  await file.flush();
  await written;
}

/** This person has been through the tour a first start begins with. */
export function finishTour(): void {
  window.localStorage.setItem(
    "traycer-gui-app:onboarding",
    JSON.stringify({
      version: 2,
      state: {
        completedAt: 1,
        setupReminderDismissed: true,
        moveInvitationAnswered: true,
      },
    }),
  );
}

/** The parts of desktop startup that a window's first questions reach. */
export async function startMain(): Promise<Main> {
  const logger = new RecordingLogger();
  const authSession = new DesktopAuthSession();
  const accounts = new DesktopStateAdmissions(authSession);
  const service = new DesktopStateService({
    directory: join(world.root, "desktop-state"),
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock: systemDesktopStateClock,
    logger,
  });
  await service.load();
  const store = new DesktopStateStore({ filePath: world.windowsFile, logger });
  await store.load();
  store.bindClearFence(service);
  const windows = new PerWindowState(store);
  const stopAccounts = windows.followAccounts(accounts);
  windows.followAcceptedClear(() => service.publishedClearRevision());
  const landingSends = new LandingSendStore({
    directory: join(world.root, "desktop-state"),
    fs: nodeUndeliveredSendsFs,
    clock: systemDesktopStateClock,
    logger,
    ledger: service,
  });
  landingSends.setAccountRetirementEvidence(() =>
    service.sharedAccountRecordsReady(),
  );
  landingSends.load();
  windows.bindDeliveredLandingDrafts(landingSends);
  const authTokenStore = new FakeAuthTokenStore(async () =>
    world.credentials(),
  );
  const opened = new Map<string, Page>();
  const registry = new WindowRegistry<BootWindow>({
    createWindow: ({ windowId }) => {
      const page: Page = {
        contents: Object.assign(new EventEmitter(), { id: opened.size + 1 }),
        listeners: new Map(),
        asked: [],
        unanswered: new Set(),
        notices: [],
        slow: null,
        exposed: null,
      };
      opened.set(windowId, page);
      world.pages.push(page);
      const window = new BootWindow(windowId, page.contents.id);
      window.onSend(({ channel, payload }) => {
        const sent = structuredClone(payload);
        const deliver = (): void => {
          for (const listener of page.listeners.get(channel) ?? [])
            listener({}, sent);
        };
        if (world.noticesFirst) deliver();
        else page.notices.push(deliver);
      });
      return window;
    },
    loadWindow: () => Promise.resolve(),
  });
  const bridge = new RunnerIpcBridge({
    host: new StoppedHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "https://authn.example.invalid",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore,
    windowRegistry: registry,
    ownership: new EpicWindowOwnership(store),
    perWindowState: windows,
    authSession,
    quitState: undefined,
  });
  bridge.install();
  bridge.installDesktopState(service, accounts, null);
  bridge.installLandingSends(landingSends, windows);
  return {
    authSession,
    authTokenStore,
    windows,
    openWindow: (windowId) => {
      registry.createWithId({ windowId, initialRoute: null, beforeLoad: null });
      const page = opened.get(windowId);
      if (page === undefined) throw new Error(`${windowId} was not made`);
      return page;
    },
    quit: async () => {
      bridge.dispose();
      registry.dispose();
      stopAccounts();
      accounts.dispose();
      landingSends.dispose();
      await store.flush();
      await service.flush();
    },
  };
}

/** Waits until nothing is on its way between `page` and main. */
export async function settled(page: Page): Promise<void> {
  do {
    for (const deliver of page.notices.splice(0)) deliver();
    await Promise.allSettled(page.unanswered);
    await nextLoop();
  } while (page.unanswered.size > 0 || page.notices.length > 0);
}

/** Main opens another window's tab beside the ones `windowId` has. */
export async function moveTabInto(main: Main, windowId: string): Promise<void> {
  const { landingAdmissionId } = main.windows.landingProjection(windowId);
  await main.windows.update(windowId, {
    ...(landingAdmissionId === undefined ? {} : { landingAdmissionId }),
    epicTabs: [savedTab, movedTab],
  });
}

/** Another window signs `userId` in, in place of whoever was. */
export function signInElsewhere(main: Main, userId: string): void {
  signOutElsewhere(main);
  const pair = buildStoredCredentials(userId, tokenOf(userId, 3_600_000));
  world.credentials = () => pair;
  main.authTokenStore.emit({ revision: 2, present: true, userId });
}

/** Another window signs out: the credentials file and main name nobody. */
export function signOutElsewhere(main: Main): void {
  const { token, profile } = main.authSession.get();
  world.credentials = () => null;
  if (token !== null && profile !== null)
    main.authSession.recordCredentialEnd({
      accountId: profile.userId,
      token,
      committedToken: token,
      retired: false,
    });
  main.authTokenStore.emit({ revision: 1, present: false, userId: null });
}

/** This window has seen `userId`'s sign-in confirmed before. */
export async function rememberUser(userId: string): Promise<void> {
  const { writeProvisionalSessionSnapshot } =
    await import("@/lib/auth/provisional-session-snapshot");
  const { writeEncryptedItem } = await import("../secure-local-storage");
  await writeProvisionalSessionSnapshot(
    {
      get: () => Promise.resolve(null),
      set: async (key, value) => writeEncryptedItem(key, value),
      delete: () => Promise.resolve(),
    },
    userRecord(userId),
  );
}

/** Alice is signed in and left a tab and a draft in each of two windows. */
export async function leaveAliceSignedIn(): Promise<void> {
  __resetHostRemovalStateForTest();
  world.root = await mkdtemp(join(tmpdir(), "traycer-early-start-"));
  await mkdir(join(world.root, "desktop-state"));
  electron.userData = world.root;
  world.windowsFile = join(world.root, "desktop-windows.json");
  world.pages = [];
  world.noticesFirst = false;
  const pair = buildStoredCredentials(ALICE, tokenOf(ALICE, 3_600_000));
  world.credentials = () => pair;
  await saveWindows(["window-a", "window-b"], startPageOpen);
  await rememberUser(ALICE);
}

export async function removeSavedFiles(): Promise<void> {
  window.localStorage.clear();
  vi.doUnmock("electron");
  await rm(world.root, { recursive: true, force: true });
}
