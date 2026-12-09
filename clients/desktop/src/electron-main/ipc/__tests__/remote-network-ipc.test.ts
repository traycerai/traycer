// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserViewNativeTabCapability } from "@traycer-clients/shared/platform/browser-view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { BrowserViewEnsureTab } from "../../browser-view/browser-view-port";
import type { RemoteNetworkAnswer } from "../../browser-view/remote-network/remote-networks";

interface FakeSession {
  readonly partition: string;
  clearStorageDataCalls: number;
  clearCacheCalls: number;
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  readonly cookies: {
    get(): Promise<never[]>;
    on(): void;
    off(): void;
  };
}

const state = vi.hoisted(() => ({
  userDataDir: "",
  sessions: new Map<string, FakeSession>(),
  deferClearPartition: null as string | null,
  releaseClear: null as (() => void) | null,
  /** Partitions whose `clearStorageData` rejects, as Chromium's can. */
  failingClears: new Set<string>(),
  /** What `RemoteNetworks.ensure` answers in place of building a network. */
  ensureAnswer: null as {
    readonly kind: "ready";
    readonly partition: string;
    readonly mode: "direct";
  } | null,
  siteClears: [] as Array<{
    readonly domain: string;
    readonly partition: string;
  }>,
  realTabClearTarget: null as {
    readonly domain: string;
    readonly guestSession: FakeSession;
  } | null,
  closeRealTabsCalls: [] as Array<{
    readonly windowId: string;
    readonly tabs: readonly BrowserViewNativeTabCapability[];
  }>,
  liveTabsByWindowEpic: new Map<
    string,
    readonly BrowserViewNativeTabCapability[]
  >(),
  endNetworksExceptCalls: [] as Array<string | null>,
  /** Each `endNetworksOffCurrentPartition`, with how many reports preceded it. */
  endedOffCurrentPartition: [] as number[],
  /** Makes the next `endNetworksOffCurrentPartition` throw. */
  endOffCurrentPartitionThrows: false,
  clearSiteInTabCalls: [] as Array<{
    readonly domain: string;
    readonly guestSession: object;
  }>,
  confirmationDetails: [] as Array<{
    readonly title: string;
    readonly message: string;
    readonly detail: string;
  }>,
  managerOptions: null as {
    readonly observePrimaryProfileOrigin: (
      url: string,
      webContents: { readonly session: object },
      profile: "primary" | "isolated",
    ) => void;
    readonly isCurrentPrimaryPartition: (partition: string) => boolean;
    readonly resolvePartition: (
      input: BrowserViewEnsureTab,
    ) => string | Promise<string>;
  } | null,
  remoteSessions: new Set<object>(),
  visitedOriginNotes: [] as Array<{
    readonly guestSession: object;
    readonly url: string;
  }>,
  primaryObservedUrls: [] as string[],
  /** The guests the manager double answers as closed, per partition session. */
  guestsBySession: new Map<object, readonly BrowserViewNativeTabCapability[]>(),
  /** What the next `recreateNativeTabsOnCurrentPartition` answers. */
  recreated: [] as BrowserViewNativeTabCapability[],
  /** Holds the next `recreateNativeTabsOnCurrentPartition` until it settles. */
  recreateHold: null as Promise<void> | null,
  /**
   * Partitions whose removal closes guests, and whether their account is still
   * the signed-in one - what `RemoteNetworks.removePartition` hands
   * `closeGuests` (its own unit test pins how it decides).
   */
  guestPartitions: new Map<string, boolean>(),
  remoteDeps: null as {
    readonly closeGuests: (
      partitionSession: object,
      accountSignedIn: boolean,
    ) => Promise<void>;
  } | null,
  /** Each `reportGuestsClosed`, with every partition's wipe count as it ran. */
  reported: [] as Array<{
    readonly capabilities: readonly BrowserViewNativeTabCapability[];
    readonly reason: string;
    readonly wipes: ReadonlyMap<string, number>;
  }>,
}));

function getOrCreateSession(partition: string): FakeSession {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created: FakeSession = {
    partition,
    clearStorageDataCalls: 0,
    clearCacheCalls: 0,
    clearStorageData: async () => {
      created.clearStorageDataCalls += 1;
      if (state.failingClears.has(partition)) {
        throw new Error("clear failed");
      }
      if (state.deferClearPartition === partition) {
        await new Promise<void>((resolve) => {
          state.releaseClear = resolve;
        });
      }
    },
    clearCache: async () => {
      created.clearCacheCalls += 1;
    },
    cookies: {
      get: async () => [],
      on: () => undefined,
      off: () => undefined,
    },
  };
  state.sessions.set(partition, created);
  return created;
}

vi.mock("electron", () => {
  class BrowserWindow {
    constructor(_options: unknown) {}
  }
  return {
    app: {
      getPath: (): string => state.userDataDir,
      getVersion: (): string => "1.2.3",
      relaunch: (): void => undefined,
      exit: (): void => undefined,
    },
    BrowserWindow,
    dialog: {
      showMessageBox: vi.fn(
        async (options: {
          readonly title: string;
          readonly message: string;
          readonly detail: string;
        }) => {
          state.confirmationDetails.push({
            title: options.title,
            message: options.message,
            detail: options.detail,
          });
          return { response: 1 };
        },
      ),
      showMessageBoxSync: (): number => {
        throw new Error("sync dialog forbidden");
      },
    },
    session: {
      fromPartition: (partition: string) => getOrCreateSession(partition),
    },
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "unknown",
      encryptString: (text: string) => Buffer.from(text, "utf8"),
      decryptString: (buf: Buffer) => buf.toString("utf8"),
    },
  };
});

vi.mock("../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
  isDebugEnabled: () => false,
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../app/cert-trust", () => ({
  trustBrowserCertificate: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../browser-view/browser-view-manager", () => ({
  BrowserViewManager: class {
    constructor(options: NonNullable<typeof state.managerOptions>) {
      state.managerOptions = options;
    }

    readClearSiteTarget(): null {
      return null;
    }

    readRealTabClearSiteTarget(): {
      readonly domain: string;
      readonly guestSession: FakeSession;
    } | null {
      return state.realTabClearTarget;
    }

    async closeRealTabs(
      windowId: string,
      tabs: readonly BrowserViewNativeTabCapability[],
    ): Promise<readonly BrowserViewNativeTabCapability[]> {
      state.closeRealTabsCalls.push({ windowId, tabs });
      return tabs;
    }

    async closeGuestsInSession(
      partitionSession: object,
    ): Promise<readonly BrowserViewNativeTabCapability[]> {
      return state.guestsBySession.get(partitionSession) ?? [];
    }

    canTrustCertificateError(): boolean {
      return false;
    }

    clearCertificateError(): void {}

    async recreateNativeTabsOnCurrentPartition(): Promise<
      readonly BrowserViewNativeTabCapability[]
    > {
      const hold = state.recreateHold;
      state.recreateHold = null;
      if (hold !== null) await hold;
      return state.recreated.splice(0);
    }

    dispose(): void {}
  },
}));

vi.mock("../../browser-view/browser-session", () => ({
  BROWSER_VIEW_PARTITION: "persist:traycer-browser",
  BROWSER_VIEW_EPHEMERAL_PARTITION: "traycer-browser-ephemeral",
  createBrowserViewWebPreferences: vi.fn(() => ({})),
  cancelBrowserViewDownload: vi.fn(),
  setBrowserViewOnScreenProbe: vi.fn(),
  discardHeldBrowserViewDownloads: vi.fn(),
  clearBrowserViewPendingCertificateError: vi.fn(),
  ensureBrowserViewSession: vi.fn(() =>
    getOrCreateSession("persist:traycer-browser"),
  ),
  ensureBrowserViewSessionForPartition: vi.fn((partition: string) =>
    getOrCreateSession(partition),
  ),
  isBrowserPrimaryProfileClearInProgress: vi.fn(() => false),
  onBrowserPrimaryProfileDelta: vi.fn(() => () => undefined),
  onBrowserViewCertificateError: vi.fn(),
  onBrowserViewDownloadChange: vi.fn(),
  partitionForProfile: vi.fn(() => "persist:traycer-browser"),
  readBrowserViewPendingCertificateError: vi.fn(() => null),
  registerBrowserViewWebContents: vi.fn(),
  releaseBrowserViewSession: vi.fn(() => Promise.resolve()),
  suppressAllBrowserPrimaryProfileDeltas: vi.fn(
    (action: () => Promise<unknown>) => action(),
  ),
}));

vi.mock("../../browser-sessions/browser-sessions-owner", () => ({
  BrowserSessionsRegistry: class {
    liveTabsOfEpic(
      windowId: string,
      epicId: string,
    ): readonly BrowserViewNativeTabCapability[] {
      return state.liveTabsByWindowEpic.get(`${windowId}:${epicId}`) ?? [];
    }
    open(): void {}
    close(): void {}
    closeWindow(): void {}
    send(): void {}
    forgetLoginsOnEveryHost(): number {
      return 0;
    }
    sendRemotePartitionCookiesDelta(): boolean {
      return false;
    }
    sendForgetRemotePartitionCookies(): boolean {
      return false;
    }
    reportGuestsClosed(
      capabilities: readonly BrowserViewNativeTabCapability[],
      reason: string,
    ): void {
      state.reported.push({
        capabilities: [...capabilities],
        reason,
        wipes: new Map(
          [...state.sessions].map(([partition, fake]) => [
            partition,
            fake.clearStorageDataCalls,
          ]),
        ),
      });
    }
    dispose(): void {}
  },
}));

vi.mock("../../browser-sessions/browser-desktop-control", () => ({
  BrowserDesktopControl: class {
    dispose(): void {}
  },
}));

vi.mock("../../browser-sessions/browser-sessions-transport", () => ({
  createBrowserSessionsHostDirectory: () => ({
    subscribe: () => (): void => undefined,
    peek: () => null,
    resolve: async () => null,
    endpoint: () => null,
    confirmRows: async () => undefined,
  }),
  openBrowserSessionsTransport: vi.fn(() => null),
  openRemoteTunnelSession: vi.fn(() => null),
}));

vi.mock("../../browser-view/storage/browser-storage-state", () => ({
  BrowserPrimaryProfileSnapshotCoordinator: class {
    observe(url: string): void {
      state.primaryObservedUrls.push(url);
    }
    retainSeededOrigins(): void {}
    rememberedOrigins(): readonly { readonly origin: string }[] {
      return [];
    }
    forgetOriginsUnder(): void {}
    reset(): void {}
    capture() {
      return Promise.resolve({
        status: "captured",
        storageState: { cookies: [], origins: [] },
        reason: null,
      });
    }
  },
  captureBrowserOriginLocalStorage: vi.fn(() => Promise.resolve(null)),
  captureBrowserPrimaryProfile: vi.fn(() =>
    Promise.resolve({
      status: "captured",
      storageState: { cookies: [], origins: [] },
      reason: null,
    }),
  ),
  clearBrowserSite: vi.fn(
    async (domain: string, browserSession: FakeSession) => {
      state.siteClears.push({ domain, partition: browserSession.partition });
    },
  ),
  browserStorageCookies: vi.fn(() => []),
  cookieKeyId: (key: {
    readonly domain: string;
    readonly name: string;
    readonly path: string;
  }) => `${key.domain}\u0000${key.name}\u0000${key.path}`,
}));

vi.mock(
  "../../browser-view/remote-network/remote-networks",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/remote-network/remote-networks")
      >();
    class SpyRemoteNetworks extends actual.RemoteNetworks {
      constructor(
        deps: ConstructorParameters<typeof actual.RemoteNetworks>[0],
      ) {
        super(deps);
        state.remoteDeps = {
          // The fake partition sessions stand in for Electron's.
          closeGuests: (partitionSession, accountSignedIn) =>
            deps.closeGuests(partitionSession as never, accountSignedIn),
        };
      }

      override async removePartition(partition: string): Promise<void> {
        const accountSignedIn = state.guestPartitions.get(partition);
        if (accountSignedIn !== undefined && state.remoteDeps !== null) {
          await state.remoteDeps.closeGuests(
            getOrCreateSession(partition),
            accountSignedIn,
          );
        }
        await super.removePartition(partition);
      }

      override ensure(hostId: string): Promise<RemoteNetworkAnswer> {
        return state.ensureAnswer === null
          ? super.ensure(hostId)
          : Promise.resolve(state.ensureAnswer);
      }

      override endNetworksExcept(userId: string | null): void {
        state.endNetworksExceptCalls.push(userId);
        super.endNetworksExcept(userId);
      }

      override async endNetworksOffCurrentPartition(): Promise<void> {
        state.endedOffCurrentPartition.push(state.reported.length);
        if (state.endOffCurrentPartitionThrows) {
          state.endOffCurrentPartitionThrows = false;
          throw new Error("teardown failed");
        }
        await super.endNetworksOffCurrentPartition();
      }

      override async clearSiteInTab(
        domain: string,
        guestSession: object,
      ): Promise<void> {
        state.clearSiteInTabCalls.push({ domain, guestSession });
        await super.clearSiteInTab(domain, guestSession);
      }

      override isRemoteSession(candidate: object): boolean {
        return (
          state.remoteSessions.has(candidate) ||
          super.isRemoteSession(candidate)
        );
      }

      override noteVisitedOrigin(guestSession: object, url: string): void {
        state.visitedOriginNotes.push({ guestSession, url });
        super.noteVisitedOrigin(guestSession, url);
      }
    }
    return {
      ...actual,
      RemoteNetworks: SpyRemoteNetworks,
    };
  },
);

import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DesktopStateService } from "../../desktop-state/desktop-state-service";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { PerWindowState } from "../../windows/per-window-state";
import {
  initBrowserSavedLogins,
  isBrowserSavedLoginsEnabled,
} from "../../browser-view/storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  recordRemotePartition,
  remotePartitionFor,
  remotePartitionsOfUser,
  removeRemotePartitions,
} from "../../browser-view/remote-network/remote-partition-store";
import { partitionForProfile } from "../../browser-view/browser-session";
import { registerBrowserViewIpc } from "../browser-view-ipc";
import { registerDesktopStateIpc } from "../desktop-state-ipc";

type InvokeHandler = (event: unknown, payload: unknown) => Promise<unknown>;

function makeBridge(authSnapshot: {
  readonly userId: string | null;
  readonly token: string | null;
  readonly verified: boolean;
}) {
  const authEmitter = new EventEmitter();
  let currentSnapshot =
    authSnapshot.userId === null
      ? {
          status: "signed-out" as const,
          token: null,
          profile: null,
          verified: false,
        }
      : {
          status: "signed-in" as const,
          token: authSnapshot.token,
          profile: {
            userId: authSnapshot.userId,
            email: `${authSnapshot.userId}@example.com`,
            name: authSnapshot.userId,
            avatarUrl: null,
          },
          verified: authSnapshot.verified,
        };
  const handlers = new Map<string, InvokeHandler>();
  const disposeFns: Array<() => void> = [];
  return {
    handlers,
    disposeFns,
    setAuth: (next: typeof currentSnapshot) => {
      currentSnapshot = next;
      authEmitter.emit("change", next);
    },
    handleInvoke: (channel: string, handler: InvokeHandler) => {
      handlers.set(channel, handler);
    },
    handleSync: () => undefined,
    fanOut: () => undefined,
    safeSendToWindow: () => true,
    resolveSenderWindowId: () => "window-1",
    windowRegistry: {
      getRecordById: () => null,
      getRecordByWebContentsId: () => ({
        windowId: "window-1",
        webContentsId: 1,
        window: {
          isDestroyed: () => false,
          isFocused: () => false,
          isVisible: () => true,
          show: () => undefined,
          focus: () => undefined,
          webContents: { send: () => undefined },
        },
      }),
      getMruRecord: () => null,
      on: () => undefined,
      off: () => undefined,
    },
    ownership: {
      getOwnerForEpic: () => null,
    },
    zoomController: {
      getZoomPercent: () => 100,
      getZoomFactor: () => 1,
      onChange: () => () => undefined,
    },
    options: {
      authnBaseUrl: "https://authn.test",
      host: {
        getSnapshot: () => null,
        on: () => undefined,
        off: () => undefined,
      },
    },
    authSession: {
      get: () => currentSnapshot,
      getProjection: () => currentSnapshot,
      fenceRemovedToken: () => undefined,
      recordCredentialEnd: () => undefined,
      on: (event: string, listener: (...args: unknown[]) => void) => {
        authEmitter.on(event, listener);
      },
      off: (event: string, listener: (...args: unknown[]) => void) => {
        authEmitter.off(event, listener);
      },
    },
  };
}

describe("remote-network IPC wiring", () => {
  const disposers: Array<() => void> = [];

  beforeEach(async () => {
    state.userDataDir = await mkdtemp(join(tmpdir(), "remote-net-ipc-"));
    state.sessions.clear();
    state.deferClearPartition = null;
    state.releaseClear = null;
    state.failingClears.clear();
    state.ensureAnswer = null;
    state.siteClears.length = 0;
    state.realTabClearTarget = null;
    state.closeRealTabsCalls.length = 0;
    state.liveTabsByWindowEpic.clear();
    state.endNetworksExceptCalls.length = 0;
    state.endedOffCurrentPartition.length = 0;
    state.endOffCurrentPartitionThrows = false;
    state.clearSiteInTabCalls.length = 0;
    state.confirmationDetails.length = 0;
    state.managerOptions = null;
    state.remoteSessions.clear();
    state.visitedOriginNotes.length = 0;
    state.primaryObservedUrls.length = 0;
    state.guestsBySession.clear();
    state.recreated.length = 0;
    state.recreateHold = null;
    state.guestPartitions.clear();
    state.remoteDeps = null;
    state.reported.length = 0;
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) dispose();
    await removeRemotePartitions(() => true);
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  it("closes only task A's real tabs in the caller window via browserViewCloseRealTabsOfTask without touching sockets", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);

    const taskATabInWindow1: BrowserViewNativeTabCapability = {
      hostId: "host-a",
      sessionId: "sess-a",
      tabId: "tab-a1",
      registrationId: "reg-a1",
    };
    const taskBTabInWindow1: BrowserViewNativeTabCapability = {
      hostId: "host-a",
      sessionId: "sess-b",
      tabId: "tab-b1",
      registrationId: "reg-b1",
    };
    state.liveTabsByWindowEpic.set("window-1:epic-a", [taskATabInWindow1]);
    state.liveTabsByWindowEpic.set("window-1:epic-b", [taskBTabInWindow1]);

    const handler = bridge.handlers.get(
      RunnerHostInvoke.browserViewCloseRealTabsOfTask,
    );
    if (handler === undefined) throw new Error("missing handler");

    await handler({}, { epicId: "epic-a" });

    expect(state.closeRealTabsCalls).toEqual([
      { windowId: "window-1", tabs: [taskATabInWindow1] },
    ]);
    // Closed for good in this window: its home must not place it here again.
    expect(
      state.reported.map(({ capabilities, reason }) => ({
        capabilities,
        reason,
      })),
    ).toEqual([{ capabilities: [taskATabInWindow1], reason: "closedHere" }]);
    expect(state.endNetworksExceptCalls).toHaveLength(0);
  });

  it("names a real tab's committed origins to its remote partition, and keeps them out of the shared jar's capture", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const observe = state.managerOptions?.observePrimaryProfileOrigin;
    if (observe === undefined) {
      throw new Error("missing observePrimaryProfileOrigin");
    }
    const realTab = getOrCreateSession(remotePartitionFor("user-a", "host-1"));
    state.remoteSessions.add(realTab);

    observe("https://app.realtab.test/login", { session: realTab }, "primary");
    observe("https://iso.realtab.test/", { session: realTab }, "isolated");
    observe(
      "https://shared.test/",
      { session: getOrCreateSession("persist:traycer-browser") },
      "primary",
    );

    expect(state.visitedOriginNotes).toEqual([
      { guestSession: realTab, url: "https://app.realtab.test/login" },
    ]);
    expect(state.primaryObservedUrls).toEqual(["https://shared.test/"]);
  });

  it("handles forget-all, clear-one-saved-site, real-tab clear-site, saved-logins off, and account sign-out/switch", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);

    const pA = remotePartitionFor("user-a", "host-1");
    const pB = remotePartitionFor("user-b", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pA,
    });
    await recordRemotePartition({
      userId: "user-b",
      hostId: "host-1",
      partition: pB,
    });

    const forgetHandler = bridge.handlers.get(
      RunnerHostInvoke.browserViewForgetLogins,
    );
    const clearSavedSiteHandler = bridge.handlers.get(
      RunnerHostInvoke.browserViewClearSavedLoginSite,
    );
    const clearSiteHandler = bridge.handlers.get(
      RunnerHostInvoke.browserViewClearSite,
    );
    const setSavedLoginsHandler = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (
      forgetHandler === undefined ||
      clearSavedSiteHandler === undefined ||
      clearSiteHandler === undefined ||
      setSavedLoginsHandler === undefined
    ) {
      throw new Error("missing browser-view handlers");
    }

    await forgetHandler({}, {});
    expect(getOrCreateSession(pA).clearStorageDataCalls).toBe(1);
    expect(getOrCreateSession(pB).clearStorageDataCalls).toBe(0);

    await clearSavedSiteHandler({}, { domain: "example.com" });
    expect(state.siteClears).toContainEqual({
      domain: "example.com",
      partition: pA,
    });
    expect(state.siteClears).not.toContainEqual({
      domain: "example.com",
      partition: pB,
    });

    const sessA = getOrCreateSession(pA);
    state.realTabClearTarget = {
      domain: "realtab.test",
      guestSession: sessA,
    };
    await clearSiteHandler(
      {},
      {
        viewTabId: "vt-1",
        paneId: "p-1",
        tileInstanceId: "t-1",
        pageSessionId: "ps-1",
      },
    );
    expect(state.clearSiteInTabCalls).toEqual([
      { domain: "realtab.test", guestSession: sessA },
    ]);
    expect(state.confirmationDetails.at(-1)?.detail).toContain(
      "Traycer removes its session data on this device.",
    );
    expect(state.confirmationDetails.at(-1)?.detail).not.toContain(
      "shared collection",
    );
    expect(state.confirmationDetails.at(-1)?.detail).not.toContain(
      "connected Traycer hosts",
    );

    // Off leaves every persisted remote partition on disk, unused, for
    // turning saving on again to bring back.
    await setSavedLoginsHandler({}, false);
    expect(isBrowserSavedLoginsEnabled()).toBe(false);
    expect(remotePartitionsOfUser("user-b")).toEqual([pB]);
    expect(getOrCreateSession(pB).clearStorageDataCalls).toBe(0);

    await initBrowserSavedLogins(join(state.userDataDir, "logins-on.json"));
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: pA,
    });
    await recordRemotePartition({
      userId: "user-b",
      hostId: "host-1",
      partition: pB,
    });

    bridge.setAuth({
      status: "signed-in",
      token: "tok-b",
      profile: {
        userId: "user-b",
        email: "b@example.com",
        name: "B",
        avatarUrl: null,
      },
      verified: true,
    });
    await vi.waitFor(() => {
      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    });
    expect(state.endNetworksExceptCalls).toEqual(["user-b"]);
    expect(remotePartitionsOfUser("user-b")).toEqual([pB]);
    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly userId: string }> };
    expect(onDisk.entries.map((e) => e.userId)).toEqual(["user-b"]);
  });

  function guest(
    hostId: string,
    tabId: string,
  ): BrowserViewNativeTabCapability {
    return {
      hostId,
      sessionId: `session-${tabId}`,
      tabId,
      registrationId: `registration-${tabId}`,
    };
  }

  /**
   * Every guest reported closed, in report order: each must appear once, and
   * every one of them replaced - its home places it again.
   */
  function reportedGuests(): readonly BrowserViewNativeTabCapability[] {
    expect(
      state.reported.filter((report) => report.reason !== "replaced"),
    ).toEqual([]);
    return state.reported.flatMap((report) => report.capabilities);
  }

  it("tells the homes of every guest the saved-logins toggle closed, once the jar each is placed on next is in place", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (setSavedLogins === undefined) throw new Error("missing toggle");
    const persisted = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: persisted,
    });

    // A tab of this computer's own host and an accepted real tab are
    // recreated. A real tab its home had not accepted yet is left on the
    // persisted partition, as an unaccepted tab of this computer's own host
    // is left on its jar: nothing closes it.
    const local = guest("local-host", "local-tab");
    const real = guest("host-1", "real-tab");
    const unaccepted = guest("host-1", "unaccepted-tab");
    state.recreated.push(local, real);
    state.guestPartitions.set(persisted, true);
    state.guestsBySession.set(getOrCreateSession(persisted), [unaccepted]);

    await setSavedLogins({}, false);

    expect(reportedGuests()).toEqual([local, real]);
    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(0);
    // The home networks the tabs left end once their homes are told.
    expect(state.endedOffCurrentPartition).toEqual([1]);

    state.reported.length = 0;
    state.recreated.push(local, real);
    await setSavedLogins({}, true);
    expect(reportedGuests()).toEqual([local, real]);
  });

  it("brings a real tab back on its persisted partition, signed in as before, when saving is turned off and on again", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (setSavedLogins === undefined) throw new Error("missing toggle");
    const persisted = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: persisted,
    });
    const real = guest("host-1", "real-tab");

    // Off: the tab's home places it again in memory, signed out, and its
    // persisted partition stays on disk with what it holds, unused.
    state.recreated.push(real);
    await setSavedLogins({}, false);
    expect(reportedGuests()).toEqual([real]);
    expect(remotePartitionFor("user-a", "host-1")).not.toBe(persisted);
    expect(remotePartitionsOfUser("user-a")).toEqual([persisted]);
    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(onDisk.entries.map((entry) => entry.partition)).toEqual([persisted]);

    // On: its home places it again on that same partition, which nothing has
    // cleared, so the sign-in saved there is back.
    state.reported.length = 0;
    state.recreated.push(real);
    await setSavedLogins({}, true);
    expect(reportedGuests()).toEqual([real]);
    expect(remotePartitionFor("user-a", "host-1")).toBe(persisted);
    expect(remotePartitionsOfUser("user-a")).toEqual([persisted]);
    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(0);
    expect(getOrCreateSession(persisted).clearCacheCalls).toBe(0);
  });

  it("clears with Forget saved logins the persisted remote partitions turning saving off kept", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    const forget = bridge.handlers.get(
      RunnerHostInvoke.browserViewForgetLogins,
    );
    if (setSavedLogins === undefined || forget === undefined) {
      throw new Error("missing browser-view handlers");
    }
    const persisted = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: persisted,
    });

    await setSavedLogins({}, false);
    expect(remotePartitionsOfUser("user-a")).toEqual([persisted]);
    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(0);

    await forget({}, {});
    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(1);
  });

  it("names a primary jar current exactly when it keeps sign-ins as saving says, for this computer's own host and a home's", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const isCurrent = state.managerOptions?.isCurrentPrimaryPartition;
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (isCurrent === undefined || setSavedLogins === undefined) {
      throw new Error("missing browser-view wiring");
    }
    const persistedRemote = remotePartitionFor("user-a", "host-1");
    await setSavedLogins({}, false);
    const inMemoryRemote = remotePartitionFor("user-a", "host-1");
    const jars = [
      "persist:traycer-browser",
      "traycer-browser-ephemeral",
      persistedRemote,
      inMemoryRemote,
    ];

    expect(jars.map((jar) => isCurrent(jar))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    await setSavedLogins({}, true);
    expect(jars.map((jar) => isCurrent(jar))).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("answers the saved-logins toggle by the pref alone when ending the home networks it left throws", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (setSavedLogins === undefined) throw new Error("missing toggle");
    const real = guest("host-1", "real-tab");
    state.recreated.push(real);
    state.endOffCurrentPartitionThrows = true;

    await expect(setSavedLogins({}, false)).resolves.toBe(false);
    expect(isBrowserSavedLoginsEnabled()).toBe(false);
    expect(reportedGuests()).toEqual([real]);
    expect(state.endedOffCurrentPartition).toEqual([1]);
  });

  it("starts every saving-off period signed out: its throwaway jars are emptied before any of its tabs is placed", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (setSavedLogins === undefined) throw new Error("missing toggle");
    const throwaway = getOrCreateSession("traycer-browser-ephemeral");

    // Off: a real tab on its home's in-memory partition, and a tab of this
    // computer's own host on the throwaway jar. The person signs in on both.
    await setSavedLogins({}, false);
    const inMemory = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: inMemory,
    });
    const clearedBefore = throwaway.clearStorageDataCalls;

    // On: the tabs move to the saved jars. Nothing is cleared yet.
    const local = guest("local-host", "local-tab");
    const real = guest("host-1", "real-tab");
    state.recreated.push(local, real);
    await setSavedLogins({}, true);
    expect(getOrCreateSession(inMemory).clearStorageDataCalls).toBe(0);
    expect(throwaway.clearStorageDataCalls).toBe(clearedBefore);

    // Off again: the same names, emptied before the tabs are placed on them.
    state.reported.length = 0;
    state.recreated.push(local, real);
    await setSavedLogins({}, false);
    expect(reportedGuests()).toEqual([local, real]);
    expect(remotePartitionFor("user-a", "host-1")).toBe(inMemory);
    expect(state.reported[0]?.wipes.get(inMemory)).toBe(1);
    expect(state.reported[0]?.wipes.get("traycer-browser-ephemeral")).toBe(
      clearedBefore + 1,
    );
    expect(remotePartitionsOfUser("user-a")).toEqual([]);

    // Off once more while already off: the period goes on, nothing cleared.
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: inMemory,
    });
    await setSavedLogins({}, false);
    expect(getOrCreateSession(inMemory).clearStorageDataCalls).toBe(1);
    expect(throwaway.clearStorageDataCalls).toBe(clearedBefore + 1);
    expect(remotePartitionsOfUser("user-a")).toEqual([inMemory]);
  });

  it("starts a saving-off period signed out even when it is turned off while turning saving on is still under way", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    if (setSavedLogins === undefined) throw new Error("missing toggle");
    const throwaway = getOrCreateSession("traycer-browser-ephemeral");
    await setSavedLogins({}, false);
    const inMemory = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: inMemory,
    });
    const clearedBefore = throwaway.clearStorageDataCalls;

    // On, held while it moves the tabs; off arrives meanwhile.
    const real = guest("host-1", "real-tab");
    state.recreated.push(real);
    state.reported.length = 0;
    const held = Promise.withResolvers<void>();
    state.recreateHold = held.promise;
    const turningOn = setSavedLogins({}, true);
    await vi.waitFor(() => expect(isBrowserSavedLoginsEnabled()).toBe(true));
    const turningOff = setSavedLogins({}, false);
    // Off gets every chance to run ahead before on is let go.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    held.resolve();
    await expect(turningOn).resolves.toBe(true);
    await expect(turningOff).resolves.toBe(false);

    // On ran to its end - its tabs reported before off cleared anything -
    // and the off period's tabs were placed only once both jars were empty.
    expect(state.reported.map((report) => report.capabilities)).toEqual([
      [real],
      [],
    ]);
    expect(state.reported[0]?.wipes.get(inMemory) ?? 0).toBe(0);
    expect(state.reported[1]?.wipes.get(inMemory)).toBe(1);
    expect(state.reported[1]?.wipes.get("traycer-browser-ephemeral")).toBe(
      clearedBefore + 1,
    );
    expect(isBrowserSavedLoginsEnabled()).toBe(false);
  });

  function tabInput(remoteRoute: boolean): BrowserViewEnsureTab {
    return {
      hostId: remoteRoute ? "host-1" : "local-host",
      sessionId: "session-tab",
      tabId: "tab",
      requestedUrl: "https://site.test/",
      profile: "primary",
      remoteRoute,
      seedStorageState: null,
      connectionId: null,
    };
  }

  it("places no tab on this computer's throwaway jar until a clear of it succeeds, when the one a saving-off period started with failed", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    const resolvePartition = state.managerOptions?.resolvePartition;
    if (setSavedLogins === undefined || resolvePartition === undefined) {
      throw new Error("missing toggle or partition resolver");
    }
    const throwaway = getOrCreateSession("traycer-browser-ephemeral");
    const placeOnThrowaway = (): Promise<string> => {
      vi.mocked(partitionForProfile).mockReturnValueOnce(
        "traycer-browser-ephemeral",
      );
      return Promise.resolve(resolvePartition(tabInput(false)));
    };

    state.failingClears.add("traycer-browser-ephemeral");
    await setSavedLogins({}, false);
    expect(isBrowserSavedLoginsEnabled()).toBe(false);
    expect(throwaway.clearStorageDataCalls).toBe(1);

    // The tab's placement tries the clear again, and is refused when that
    // fails too.
    await expect(placeOnThrowaway()).rejects.toThrow(
      "Earlier sign-ins could not be cleared",
    );
    expect(throwaway.clearStorageDataCalls).toBe(2);

    state.failingClears.clear();
    await expect(placeOnThrowaway()).resolves.toBe("traycer-browser-ephemeral");
    expect(throwaway.clearStorageDataCalls).toBe(3);

    // Emptied once: the next tab joins the jar without signing the first out.
    await expect(placeOnThrowaway()).resolves.toBe("traycer-browser-ephemeral");
    expect(throwaway.clearStorageDataCalls).toBe(3);
  });

  it("places no tab on a home's in-memory jar until a clear of it succeeds, when the one a saving-off period started with failed", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const setSavedLogins = bridge.handlers.get(
      RunnerHostInvoke.browserViewSaveLoginsSet,
    );
    const resolvePartition = state.managerOptions?.resolvePartition;
    if (setSavedLogins === undefined || resolvePartition === undefined) {
      throw new Error("missing toggle or partition resolver");
    }
    // An earlier saving-off period signed in on the home's in-memory jar.
    await setSavedLogins({}, false);
    const inMemory = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: inMemory,
    });
    await setSavedLogins({}, true);
    const jar = getOrCreateSession(inMemory);
    state.failingClears.add(inMemory);
    await setSavedLogins({}, false);
    expect(jar.clearStorageDataCalls).toBe(1);
    state.ensureAnswer = { kind: "ready", partition: inMemory, mode: "direct" };
    const placeOnHome = (): Promise<string> =>
      Promise.resolve(resolvePartition(tabInput(true)));

    await expect(placeOnHome()).rejects.toThrow(
      "Earlier sign-ins could not be cleared",
    );
    expect(jar.clearStorageDataCalls).toBe(2);

    state.failingClears.clear();
    await expect(placeOnHome()).resolves.toBe(inMemory);
    expect(jar.clearStorageDataCalls).toBe(3);

    await expect(placeOnHome()).resolves.toBe(inMemory);
    expect(jar.clearStorageDataCalls).toBe(3);
  });

  it("empties the throwaway jar when another account is signed in or none is, but not on the same account's refresh", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const throwaway = getOrCreateSession("traycer-browser-ephemeral");
    const signedIn = (userId: string, token: string) => ({
      status: "signed-in" as const,
      token,
      profile: {
        userId,
        email: `${userId}@example.com`,
        name: userId,
        avatarUrl: null,
      },
      verified: true,
    });

    // The same account's refresh queues nothing, even through a moment that
    // names no account yet: a clear would have run on the next turns of the
    // event loop.
    bridge.setAuth({
      status: "signing-in",
      token: null,
      profile: null,
      verified: false,
    } as never);
    bridge.setAuth(signedIn("user-a", "tok-a2"));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(throwaway.clearStorageDataCalls).toBe(0);
    bridge.setAuth(signedIn("user-b", "tok-b"));
    await vi.waitFor(() => expect(throwaway.clearStorageDataCalls).toBe(1));
    bridge.setAuth({
      status: "signed-out",
      token: null,
      profile: null,
      verified: false,
    });
    await vi.waitFor(() => expect(throwaway.clearStorageDataCalls).toBe(2));
    expect(throwaway.clearCacheCalls).toBe(2);
  });

  it("tells the homes of every guest Forget saved logins recreated", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const forget = bridge.handlers.get(
      RunnerHostInvoke.browserViewForgetLogins,
    );
    if (forget === undefined) throw new Error("missing forget");
    const local = guest("local-host", "local-tab");
    const real = guest("host-1", "real-tab");
    state.recreated.push(local, real);

    await forget({}, {});

    expect(reportedGuests()).toEqual([local, real]);
  });

  it("tells no home about a real tab closed because its account is no longer signed in", async () => {
    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const persisted = remotePartitionFor("user-a", "host-1");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "host-1",
      partition: persisted,
    });
    state.guestPartitions.set(persisted, false);
    state.guestsBySession.set(getOrCreateSession(persisted), [
      guest("host-1", "real-tab"),
    ]);

    bridge.setAuth({
      status: "signed-in",
      token: "tok-b",
      profile: {
        userId: "user-b",
        email: "b@example.com",
        name: "B",
        avatarUrl: null,
      },
      verified: true,
    });
    await vi.waitFor(() => {
      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    });

    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(1);
    expect(reportedGuests()).toEqual([]);
  });

  it("removes all remote partitions and disk index entries after the accepted clear and before desktopStateClear resolves, without touching primary jar", async () => {
    const pA = remotePartitionFor("user-a", "host-1");
    await writeFile(
      browserRemotePartitionsFilePath(),
      JSON.stringify({
        entries: [{ userId: "user-a", hostId: "host-1", partition: pA }],
      }),
      "utf8",
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());

    const bridge = makeBridge({
      userId: "user-a",
      token: "tok-a",
      verified: true,
    });
    // Main's real-tab wiring, so the removal closes the real tab drawn in the
    // partition and its home is told once the partition is wiped.
    registerBrowserViewIpc(bridge as never);
    disposers.push(...bridge.disposeFns);
    const real = guest("host-1", "real-tab");
    state.guestPartitions.set(pA, true);
    state.guestsBySession.set(getOrCreateSession(pA), [real]);
    const authSession = new DesktopAuthSession();
    const accounts = new DesktopStateAdmissions(authSession);
    const serviceDir = join(state.userDataDir, "desktop-state");
    const service = new DesktopStateService({
      directory: serviceDir,
      routes: [],
      fs: createTrackedFs(new FsControl()),
      clock: new FakeClock(1_735_689_600_000),
      logger: new RecordingLogger(),
    });
    await service.load();
    const serviceClear = vi.spyOn(service, "clear");
    const store = new DesktopStateStore({
      filePath: join(state.userDataDir, "desktop-windows.json"),
      logger: new RecordingLogger(),
    });
    await store.load();
    const perWindowState = new PerWindowState(store);

    registerDesktopStateIpc(
      {
        ...bridge,
        perWindowState,
        authSession,
      } as never,
      service,
      accounts,
      null,
    );
    disposers.push(() => accounts.dispose());

    const clearHandler = bridge.handlers.get(
      RunnerHostInvoke.desktopStateClear,
    );
    if (clearHandler === undefined)
      throw new Error("missing desktopStateClear");

    state.deferClearPartition = pA;
    let resolved = false;
    const pending = clearHandler({}, { requestId: "req-1" }).then(() => {
      resolved = true;
    });
    // The clear is accepted first, so a refused one deletes nothing. The
    // partitions' removal then holds the reply.
    await vi.waitFor(() => expect(state.releaseClear).not.toBeNull());

    expect(serviceClear).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(false);
    // Closed, but its home is not told while the partition is still wiping.
    expect(reportedGuests()).toEqual([]);

    const release = state.releaseClear;
    if (release === null) throw new Error("expected deferred clear");
    release();
    await pending;

    expect(resolved).toBe(true);
    expect(serviceClear).toHaveBeenCalledTimes(1);
    expect(getOrCreateSession(pA).clearStorageDataCalls).toBe(1);
    expect(reportedGuests()).toEqual([real]);
    expect(state.reported[0]?.wipes.get(pA)).toBe(1);
    expect(
      getOrCreateSession("persist:traycer-browser").clearStorageDataCalls,
    ).toBe(0);
    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: readonly unknown[] };
    expect(onDisk.entries).toEqual([]);
  });
});
