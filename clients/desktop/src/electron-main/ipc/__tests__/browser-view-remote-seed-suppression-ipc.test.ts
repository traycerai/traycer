// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrowserPrimaryProfileDelta,
  BrowserStorageState,
} from "@traycer/protocol/host/browser/contracts";
import type { Cookie, CookiesGetFilter, CookiesSetDetails } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewEnsureTab } from "../../browser-view/browser-view-port";
import {
  BROWSER_COOKIE_DELTA_WINDOW_MS,
  BrowserCookieChangeObserver,
} from "../../browser-view/storage/browser-cookie-change-observer";
import {
  matchesDomainFilter,
  type CookieChangeListener,
} from "../../browser-view/storage/__tests__/cookie-jar-fixture";
import { FakeHostController } from "./fake-host-controller";
import type { IpcHostLifecycle, IpcManagedWindow } from "../runner-ipc-bridge";

class SeedableRemoteJar {
  private readonly jar: Cookie[] = [];
  private listener: CookieChangeListener | null = null;
  refuseNextSetForName: string | null = null;

  seed(cookie: Cookie): void {
    this.upsert(cookie);
  }

  on(_event: "changed", listener: CookieChangeListener): void {
    this.listener = listener;
  }

  off(_event: "changed", listener: CookieChangeListener): void {
    if (this.listener === listener) this.listener = null;
  }

  readonly cookies = {
    get: async (filter: CookiesGetFilter): Promise<Cookie[]> => {
      if (filter.domain === undefined) return [...this.jar];
      const domain = filter.domain;
      return this.jar.filter((cookie) =>
        matchesDomainFilter(cookie.domain ?? "", domain),
      );
    },
    set: async (details: CookiesSetDetails): Promise<void> => {
      const name = details.name ?? "";
      if (this.refuseNextSetForName === name) {
        this.refuseNextSetForName = null;
        throw new Error(`refused ${name}`);
      }
      const url = new URL(details.url);
      const domain = details.domain ?? url.hostname;
      const path = details.path ?? url.pathname;
      const cookie: Cookie = {
        name,
        value: details.value ?? "",
        domain,
        hostOnly: !domain.startsWith("."),
        path,
        secure: details.secure === true,
        httpOnly: details.httpOnly === true,
        session: details.expirationDate === undefined,
        sameSite: "lax",
        ...(details.expirationDate !== undefined
          ? { expirationDate: details.expirationDate }
          : {}),
      };
      const existing = this.indexOf(cookie);
      if (existing !== -1) {
        this.emit(this.jar[existing] ?? cookie, "overwrite", true);
      }
      this.upsert(cookie);
      this.emit(cookie, "explicit", false);
    },
    flushStore: async (): Promise<void> => {},
    on: (event: "changed", listener: CookieChangeListener): void => {
      this.on(event, listener);
    },
    off: (event: "changed", listener: CookieChangeListener): void => {
      this.off(event, listener);
    },
  };

  setLocal(cookie: Cookie): void {
    this.upsert(cookie);
    this.emit(cookie, "explicit", false);
  }

  private upsert(cookie: Cookie): void {
    const index = this.indexOf(cookie);
    if (index === -1) this.jar.push(cookie);
    else this.jar[index] = cookie;
  }

  private indexOf(cookie: Cookie): number {
    return this.jar.findIndex(
      (existing) =>
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.path === cookie.path,
    );
  }

  private emit(cookie: Cookie, cause: string, removed: boolean): void {
    this.listener?.({}, cookie, cause, removed);
  }
}

const fixture = vi.hoisted(() => ({
  userDataDir: "",
  observedObserver: null as BrowserCookieChangeObserver | null,
  observedSession: null as object | null,
  seedStorageState: null as
    | ((
        input: BrowserViewEnsureTab,
        webContents: { readonly session: object },
        isWanted: () => boolean,
      ) => Promise<BrowserStorageState | null>)
    | null,
}));

vi.mock("electron", () => {
  class BrowserWindow {
    constructor(_options: unknown) {}
  }
  return {
    app: {
      getPath: (): string => fixture.userDataDir,
      getVersion: (): string => "1.0.0",
      relaunch: (): void => undefined,
      exit: (): void => undefined,
    },
    BrowserWindow,
    dialog: {
      showMessageBox: vi.fn(async () => ({ response: 1 })),
    },
    ipcMain: {
      handle: vi.fn(),
      on: vi.fn(),
      removeHandler: vi.fn(),
      removeListener: vi.fn(),
    },
    session: { fromPartition: () => ({}) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "unknown",
    },
  };
});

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

vi.mock("../../app/logger", () => ({
  isDebugEnabled: () => false,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  describeLogError: (error: unknown) => String(error),
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../app/cert-trust", () => ({
  trustBrowserCertificate: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../browser-view/browser-view-manager", () => ({
  BrowserViewManager: class {
    constructor(options: {
      readonly seedStorageState: NonNullable<typeof fixture.seedStorageState>;
    }) {
      fixture.seedStorageState = options.seedStorageState;
    }

    dispose(): void {}
  },
}));

vi.mock("../../browser-view/browser-session", () => {
  const durableSession = { partition: "persist:traycer-browser" };
  return {
    browserPrimaryRemovalGeneration: () => 0,
    browserPrimaryUnsentRemovalSites: () => [],
    browserPrimarySiteRemovedSince: () => false,
    durablePrimaryPartition: () => "persist:traycer-browser",
    setBrowserPrimaryAccount: vi.fn(() => true),
    createBrowserViewWebPreferences: vi.fn(() => ({})),
    cancelBrowserViewDownload: vi.fn(),
    setBrowserViewOnScreenProbe: vi.fn(),
    discardHeldBrowserViewDownloads: vi.fn(),
    clearBrowserViewPendingCertificateError: vi.fn(),
    ensureBrowserViewSession: vi.fn(() => durableSession),
    ensureBrowserViewSessionForPartition: vi.fn(() => durableSession),
    forgetBrowserPrimaryProfileAppliedKeys: vi.fn(),
    noteBrowserPrimaryProfileAppliedKeys: vi.fn(),
    onBrowserPrimaryProfileDelta: vi.fn(() => () => undefined),
    onBrowserViewCertificateError: vi.fn(),
    onBrowserViewPasskeyRequest: vi.fn(),
    onBrowserViewDownloadChange: vi.fn(),
    partitionForProfile: vi.fn(() => "persist:traycer-browser"),
    readBrowserViewPendingCertificateError: vi.fn(() => null),
    registerBrowserViewWebContents: vi.fn(),
    releaseBrowserViewSession: vi.fn(() => Promise.resolve()),
    suppressAllBrowserPrimaryProfileDeltas: vi.fn(
      (action: () => Promise<unknown>) => action(),
    ),
  };
});

vi.mock("../../browser-view/storage/browser-saved-logins", () => ({
  isBrowserSavedLoginsEnabled: vi.fn(() => true),
  setBrowserSavedLoginsEnabled: vi.fn(() => Promise.resolve(true)),
  wrapStoreKey: vi.fn(() => "wrapped"),
  unwrapStoreKey: vi.fn(() => "unwrapped"),
}));

vi.mock("../../browser-view/remote-network/remote-networks", () => ({
  RemoteNetworks: class {
    async ensure() {
      return {
        kind: "ready" as const,
        partition: "persist:traycer-remote-home",
        mode: "direct" as const,
      };
    }
    async ensureIsolated() {
      return {
        kind: "ready" as const,
        partition: "traycer-remote-mem-isolated-abc",
        mode: "direct" as const,
      };
    }
    isRemoteSession(session: object): boolean {
      return session === fixture.observedSession;
    }
    isObservedSession(session: object): boolean {
      return session === fixture.observedSession;
    }
    noteAppliedKeysForSession(
      session: object,
      keys: readonly {
        readonly domain: string;
        readonly name: string;
        readonly path: string;
      }[],
    ): void {
      if (session === fixture.observedSession) {
        fixture.observedObserver?.noteAppliedKeys(keys);
      }
    }
    forgetAppliedKeysForSession(
      session: object,
      keys: readonly {
        readonly domain: string;
        readonly name: string;
        readonly path: string;
      }[],
    ): void {
      if (session === fixture.observedSession) {
        fixture.observedObserver?.forgetAppliedKeys(keys);
      }
    }
    forgetEpoch(): number {
      return 0;
    }
    async flushPartition(): Promise<void> {}
    async flushPartitionByHost(): Promise<void> {}
    async flushAllPartitions(): Promise<void> {}
    async capturePersistedPartitionCookies(): Promise<null> {
      return null;
    }
    async releaseIsolatedPartition(): Promise<void> {}
    endNetworksExcept(): void {}
    followDirectory(): void {}
    dispose(): void {}
  },
  clearRemoteSiteForUser: vi.fn(async () => undefined),
  forgetRemoteLoginsForUser: vi.fn(async () => undefined),
}));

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

const managedWindow: IpcManagedWindow = {
  isDestroyed: () => false,
  isFocused: () => true,
  isVisible: () => true,
  show: () => undefined,
  focus: () => undefined,
  webContents: { send: () => undefined },
};

// Loading these takes seconds, so it happens here and not on a hook's clock.
const { registerBrowserViewIpc } = await import("../browser-view-ipc");
const { RunnerIpcBridge } = await import("../runner-ipc-bridge");

describe("browser-view-ipc wrapObservedRemoteSeedSession self-seed suppression (RT-5B)", () => {
  const disposers: Array<() => void> = [];

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    fixture.userDataDir = await mkdtemp(join(tmpdir(), "bv-seed-suppress-"));
    fixture.observedObserver = null;
    fixture.observedSession = null;
    fixture.seedStorageState = null;

    const bridge = new RunnerIpcBridge({
      host: new IdleHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.test",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: managedWindow,
    });
    registerBrowserViewIpc(bridge);
    disposers.push(...bridge.disposeFns);
  });

  afterEach(async () => {
    vi.useRealTimers();
    fixture.observedObserver?.dispose();
    for (const dispose of disposers.splice(0)) dispose();
    await rm(fixture.userDataDir, { recursive: true, force: true });
  });

  it("suppresses write-back echo when seeding a remote partition, and forgets mark if set fails", async () => {
    const seedStorageState = fixture.seedStorageState;
    if (seedStorageState === null) {
      throw new Error("expected seedStorageState to be captured");
    }

    const jar = new SeedableRemoteJar();

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = new BrowserCookieChangeObserver({
      isJustUsed: () => false,
      cookies: jar.cookies,
      emit: (delta) => deltas.push(delta),
      now: () => Date.now(),
      removalGraceClock: null,
      coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
      singleHome: true,
      onSiteRemoval: () => undefined,
      onLocalCookieWrite: () => undefined,
    });
    observer.attach();
    fixture.observedObserver = observer;
    const remoteSession = { cookies: jar.cookies };
    fixture.observedSession = remoteSession;

    // Seed both a new host-only cookie and an overwrite of the existing domain cookie.
    const seeded = await seedStorageState(
      {
        hostId: "remote-host-1",
        sessionId: "sess-1",
        tabId: "tab-1",
        requestedUrl: "https://app.example.test/home",
        profile: "primary",
        remoteRoute: true,
        connectionId: "conn-1",
        seedStorageState: {
          cookies: [
            {
              name: "fresh_sid",
              value: "fresh-val",
              domain: "app.example.test",
              path: "/",
              expires: -1,
              httpOnly: true,
              secure: true,
              sameSite: "Lax",
              partitionKey: null,
            },
            {
              name: "existing_sid",
              value: "new-val",
              domain: ".example.test",
              path: "/",
              expires: 4_102_444_800,
              httpOnly: true,
              secure: true,
              sameSite: "Lax",
              partitionKey: null,
            },
          ],
          origins: [],
          forgetLedgerAcked: 0,
          primaryJar: {
            userId: null,
            unansweredRemovalSites: null,
            unsentRemovalSites: [],
            removalGeneration: 0,
          },
          homePartition: null,
        },
      },
      { session: remoteSession },
      () => true,
    );

    expect(seeded).not.toBeNull();
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(deltas).toEqual([]);

    // Now simulate a seed cookie set failure: wrapObservedRemoteSeedSession must call forgetAppliedKeys,
    // so a subsequent real user write of that same key IS observed and emitted.
    jar.refuseNextSetForName = "retry_sid";
    await seedStorageState(
      {
        hostId: "remote-host-1",
        sessionId: "sess-1",
        tabId: "tab-2",
        requestedUrl: "https://retry.other.test/login",
        profile: "primary",
        remoteRoute: true,
        connectionId: "conn-1",
        seedStorageState: {
          cookies: [
            {
              name: "retry_sid",
              value: "seed-val",
              domain: "retry.other.test",
              path: "/",
              expires: -1,
              httpOnly: true,
              secure: true,
              sameSite: "Lax",
              partitionKey: null,
            },
          ],
          origins: [],
          forgetLedgerAcked: 0,
          primaryJar: {
            userId: null,
            unansweredRemovalSites: null,
            unsentRemovalSites: [],
            removalGeneration: 0,
          },
          homePartition: null,
        },
      },
      { session: remoteSession },
      () => true,
    );
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(deltas).toEqual([]);

    jar.setLocal({
      name: "retry_sid",
      value: "user-login-val",
      domain: "retry.other.test",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      session: true,
      sameSite: "lax",
    });
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected delta");
    expect(delta.domain).toBe("other.test");
    expect(delta.cookies.map((c) => c.name)).toEqual(["retry_sid"]);
  });
});
