import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserStorageCookie } from "@traycer/protocol/host/browser/contracts";
import type { BrowserSessionsJarPort } from "../../browser-sessions/browser-sessions-owner";
import type { BrowserPrimaryProfileCaptureResult } from "../../browser-view/storage/browser-storage-state";

/**
 * Which jars "clear cookies for this site" and its host-driven twin reach.
 *
 * The durable `persist:` jar outlives the saved-logins pref, so a clear taken
 * while saving is OFF has to reach it anyway - otherwise the login stays on
 * disk and turning the pref back on restores the site the user cleared. The
 * jar the tiles are actually on has to be cleared too, or the open tile keeps
 * showing the site signed in. These pin both, plus the snapshot memory the
 * clear has to prune with them.
 */

interface ClearCall {
  readonly domain: string;
  readonly partition: string;
}

const fixture = vi.hoisted(() => ({
  /**
   * The account `primary` browses as, which the IPC layer names to
   * browser-session. Null keeps the one durable and the one live jar below.
   */
  account: null as string | null,
  /** What the bridge's auth session answers, and who hears it change. */
  authSnapshot: { status: "signed-out", token: null, profile: null } as object,
  authListeners: [] as Array<() => void>,
  durablePartition: "persist:traycer-browser",
  ephemeralPartition: "traycer-browser-ephemeral",
  /** Which jar `primary` guests are born into right now - the pref's answer. */
  activePartition: "persist:traycer-browser",
  clears: [] as ClearCall[],
  /** Partitions whose per-site clear rejects, so a jar can be made to fail. */
  failingSiteClears: [] as string[],
  /** Whole-jar `clearStorageData()` calls, by partition ("forget all"). */
  jarClears: [] as string[],
  /** Partitions whose whole-jar `clearStorageData()` rejects. */
  failingJarClears: [] as string[],
  /** Partitions whose whole-jar clear is held open until the test releases it. */
  heldJarClears: [] as string[],
  /** Releases each held whole-jar clear, in the order it started. */
  releaseJarClears: [] as Array<() => void>,
  forgottenOrigins: [] as string[],
  forgetAllResets: 0,
  tabRecreations: 0,
  suppressedAll: 0,
  /** The account `primary` was on as each whole-jar suppression began. */
  suppressedUnder: [] as (string | null)[],
  /** What the main-process confirmation dialog answers: 1 confirms. */
  confirmAnswer: 1,
  /** Every confirmation main actually raised, by title. */
  confirmations: [] as string[],
  /** The same confirmations' body copy, which is where the domain is named. */
  confirmationMessages: [] as string[],
  confirmationDetails: [] as string[],
  /**
   * Holds every confirmation open until the test releases it, so the answer's
   * arrival - not a timer - is what orders the assertions around it.
   */
  deferConfirmations: false,
  /** Answers the confirmation currently held open, when there is one. */
  releaseConfirmation: null as (() => void) | null,
  /** Frames the handlers asked the jar-plane registry to put on a host. */
  hostFrames: [] as string[],
  delivery: new Map([["local", true]]),
  trustedCertificates: [] as string[],
  /**
   * The jar port registration handed the jar-plane registry - the ledgered
   * wrappers under test are otherwise unreachable from here, since the
   * registry mock below does not drive them on its own.
   */
  jar: null as BrowserSessionsJarPort | null,
  /**
   * What `primaryProfileSnapshots.capture()` answers, settable per test.
   * `null` reads the jar `primary` is on: its account's own `sid` sign-in.
   */
  captureResult: null as BrowserPrimaryProfileCaptureResult | null,
  /**
   * Holds the whole-jar capture read open, so a test can run a clear to
   * completion WHILE that read is still in flight - the race
   * `captureLedgeredPrimaryProfile` brackets with a before-and-after mask.
   * `null` means the read resolves immediately, as every other test wants.
   */
  captureGate: null as Promise<void> | null,
  /**
   * Holds a site's jar clear open, so a test can read a capture from INSIDE
   * the window between the ledger write and the clear actually finishing.
   */
  deferSiteClears: false,
  /** Resolves the site clear currently held open, when there is one. */
  releaseSiteClear: null as (() => void) | null,
  /**
   * A userData path for `app.getPath`, which `createLoginImportService`
   * needs at registration. The forget ledger never calls
   * `initBrowserForgetLedger` here, so its module-level `store` stays
   * `null` and nothing is written to this directory; `vi.resetModules()`
   * alone is what clears the ledger's in-memory state between tests.
   */
  userDataDir: "/tmp/traycer-desktop-test-0",
  /** Holds the write of the file at `path`, once entered, until `release`. */
  heldWrite: null as {
    readonly path: string;
    readonly entered: () => void;
    readonly release: Promise<void>;
  } | null,
  /** How many whole-jar barriers were asked for, in order of asking. */
  barrierRequests: 0,
}));

vi.mock("electron", () => {
  class BrowserWindow {
    constructor(_options: unknown) {}
  }
  return {
    app: {
      getPath: (_key: string): string => fixture.userDataDir,
      relaunch: (): void => undefined,
      exit: (_code: number): void => undefined,
    },
    BrowserWindow,
    dialog: {
      /**
       * The destructive handlers ask ASYNCHRONOUSLY. A dialog answered while
       * main's event loop keeps turning is the point: main owns every
       * `browser.sessions` socket, and a modal that froze the loop for as long
       * as the dialog was up dropped every jar stream on the machine past the
       * pong timeout.
       */
      showMessageBox: (options: {
        readonly title: string;
        readonly message: string;
        readonly detail: string;
      }): Promise<{ readonly response: number }> => {
        fixture.confirmations.push(options.title);
        fixture.confirmationMessages.push(options.message);
        fixture.confirmationDetails.push(options.detail);
        if (!fixture.deferConfirmations) {
          return Promise.resolve({ response: fixture.confirmAnswer });
        }
        return new Promise((resolve) => {
          fixture.releaseConfirmation = (): void => {
            resolve({ response: fixture.confirmAnswer });
          };
        });
      },
      /**
       * Loud, because nothing on the browser plane may use it: a destructive
       * action that fell back to the blocking dialog would pass every
       * assertion below while freezing main, so the fall back is failed here
       * rather than measured.
       */
      showMessageBoxSync: (): number => {
        throw new Error(
          "A destructive browser action must not block main with a synchronous dialog",
        );
      },
    },
    session: { fromPartition: () => ({}) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "unknown",
    },
  };
});

vi.mock("../../app/durable-file-write", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../app/durable-file-write")>();
  return {
    ...actual,
    writeFileDurably: async (
      path: string,
      data: string,
      mode: number,
    ): Promise<void> => {
      const held = fixture.heldWrite;
      if (held !== null && path.startsWith(held.path)) {
        held.entered();
        await held.release;
      }
      await actual.writeFileDurably(path, data, mode);
    },
  };
});

vi.mock(
  "../../browser-view/storage/browser-jar-serializer",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/storage/browser-jar-serializer")
      >();
    class CountingJarSerializer extends actual.BrowserJarSerializer {
      override runOnEveryDomain<T>(
        action: (signal: AbortSignal) => Promise<T>,
        timeoutMs: number,
      ): Promise<T> {
        fixture.barrierRequests += 1;
        return super.runOnEveryDomain(action, timeoutMs);
      }
    }
    return { ...actual, BrowserJarSerializer: CountingJarSerializer };
  },
);

vi.mock("../../app/logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
  describeLogError: (error: unknown) => String(error),
  isDebugEnabled: () => false,
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../app/cert-trust", () => ({
  trustBrowserCertificate: vi.fn((hostname: string) => {
    fixture.trustedCertificates.push(hostname);
    return Promise.resolve();
  }),
}));

vi.mock("../../browser-view/browser-view-manager", () => ({
  BrowserViewManager: class {
    readonly windows = { ensureResetListener: vi.fn() };
    constructor(_options: unknown) {}

    readClearSiteTarget(): string {
      return "example.com";
    }

    readRealTabClearSiteTarget(): null {
      return null;
    }

    canTrustCertificateError(): boolean {
      return true;
    }

    clearCertificateError(): void {}

    recreateNativeTabsOnCurrentPartition(): Promise<readonly never[]> {
      fixture.tabRecreations += 1;
      return Promise.resolve([]);
    }

    dispose(): void {}
  },
}));

/**
 * A jar here is just its partition name: what matters is WHICH one each clear
 * was handed. Memoised per partition, as the real module is - the handler tells
 * the two jars apart by object identity, so equal names must be one object.
 */
vi.mock("../../browser-view/browser-session", () => {
  interface FakeSession {
    readonly partition: string;
    clearStorageData(): Promise<void>;
  }
  const sessions = new Map<string, FakeSession>();
  // Each account's own durable jar while one is named, as browser-session
  // names it; otherwise the fixture's durable and live jars.
  const durable = (): string =>
    fixture.account === null
      ? fixture.durablePartition
      : `${fixture.durablePartition}-${fixture.account}`;
  const active = (): string =>
    fixture.account === null ? fixture.activePartition : durable();
  const ensureBrowserViewSessionForPartition = (
    partition: string,
  ): FakeSession => {
    const existing = sessions.get(partition);
    if (existing !== undefined) return existing;
    const created: FakeSession = {
      partition,
      clearStorageData: (): Promise<void> => {
        fixture.jarClears.push(partition);
        if (fixture.failingJarClears.includes(partition)) {
          return Promise.reject(new Error(`jar clear failed on ${partition}`));
        }
        if (!fixture.heldJarClears.includes(partition))
          return Promise.resolve();
        return new Promise<void>((resolve) => {
          fixture.releaseJarClears.push(resolve);
        });
      },
    };
    sessions.set(partition, created);
    return created;
  };
  return {
    browserPrimaryRemovalGeneration: () => 0,
    browserPrimaryUnsentRemovalSites: () => [],
    browserPrimarySiteRemovedSince: () => false,
    durablePrimaryPartition: durable,
    setBrowserPrimaryAccount: vi.fn((userId: string | null) => {
      const changed = fixture.account !== userId;
      fixture.account = userId;
      return changed;
    }),
    BROWSER_VIEW_EPHEMERAL_PARTITION: fixture.ephemeralPartition,
    createBrowserViewWebPreferences: vi.fn(() => ({})),
    cancelBrowserViewDownload: vi.fn(),
    setBrowserViewOnScreenProbe: vi.fn(),
    discardHeldBrowserViewDownloads: vi.fn(),
    clearBrowserViewPendingCertificateError: vi.fn(),
    ensureBrowserViewSession: vi.fn(() =>
      ensureBrowserViewSessionForPartition(active()),
    ),
    ensureBrowserViewSessionForPartition: vi.fn(
      ensureBrowserViewSessionForPartition,
    ),
    isBrowserPrimaryProfileClearInProgress: vi.fn(() => false),
    onBrowserPrimaryProfileDelta: vi.fn(() => () => undefined),
    onBrowserViewCertificateError: vi.fn(),
    onBrowserViewPasskeyRequest: vi.fn(),
    onBrowserViewDownloadChange: vi.fn(),
    partitionForProfile: vi.fn(active),
    readBrowserViewPendingCertificateError: vi.fn(() => ({
      hostname: "expired.test",
      certificate: { data: "pem" },
    })),
    registerBrowserViewWebContents: vi.fn(),
    releaseBrowserViewSession: vi.fn(() => Promise.resolve()),
    suppressAllBrowserPrimaryProfileDeltas: vi.fn(
      (action: () => Promise<unknown>) => {
        fixture.suppressedAll += 1;
        fixture.suppressedUnder.push(fixture.account);
        return action();
      },
    ),
  };
});

/**
 * The jar plane's registry, as a recorder: what matters here is WHICH host
 * frames each handler produces. Clearing one site produces none - the ledger
 * write is what reaches the hosts, including the ones that are not attached -
 * while forget-all still fans out.
 */
vi.mock("../../browser-sessions/browser-sessions-owner", () => ({
  BrowserSessionsRegistry: class {
    constructor(options: { readonly jar: BrowserSessionsJarPort }) {
      fixture.jar = options.jar;
    }

    open(): void {}

    close(): void {}

    closeWindow(): void {}

    send(
      _windowId: string,
      _key: unknown,
      frame: { readonly kind: string },
    ): void {
      fixture.hostFrames.push(frame.kind);
    }

    sendRemotePartitionCookiesDelta(): boolean {
      return false;
    }
    sendForgetRemotePartitionCookies(): boolean {
      return false;
    }
    prepareForgetLogins() {
      const hosts = [...fixture.delivery.keys()];
      return () => {
        fixture.hostFrames.push("forgetLogins");
        return new Map(
          hosts.map((id) => [id, fixture.delivery.get(id) ?? null]),
        );
      };
    }
    reportGuestsClosed(): void {}

    dispose(): void {}
  },
}));

// The registry above never uses a transport. Importing the real one rebuilds
// the entire host RPC schema graph on every `vi.resetModules()`, consuming
// gigabytes across this suite and timing out on the macOS CI runner.
vi.mock("../../browser-sessions/browser-sessions-transport", () => ({
  createBrowserSessionsHostDirectory: () => ({
    subscribe: () => (): void => undefined,
  }),
  openBrowserSessionsTransport: vi.fn(() => {
    throw new Error(
      "openBrowserSessionsTransport is not mocked for real use in this suite",
    );
  }),
}));

// Account changes also retire remote sessions. This suite has none, but
// loading their cache pulls the host RPC registry back in via the WebSocket client.
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  () => ({
    retireRemoteSessionsExcept: () => [],
  }),
);

vi.mock("../../browser-view/storage/browser-saved-logins", () => ({
  isBrowserSavedLoginsEnabled: vi.fn(() => true),
  setBrowserSavedLoginsEnabled: vi.fn(() => Promise.resolve(true)),
  wrapStoreKey: vi.fn(() => "wrapped"),
  unwrapStoreKey: vi.fn(() => "unwrapped"),
}));

vi.mock("../../browser-view/storage/browser-storage-state", () => ({
  BrowserPrimaryProfileSnapshotCoordinator: class {
    observe(): void {}

    retainSeededOrigins(): void {}

    rememberedOrigins(): readonly { readonly origin: string }[] {
      return [];
    }

    forgetOriginsUnder(domain: string): void {
      fixture.forgottenOrigins.push(domain);
    }

    reset(): void {
      fixture.forgetAllResets += 1;
    }

    capture(): Promise<BrowserPrimaryProfileCaptureResult> {
      const read = (): BrowserPrimaryProfileCaptureResult =>
        fixture.captureResult ?? {
          status: "captured",
          storageState: {
            cookies: [
              {
                name: "sid",
                value: fixture.account ?? "throwaway",
                domain: "example.com",
                path: "/",
                expires: -1,
                httpOnly: false,
                secure: true,
                sameSite: "Lax",
                partitionKey: null,
              },
            ],
            origins: [],
          },
          reason: null,
        };
      const gate = fixture.captureGate;
      if (gate === null) return Promise.resolve(read());
      return gate.then(read);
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
    (domain: string, browserSession: { readonly partition: string }) => {
      fixture.clears.push({ domain, partition: browserSession.partition });
      if (fixture.failingSiteClears.includes(browserSession.partition)) {
        return Promise.reject(
          new Error(`site clear failed on ${browserSession.partition}`),
        );
      }
      if (fixture.deferSiteClears) {
        return new Promise<void>((resolve) => {
          fixture.releaseSiteClear = resolve;
        });
      }
      return Promise.resolve();
    },
  ),
  // The real one: the forget ledger keys its headless-origin custody set by it
  // (universal-sign-in ticket 08), and a stub id would make the set's own
  // behaviour untestable from here rather than merely unexercised.
  browserStorageCookies: vi.fn(() => []),
  cookieKeyId: (key: {
    readonly domain: string;
    readonly name: string;
    readonly path: string;
  }) => `${key.domain}\u0000${key.name}\u0000${key.path}`,
}));

type InvokeHandler = (
  event: unknown,
  payload: unknown,
) => unknown | Promise<unknown>;

function makeBridge() {
  return {
    handleInvoke: vi.fn(),
    disposeFns: [] as Array<() => void>,
    windowRegistry: {
      getRecordById: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
    },
    zoomController: {
      getZoomPercent: vi.fn(() => 100),
      getZoomFactor: vi.fn(() => 1),
      onChange: vi.fn(() => () => undefined),
    },
    safeSendToWindow: vi.fn(),
    fanOut: vi.fn(),
    resolveSenderWindowId: vi.fn(() => "window-1"),
    // The jar-plane registry is built during registration (H10), so a bridge
    // double now has to answer for the host snapshot it subscribes to and the
    // auth session its bearer comes from. Nothing here dials: no stream is
    // opened unless a renderer asks for one.
    options: {
      authnBaseUrl: "https://authn.test",
      host: {
        getSnapshot: () => null,
        on: vi.fn(),
        off: vi.fn(),
      },
    },
    authSession: {
      get: () => fixture.authSnapshot,
      on: vi.fn((_event: string, listener: () => void) => {
        fixture.authListeners.push(listener);
      }),
      off: vi.fn((_event: string, listener: () => void) => {
        fixture.authListeners = fixture.authListeners.filter(
          (registered) => registered !== listener,
        );
      }),
    },
  };
}

function findInvokeHandler(
  bridge: {
    readonly handleInvoke: {
      readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
    };
  },
  channel: string,
): InvokeHandler {
  const match = bridge.handleInvoke.mock.calls.find(
    (call) => call[0] === channel,
  );
  if (match === undefined) {
    throw new Error(`No invoke handler registered for ${channel}`);
  }
  const handler = match[1];
  if (typeof handler !== "function") {
    throw new Error(`Invoke handler for ${channel} is not a function`);
  }
  return handler as InvokeHandler;
}

const TILE_KEY = {
  viewTabId: "view-tab-1",
  paneId: "pane-1",
  tileInstanceId: "tile-1",
  pageSessionId: "page-session-1",
};

type DestructiveChannel =
  | "browserViewClearSavedLoginSite"
  | "browserViewClearSite"
  | "browserViewForgetLogins"
  | "browserViewTrustCertificate";

/**
 * The registered handler itself, so a test can start it and hold it mid-flight.
 * Registration is asynchronous; the handler's own path to the dialog is not.
 */
async function handlerFor(channel: DestructiveChannel): Promise<InvokeHandler> {
  const { registerBrowserViewIpc } = await import("../browser-view-ipc");
  const { RunnerHostInvoke } =
    await import("../../../ipc-contracts/ipc-channels");
  const bridge = makeBridge();
  registerBrowserViewIpc(bridge as never);
  return findInvokeHandler(bridge, RunnerHostInvoke[channel]);
}

async function invokeHandler(
  channel: DestructiveChannel,
  payload: unknown,
): Promise<unknown> {
  return await (
    await handlerFor(channel)
  )({}, payload);
}

/** Drains the microtask queue without ordering anything by a clock. */
function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then().then().then();
}

const LEDGER_HOST_ID = "host-1";

/** A session main verified for `userId`. */
function verifiedAs(userId: string): object {
  return {
    status: "signed-in",
    verified: true,
    token: `token-${userId}`,
    profile: { userId },
  };
}

/** The bridge's auth session moving to `userId`, as every listener hears it. */
function signInAs(userId: string): void {
  fixture.authSnapshot = verifiedAs(userId);
  for (const listener of fixture.authListeners) listener();
}

/** `userId`'s own durable jar, as the browser-session double names it. */
function accountPartition(userId: string): string {
  return `${fixture.durablePartition}-${userId}`;
}

function registeredJar(): BrowserSessionsJarPort {
  const jar = fixture.jar;
  if (jar === null) {
    throw new Error("registration never handed the registry a jar port");
  }
  return jar;
}

/** The cookies of a capture that carried the jar. */
function capturedCookies(
  captured: BrowserPrimaryProfileCaptureResult | null,
): readonly BrowserStorageCookie[] {
  if (captured?.status !== "captured") {
    throw new Error("expected a captured result");
  }
  return captured.storageState.cookies;
}

/** Whose `sid` sign-in a capture carried: the account whose jar it read. */
function capturedAccount(
  captured: BrowserPrimaryProfileCaptureResult | null,
): string | undefined {
  return capturedCookies(captured).find((cookie) => cookie.name === "sid")
    ?.value;
}

/**
 * The forget ledger as the hosts see it: the revision every clear must bump,
 * and the digest each live stream pushes when that revision moves. The
 * subscription is the very edge the streams hang off, so a clear that pushed
 * nothing records nothing here.
 */
async function watchForgetLedger(): Promise<{
  readonly pushedDomains: string[][];
  readonly revision: () => number;
  readonly dispose: () => void;
}> {
  const ledger =
    await import("../../browser-view/storage/browser-forget-ledger");
  const readRevision = (): number =>
    ledger.browserForgetLedgerDigestForHost(LEDGER_HOST_ID).revision;
  const pushedDomains: string[][] = [];
  const subscription = ledger.onBrowserForgetLedgerChanged(() => {
    pushedDomains.push(
      ledger
        .browserForgetLedgerDigestForHost(LEDGER_HOST_ID)
        .domains.map((entry) => entry.domain),
    );
  });
  return {
    pushedDomains,
    revision: readRevision,
    dispose: (): void => {
      subscription.dispose();
    },
  };
}

let ledgerRun = 0;

describe("clear-site IPC jar targeting", () => {
  beforeEach(() => {
    fixture.clears = [];
    fixture.failingSiteClears = [];
    fixture.jarClears = [];
    fixture.failingJarClears = [];
    fixture.heldJarClears = [];
    fixture.releaseJarClears = [];
    fixture.forgottenOrigins = [];
    fixture.forgetAllResets = 0;
    fixture.suppressedUnder = [];
    fixture.heldWrite = null;
    fixture.barrierRequests = 0;
    fixture.tabRecreations = 0;
    fixture.suppressedAll = 0;
    fixture.activePartition = fixture.durablePartition;
    fixture.confirmAnswer = 1;
    fixture.confirmations = [];
    fixture.confirmationMessages = [];
    fixture.confirmationDetails = [];
    fixture.deferConfirmations = false;
    fixture.releaseConfirmation = null;
    fixture.hostFrames = [];
    fixture.delivery = new Map([["local", true]]);
    fixture.trustedCertificates = [];
    fixture.jar = null;
    fixture.captureResult = null;
    fixture.captureGate = null;
    fixture.deferSiteClears = false;
    fixture.releaseSiteClear = null;
    fixture.userDataDir = `/tmp/traycer-desktop-test-${ledgerRun}`;
    fixture.account = null;
    fixture.authSnapshot = { status: "signed-out", token: null, profile: null };
    fixture.authListeners = [];
    ledgerRun += 1;
    // Reset the real ledger's in-memory state between cases.
    vi.resetModules();
  });

  // The reset above only drops the module registry's references. Every
  // `vi.fn()` on the bridge keeps its recorded calls, and each recorded
  // `handleInvoke` call holds the handler closure, which holds the whole
  // freshly imported IPC graph - registry, transports and all. Nineteen
  // tests times one retained graph is ~2.3 GB, which is over the darwin
  // runner's default heap (main sat 36 MB under it; the first protocol
  // growth tipped the file into "Ineffective mark-compacts near heap
  // limit"). Clearing the recorded calls releases each graph as the test
  // that imported it ends; measured peak drops from 2357 MB to 949 MB.
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("clears the durable jar as well as the live one when saving is off (tile menu)", async () => {
    fixture.activePartition = fixture.ephemeralPartition;

    await invokeHandler("browserViewClearSite", TILE_KEY);

    // The durable jar first: it survives the pref, so skipping it leaves the
    // login on disk for the moment saving is switched back on.
    expect(fixture.clears).toEqual([
      { domain: "example.com", partition: fixture.durablePartition },
      { domain: "example.com", partition: fixture.ephemeralPartition },
    ]);
    // The retained localStorage goes after both, never before - the second
    // clear reads the same remembered origins as the first.
    expect(fixture.forgottenOrigins).toEqual(["example.com"]);
  });

  it("completes Remove all locally when signed in with no open browser connections", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    fixture.delivery.clear();
    const { browserForgetLedgerDigestForHost } =
      await import("../../browser-view/storage/browser-forget-ledger");
    await expect(
      invokeHandler("browserViewForgetLogins", undefined),
    ).resolves.toBe(true);
    expect(fixture.jarClears).toEqual([accountPartition("user-a")]);
    expect(
      browserForgetLedgerDigestForHost(LEDGER_HOST_ID).forgetAllAt,
    ).not.toBeNull();
  });

  it("rejects Remove all if only one of two connected computers was told", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    fixture.delivery.set("other", false);
    await expect(
      invokeHandler("browserViewForgetLogins", undefined),
    ).rejects.toThrow("Could not send");
    expect(fixture.jarClears).toEqual([accountPartition("user-a")]);
  });

  async function directWindows(initial: "ready" | "pending") {
    const { registerBrowserViewIpc } = await import("../browser-view-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    if (initial === "ready") fixture.authSnapshot = verifiedAs("user-a");
    const bridge = makeBridge();
    registerBrowserViewIpc(bridge as never);
    const forget = findInvokeHandler(
      bridge,
      RunnerHostInvoke.browserViewForgetLogins,
    );
    const report = findInvokeHandler(
      bridge,
      RunnerHostInvoke.browserViewDirectRemoval,
    );
    const windows = new Set(["first", "second"]);
    const requests: string[] = [];
    const answer = (windowId: string, data: object) => {
      bridge.resolveSenderWindowId.mockReturnValue(windowId);
      return report({}, data);
    };
    const open = (
      windowId: string,
      hostId: string,
      streamId: string,
      userId: string,
    ) => answer(windowId, { kind: "open", hostId, streamId, userId });
    bridge.safeSendToWindow.mockImplementation(
      (
        windowId: string,
        _channel: string,
        payload: { streamId: string; requestId: string },
      ) => {
        requests.push(payload.streamId);
        if (!windows.has(windowId)) return false;
        const { requestId } = payload;
        if (answer(windowId, { kind: "claim", requestId }) === true) {
          answer(windowId, {
            kind: "result",
            requestId,
            sent: payload.streamId !== "failed",
          });
        }
        return true;
      },
    );
    return {
      bridge,
      open,
      answer,
      requests,
      windows,
      remove: () => forget({}, undefined),
    };
  }

  it("assigns one direct stream across tasks and windows, skipping main's send and another account", async () => {
    const { open, requests, remove } = await directWindows("ready");
    open("first", "local", "fallback", "user-a");
    open("first", "team", "other", "user-b");
    open("second", "team", "second-task", "user-a");
    open("second", "team", "third-task", "user-a");
    open("first", "team", "fourth-task", "user-a");
    expect(await remove()).toBe(true);
    expect(requests).toEqual(["second-task"]);
  });

  it("uses an existing stream once its dial account is verified and ignores other accounts", async () => {
    const { open, requests, remove } = await directWindows("pending");
    open("first", "team", "one", "user-a");
    open("second", "elsewhere", "other", "user-b");
    signInAs("user-a");
    await vi.waitFor(() => expect(fixture.account).toBe("user-a"));
    expect(await remove()).toBe(true);
    expect(requests).toEqual(["one"]);
    signInAs("user-b");
    await vi.waitFor(() => expect(fixture.account).toBe("user-b"));
    expect(await remove()).toBe(true);
    expect(requests).toEqual(["one", "other"]);
  });

  it("chooses a surviving original stream if another closes before assignment", async () => {
    const { open, answer, requests, remove } = await directWindows("ready");
    open("first", "team", "gone", "user-a");
    open("second", "team", "live", "user-a");
    fixture.deferConfirmations = true;
    const pending = remove();
    const confirm = await raisedConfirmation();
    answer("first", { kind: "close", streamId: "gone" });
    confirm();
    expect(await pending).toBe(true);
    expect(requests).toEqual(["live"]);
  });

  it("counts the lost main connection even when the window reaches another computer", async () => {
    const { open, requests, remove } = await directWindows("ready");
    open("first", "team", "live", "user-a");
    fixture.deferConfirmations = true;
    const pending = remove();
    const confirm = await raisedConfirmation();
    fixture.delivery.clear();
    confirm();
    await expect(pending).rejects.toThrow("Could not send");
    expect(requests).toEqual(["live"]);
  });

  it("expires unclaimed and unanswered assignments together and refuses late replies", async () => {
    const { open, answer, bridge, remove } = await directWindows("ready");
    open("first", "team", "one", "user-a");
    open("second", "other", "two", "user-a");
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    bridge.safeSendToWindow.mockImplementation(
      (windowId: string, _channel: string, payload: { requestId: string }) => {
        (windowId === "first" ? first : second).resolve(payload.requestId);
        return true;
      },
    );
    vi.useFakeTimers();
    try {
      const pending = expect(remove()).rejects.toThrow("Could not send");
      const [unclaimed, claimed] = await Promise.all([
        first.promise,
        second.promise,
      ]);
      expect(answer("second", { kind: "claim", requestId: claimed })).toBe(
        true,
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(answer("first", { kind: "claim", requestId: unclaimed })).toBe(
        false,
      );
      expect(
        answer("second", { kind: "result", requestId: claimed, sent: true }),
      ).toBe(false);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles an outstanding request on disconnect and refuses late or mismatched answers", async () => {
    const { open, answer, bridge, remove } = await directWindows("ready");
    open("first", "team", "one", "user-a");
    const assigned = Promise.withResolvers<string>();
    bridge.safeSendToWindow.mockImplementationOnce(
      (_window: string, _channel: string, payload: { requestId: string }) => {
        assigned.resolve(payload.requestId);
        return true;
      },
    );
    const pending = remove();
    const requestId = await assigned.promise;
    expect(answer("second", { kind: "claim", requestId })).toBe(false);
    expect(answer("first", { kind: "claim", requestId })).toBe(true);
    expect(answer("first", { kind: "claim", requestId })).toBe(false);
    answer("first", { kind: "close", streamId: "one" });
    await expect(pending).rejects.toThrow("Could not send");
    expect(answer("first", { kind: "result", requestId, sent: true })).toBe(
      false,
    );
  });

  it("keeps sending to other computers after one direct write fails without assigning a duplicate", async () => {
    const { open, requests, remove } = await directWindows("ready");
    fixture.delivery.clear();
    open("first", "one", "failed", "user-a");
    open("second", "one", "duplicate", "user-a");
    open("second", "two", "success", "user-a");
    await expect(remove()).rejects.toThrow("Could not send");
    expect(requests).toEqual(["failed", "success"]);
  });

  it("ignores cancellation and reports the only connected computer lost during confirmation", async () => {
    const { open, requests, remove, windows } = await directWindows("ready");
    fixture.delivery.clear();
    open("first", "team", "one", "user-a");
    fixture.confirmAnswer = 0;
    expect(await remove()).toBe(false);
    expect(requests).toEqual([]);
    fixture.confirmAnswer = 1;
    fixture.deferConfirmations = true;
    const pending = remove();
    const confirm = await raisedConfirmation();
    windows.delete("first");
    confirm();
    await expect(pending).rejects.toThrow("Could not send");
  });

  it("does not reuse a replaced direct registration or follow it across an account switch", async () => {
    const { open, answer, requests, remove } = await directWindows("ready");
    open("first", "team", "one", "user-a");
    fixture.deferConfirmations = true;
    const pending = remove();
    const confirm = await raisedConfirmation();
    answer("first", { kind: "close", streamId: "one" });
    open("first", "team", "replacement", "user-a");
    confirm();
    await expect(pending).rejects.toThrow("Could not send");
    expect(requests).toEqual([]);
    const again = remove();
    const accept = await raisedConfirmation();
    signInAs("user-b");
    accept();
    expect(await again).toBe(false);
    expect(requests).toEqual([]);
  });

  it("forgets ALL logins from the ephemeral jar too when saving is off", async () => {
    fixture.activePartition = fixture.ephemeralPartition;

    await expect(
      invokeHandler("browserViewForgetLogins", undefined),
    ).resolves.toBe(true);

    // The ephemeral jar is not `persist:`, but it outlives the toggle for the
    // whole process run: without this the user clicks "Forget all browser
    // logins", the tiles reload, and they are still signed in until restart.
    expect(fixture.jarClears).toEqual([
      fixture.durablePartition,
      fixture.ephemeralPartition,
    ]);
    // Both clears are inside the ONE suppression window - their removals must
    // not echo back to a host that already shredded the slice - and the
    // localStorage memory is dropped before the tiles come back.
    expect(fixture.suppressedAll).toBe(1);
    expect(fixture.forgetAllResets).toBe(1);
  });

  it("re-runs a forget-all that did not finish clearing when it registers, and marks it cleared", async () => {
    const ledger =
      await import("../../browser-view/storage/browser-forget-ledger");
    await ledger.recordForgetAllBrowserLogins();
    expect(ledger.browserForgetLedgerPendingClears().forgetAll).not.toBeNull();
    const { registerBrowserViewIpc } = await import("../browser-view-ipc");

    registerBrowserViewIpc(makeBridge() as never);

    // The boot pass reads the jar plane's principal before its first await,
    // while registration is still declaring everything after that pass.
    await vi.waitFor(() =>
      expect(ledger.browserForgetLedgerPendingClears().forgetAll).toBeNull(),
    );
    expect(fixture.jarClears).toEqual([fixture.durablePartition]);
  });

  it("confirms in main before clearing ONE saved login, and refuses a cancelled dialog", async () => {
    // H05's residual, closed by H10: a renderer looping the saved-sites list
    // used to reproduce forget-all one domain at a time with no dialog, because
    // it minted the `clearSite` frames itself. Main owns them now, so the ask
    // and the act are separated by a native dialog the renderer cannot draw
    // over.
    fixture.confirmAnswer = 0;

    const cancelled = await invokeHandler("browserViewClearSavedLoginSite", {
      domain: "example.com",
    });

    expect(cancelled).toBe(false);
    expect(fixture.confirmations).toEqual(["Remove this website session?"]);
  });

  it("reports a confirmed saved-login clear so the settings row can hide", async () => {
    const confirmed = await invokeHandler("browserViewClearSavedLoginSite", {
      domain: "example.com",
    });

    expect(confirmed).toBe(true);
    expect(fixture.confirmations).toEqual(["Remove this website session?"]);
  });

  it("forgets only the signed-in account's jar and ledger: another account's sign-ins stay where they are", async () => {
    const switchTo = async (userId: string): Promise<void> => {
      signInAs(userId);
      await vi.waitFor(() => expect(fixture.account).toBe(userId));
    };
    fixture.authSnapshot = verifiedAs("user-a");
    const forgetAll = await handlerFor("browserViewForgetLogins");
    const { browserForgetLedgerDigestForHost } =
      await import("../../browser-view/storage/browser-forget-ledger");

    // The throwaway jar is emptied on every account change; any other jar a
    // forget clears is one it named.
    const accountJarClears = (): string[] =>
      fixture.jarClears.filter(
        (partition) => partition !== fixture.ephemeralPartition,
      );

    await switchTo("user-b");
    await forgetAll({}, undefined);
    expect(accountJarClears()).toEqual([`${fixture.durablePartition}-user-b`]);

    // The first account's jar was never cleared, and its homes are owed no
    // forget: the second account's was recorded in that account's ledger.
    await switchTo("user-a");
    expect(accountJarClears()).toEqual([`${fixture.durablePartition}-user-b`]);
    expect(browserForgetLedgerDigestForHost(LEDGER_HOST_ID).forgetAllAt).toBe(
      null,
    );
  });

  it("completes Remove all on the shared jar when signed out with saving on", async () => {
    await expect(
      invokeHandler("browserViewForgetLogins", undefined),
    ).resolves.toBe(true);

    expect(fixture.jarClears).toEqual([fixture.durablePartition]);
    expect(fixture.hostFrames).toEqual([]);
    expect(fixture.forgetAllResets).toBe(1);
  });

  it("clears the live jar even when the durable clear fails, keeps the origins, and still rejects", async () => {
    fixture.activePartition = fixture.ephemeralPartition;
    fixture.failingSiteClears = [fixture.durablePartition];

    await expect(
      invokeHandler("browserViewClearSite", TILE_KEY),
    ).rejects.toThrow("site clear failed on persist:traycer-browser");

    // The jars hold independent copies of the same login: giving up on the
    // durable jar's failure would leave the open tile signed in.
    expect(fixture.clears).toEqual([
      { domain: "example.com", partition: fixture.durablePartition },
      { domain: "example.com", partition: fixture.ephemeralPartition },
    ]);
    // The remembered origins are the only record of which localStorage a clear
    // can name, so they survive a partial clear - pruning them would make the
    // failed jar's localStorage unreachable for the rest of the run.
    expect(fixture.forgottenOrigins).toEqual([]);
  });

  it("forgets from the live jar even when the durable jar clear fails, brings the tiles back, and still rejects", async () => {
    fixture.activePartition = fixture.ephemeralPartition;
    fixture.failingJarClears = [fixture.durablePartition];

    await expect(
      invokeHandler("browserViewForgetLogins", undefined),
    ).rejects.toThrow("jar clear failed on persist:traycer-browser");

    expect(fixture.jarClears).toEqual([
      fixture.durablePartition,
      fixture.ephemeralPartition,
    ]);
    // Unlike the per-site prune, this one is unconditional: a whole-jar clear
    // names no origins, so dropping the memory starves no retry, while keeping
    // it would let the next capture re-upload what the host just shredded.
    expect(fixture.forgetAllResets).toBe(1);
    // And the tiles are back before the failure is surfaced - they are sitting
    // on a jar the host no longer holds a key for.
    expect(fixture.tabRecreations).toBe(1);
  });

  // Root cause C: both of these were renderer-callable with nothing between
  // the invoke and the irreversible act. Main asks now, and a refusal has to
  // leave the world untouched - including the forget LEDGER, which is written
  // before the first cookie goes and is what tells every host to prune.
  it("forgets nothing, and records nothing, when the confirmation is declined", async () => {
    fixture.confirmAnswer = 0;

    await invokeHandler("browserViewForgetLogins", undefined);

    expect(fixture.confirmations).toEqual(["Remove all website sessions?"]);
    expect(fixture.confirmationMessages).toEqual([
      "Remove all your saved website sessions here and request removal on your personal computers, sandboxes and connected team computers?",
    ]);
    expect(fixture.confirmationDetails).toEqual([
      "Tabs may reload and interrupt bots.",
    ]);
    expect(fixture.jarClears).toEqual([]);
    expect(fixture.forgetAllResets).toBe(0);
    expect(fixture.tabRecreations).toBe(0);
  });

  it("does not trust a certificate when the confirmation is declined", async () => {
    fixture.confirmAnswer = 0;

    await invokeHandler("browserViewTrustCertificate", {
      ...TILE_KEY,
      certificateErrorId: "certificate-error-1",
    });

    expect(fixture.confirmations).toEqual(["Trust this certificate?"]);
    expect(fixture.trustedCertificates).toEqual([]);
  });

  it("trusts a certificate once the confirmation is accepted", async () => {
    await invokeHandler("browserViewTrustCertificate", {
      ...TILE_KEY,
      certificateErrorId: "certificate-error-1",
    });

    expect(fixture.trustedCertificates).toEqual(["expired.test"]);
  });

  it("clears once when saving is on and the live jar IS the durable one", async () => {
    await invokeHandler("browserViewClearSite", TILE_KEY);

    expect(fixture.clears).toEqual([
      { domain: "example.com", partition: fixture.durablePartition },
    ]);
    expect(fixture.forgottenOrigins).toEqual(["example.com"]);
  });

  // Settings' row and the tile menu are ONE act with one implementation. The
  // row used to send `clearSite` to whichever hosts happened to be attached
  // and touch neither the ledger nor this machine's jar, so the cookies were
  // still here and the next whole-jar capture taught every host the login
  // back. Three effects, and no frame.
  it("empties the jar, bumps the ledger and pushes a digest when Settings clears one site", async () => {
    const ledger = await watchForgetLedger();
    const before = ledger.revision();

    const confirmed = await invokeHandler("browserViewClearSavedLoginSite", {
      domain: "example.com",
    });

    expect(confirmed).toBe(true);
    // (a) this machine's own jar is actually emptied of the site.
    expect(fixture.clears).toEqual([
      { domain: "example.com", partition: fixture.durablePartition },
    ]);
    expect(fixture.forgottenOrigins).toEqual(["example.com"]);
    // (b) the ledger revision moves, which is what refuses in-flight
    // observations for the site from every host that has not acked pruning it.
    expect(ledger.revision()).toBe(before + 1);
    // (c) and that move pushes a fresh digest naming the site, which is what
    // reaches the attached hosts AND the ones that come back later.
    expect(ledger.pushedDomains).toEqual([["example.com"]]);
    // No `clearSite` frame anywhere: the digest is the whole delivery, and a
    // frame would reach only the hosts that happen to be attached right now.
    expect(fixture.hostFrames).toEqual([]);

    ledger.dispose();
  });

  // The gap `withoutUnclearedForgets` exists for: the ledger write is the
  // FIRST step of a clear, well before the jar operation it queues actually
  // finishes, so a whole-jar capture taken from inside that window must not
  // carry the site back to a host - it would re-teach exactly the login the
  // clear is in the middle of removing.
  it("omits a site's cookies from a whole-jar capture taken while its clear is recorded but still queued", async () => {
    fixture.deferSiteClears = true;
    fixture.authSnapshot = verifiedAs("user-a");
    const clearHandler = await handlerFor("browserViewClearSavedLoginSite");
    fixture.captureResult = {
      status: "captured",
      storageState: {
        cookies: [
          {
            name: "sid",
            value: "v",
            domain: "example.com",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
          {
            name: "sid",
            value: "v",
            domain: "kept.test",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        origins: [],
      },
      reason: null,
    };

    const pending = clearHandler({}, { domain: "example.com" });
    // The ledger write, the serializer queue and the jar call each add their
    // own microtask hops before `clearBrowserSite` is reached and held open -
    // polled rather than counted, since that hop count is an implementation
    // detail of the serializer, not a contract of this test.
    for (let i = 0; i < 50 && fixture.clears.length === 0; i += 1) {
      await flushMicrotasks();
    }

    // The ledger write has landed - the site is recorded as forgotten - but
    // the site's own jar clear is still held open below.
    expect(fixture.clears).toEqual([
      { domain: "example.com", partition: accountPartition("user-a") },
    ]);

    const captured = await registeredJar().capturePrimaryProfile("user-a");
    // The site whose clear is still queued is filtered out even though the
    // jar operation itself has not resolved; the site the clear never named
    // survives untouched.
    expect(capturedCookies(captured).map((cookie) => cookie.domain)).toEqual([
      "kept.test",
    ]);

    const release = fixture.releaseSiteClear;
    if (release === null) {
      throw new Error("no site clear was queued to release");
    }
    release();
    await pending;
  });

  it("leaves the jar, the ledger and the hosts untouched when Settings' clear is cancelled", async () => {
    fixture.confirmAnswer = 0;
    const ledger = await watchForgetLedger();
    const before = ledger.revision();

    const cancelled = await invokeHandler("browserViewClearSavedLoginSite", {
      domain: "example.com",
    });

    expect(cancelled).toBe(false);
    expect(fixture.clears).toEqual([]);
    expect(ledger.revision()).toBe(before);
    expect(ledger.pushedDomains).toEqual([]);
    expect(fixture.hostFrames).toEqual([]);

    ledger.dispose();
  });

  // The tile menu was the one destructive door with no dialog: a compromised
  // renderer could navigate a tile it owns to any site and call this, signing
  // the user out of it on every machine with nothing on screen. Main names the
  // domain in the copy, from the tile's own current URL - not the caller's.
  it("names the domain in the tile clear's confirmation and mutates nothing when it is cancelled", async () => {
    fixture.confirmAnswer = 0;
    const ledger = await watchForgetLedger();
    const before = ledger.revision();

    await invokeHandler("browserViewClearSite", TILE_KEY);

    expect(fixture.confirmations).toEqual(["Remove this website session?"]);
    expect(fixture.confirmationMessages).toEqual([
      "Remove the saved session for example.com?",
    ]);
    expect(fixture.clears).toEqual([]);
    expect(ledger.revision()).toBe(before);

    ledger.dispose();
  });

  it("bumps the ledger and empties the jar when the tile clear is confirmed", async () => {
    const ledger = await watchForgetLedger();
    const before = ledger.revision();

    await invokeHandler("browserViewClearSite", TILE_KEY);

    expect(fixture.confirmationMessages).toEqual([
      "Remove the saved session for example.com?",
    ]);
    expect(fixture.clears).toEqual([
      { domain: "example.com", partition: fixture.durablePartition },
    ]);
    expect(ledger.revision()).toBe(before + 1);
    expect(ledger.pushedDomains).toEqual([["example.com"]]);

    ledger.dispose();
  });

  // The confirmation is a BOUND on when the first mutation may happen, not a
  // decoration in front of one. Nothing runs between the answer and the act
  // because the handler awaits the answer and mutates next - so an answer that
  // has not arrived has to leave the world exactly as it was.
  it("mutates nothing while the confirmation is still unanswered", async () => {
    fixture.deferConfirmations = true;
    fixture.authSnapshot = verifiedAs("user-a");
    const ledger = await watchForgetLedger();
    const before = ledger.revision();
    const forgetAll = await handlerFor("browserViewForgetLogins");

    const pending = forgetAll({}, undefined);
    await flushMicrotasks();

    // The dialog is up - the handler reached the ask...
    expect(fixture.confirmations).toEqual(["Remove all website sessions?"]);
    // ...and nothing moved behind it. The ledger revision is the first
    // irreversible step: it is what tells every host to prune.
    expect(ledger.revision()).toBe(before);
    expect(ledger.pushedDomains).toEqual([]);
    expect(fixture.jarClears).toEqual([]);
    expect(fixture.hostFrames).toEqual([]);

    const release = fixture.releaseConfirmation;
    if (release === null) {
      throw new Error("No confirmation was raised to answer");
    }
    release();
    await pending;

    // Only the answer's arrival moves it.
    expect(ledger.revision()).toBe(before + 1);
    expect(fixture.jarClears).toEqual([accountPartition("user-a")]);
    expect(fixture.hostFrames).toEqual(["forgetLogins"]);

    ledger.dispose();
  });

  // The gap `captureLedgeredPrimaryProfile` closes: the mask is taken from
  // BOTH sides of the asynchronous read (before AND after, unioned), because
  // a site's whole clear - record, jar clear, mark cleared - can run to
  // completion entirely inside the window the read is pending in. A mask
  // taken only before the read would have seen nothing forgotten yet; one
  // taken only after would have missed a clear that started and finished
  // inside the window. The captureResult below still holds the cookie as if
  // it were read before the clear, and the assertion is that the RETURNED
  // capture omits it anyway.
  it("masks a site whose entire clear runs to completion while the whole-jar read that started before it was recorded is still pending", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    const clearHandler = await handlerFor("browserViewClearSavedLoginSite");
    fixture.captureResult = {
      status: "captured",
      storageState: {
        cookies: [
          {
            name: "sid",
            value: "v",
            domain: "example.com",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
          {
            name: "sid",
            value: "v",
            domain: "kept.test",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        origins: [],
      },
      reason: null,
    };
    // A holder rather than a `let`: the executor assigns it from inside a
    // callback, which TypeScript's narrowing cannot see.
    const releaseGate: { current: (() => void) | null } = { current: null };
    fixture.captureGate = new Promise<void>((resolve) => {
      releaseGate.current = resolve;
    });

    // Started first, so its mark and before-read are taken before anything
    // below runs - the read genuinely does start before the clear.
    const pendingCapture = registeredJar().capturePrimaryProfile("user-a");

    // The FULL clear-site handler, run to completion: confirm, record,
    // clear the jar, mark cleared - all while the read above is still gated
    // open on `fixture.captureGate`.
    const confirmed = await clearHandler({}, { domain: "example.com" });
    expect(confirmed).toBe(true);

    const release = releaseGate.current;
    if (release === null) {
      throw new Error("no capture gate was created to release");
    }
    release();

    // The site cleared during the read is masked out even though the read
    // itself never observed the clear; the site never touched is untouched.
    expect(
      capturedCookies(await pendingCapture).map((cookie) => cookie.domain),
    ).toEqual(["kept.test"]);
  });

  it("keeps a site's cookies in a whole-jar capture when nothing is cleared during the read", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    await handlerFor("browserViewClearSavedLoginSite");
    fixture.captureResult = {
      status: "captured",
      storageState: {
        cookies: [
          {
            name: "sid",
            value: "v",
            domain: "example.com",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
          {
            name: "sid",
            value: "v",
            domain: "kept.test",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        origins: [],
      },
      reason: null,
    };

    const captured = await registeredJar().capturePrimaryProfile("user-a");

    expect(capturedCookies(captured).map((cookie) => cookie.domain)).toEqual([
      "example.com",
      "kept.test",
    ]);
  });

  // An account change moves `primary` onto the next account's jar only once
  // the jar work queued ahead of the switch has run. Until then the jar, its
  // ledger and its remembered origins are still the previous account's.
  it("gives a stream only its own account's jar and digest: none while the switch to that account is queued, and its own once it lands", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    await handlerFor("browserViewClearSavedLoginSite");
    const jar = registeredJar();
    const ledger =
      await import("../../browser-view/storage/browser-forget-ledger");
    await ledger.recordForgottenBrowserSite("forgotten.test");
    // The account change empties the throwaway jar ahead of the switch, so
    // holding that clear holds the switch behind it.
    fixture.heldJarClears = [fixture.ephemeralPartition];
    const told = vi.fn();
    const ledgerChanges = jar.onForgetLedgerChanged(told);

    signInAs("user-b");
    await vi.waitFor(() => expect(fixture.releaseJarClears).toHaveLength(1));

    expect(fixture.account).toBe("user-a");
    expect(await jar.capturePrimaryProfile("user-b")).toBeNull();
    expect(jar.readForgetLedger("user-b", LEDGER_HOST_ID)).toBeNull();
    // A home's own ask waits for the switch rather than being refused.
    const asked = jar.capturePrimaryProfileBehindBarrier("user-b", null);

    for (const release of fixture.releaseJarClears.splice(0)) release();
    await vi.waitFor(() => expect(fixture.account).toBe("user-b"));

    // The refused digest is owed: its stream is told to send it now.
    expect(told).toHaveBeenCalledTimes(1);
    ledgerChanges.dispose();
    expect(capturedAccount(await asked)).toBe("user-b");
    expect(capturedAccount(await jar.capturePrimaryProfile("user-b"))).toBe(
      "user-b",
    );
    expect(jar.readForgetLedger("user-b", LEDGER_HOST_ID)?.domains).toEqual([]);
    expect(await jar.capturePrimaryProfile("user-a")).toBeNull();
  });

  it("keeps a home of the previous account from acking the next account's digest", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    await handlerFor("browserViewClearSavedLoginSite");
    const jar = registeredJar();
    signInAs("user-b");
    await vi.waitFor(() => expect(fixture.account).toBe("user-b"));
    const ledger =
      await import("../../browser-view/storage/browser-forget-ledger");
    await ledger.recordForgottenBrowserSite("b-only.test");

    // An ack of the digest user-a's home was sent before the switch.
    await jar.recordForgetLedgerAck({
      userId: "user-a",
      hostId: LEDGER_HOST_ID,
      connectionId: "connection-of-user-a",
      revision: 1,
      sentRevision: 1,
    });

    expect(
      jar
        .readForgetLedger("user-b", LEDGER_HOST_ID)
        ?.domains.map((entry) => entry.domain),
    ).toEqual(["b-only.test"]);
  });

  it("clears a site only for the account its confirmation was raised under", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    fixture.deferConfirmations = true;
    const clearSaved = await handlerFor("browserViewClearSavedLoginSite");

    const pending = clearSaved({}, { domain: "example.com" });
    const answer = await raisedConfirmation();
    signInAs("user-b");
    await vi.waitFor(() => expect(fixture.account).toBe("user-b"));
    const ledger = await watchForgetLedger();
    const before = ledger.revision();
    answer();

    expect(await pending).toBe(false);
    expect(fixture.clears).toEqual([]);
    expect(ledger.revision()).toBe(before);
    ledger.dispose();
  });

  it("forgets nothing once the account its confirmation was raised under has gone", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    fixture.deferConfirmations = true;
    const forgetAll = await handlerFor("browserViewForgetLogins");
    const { browserForgetLedgerDigestForHost } =
      await import("../../browser-view/storage/browser-forget-ledger");

    const pending = forgetAll({}, undefined);
    const answer = await raisedConfirmation();
    signInAs("user-b");
    await vi.waitFor(() => expect(fixture.account).toBe("user-b"));
    answer();

    expect(await pending).toBe(false);
    // The account change's own clear of the throwaway jar, and nothing else.
    expect(fixture.jarClears).toEqual([fixture.ephemeralPartition]);
    expect(fixture.hostFrames).toEqual([]);
    expect(browserForgetLedgerDigestForHost(LEDGER_HOST_ID).forgetAllAt).toBe(
      null,
    );
  });

  it("leaves a forget-all a switch of account overtook pending for its account, touching nothing of the next one's", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    const ledger =
      await import("../../browser-view/storage/browser-forget-ledger");
    // The real ledger file, so recording the forget waits for its write.
    const ledgerDir = await mkdtemp(join(tmpdir(), "forget-ledger-"));
    const ledgerPath = join(ledgerDir, "browser-forget-ledger.json");
    await ledger.initBrowserForgetLedger(ledgerPath);
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const { bridge, open, requests, remove } = await directWindows("ready");
    open("first", "team", "direct", "user-a");
    const clearSaved = findInvokeHandler(
      bridge,
      RunnerHostInvoke.browserViewClearSavedLoginSite,
    );
    await vi.waitFor(() => expect(fixture.account).toBe("user-a"));
    // A site clear holds the jar, so a switch asked for now waits behind it.
    fixture.deferSiteClears = true;
    const clearing = clearSaved({}, { domain: "example.com" });
    await vi.waitFor(() => expect(fixture.releaseSiteClear).not.toBeNull());

    // A's forget-all is being written to A's ledger file when B signs in.
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    fixture.heldWrite = {
      path: ledgerPath,
      entered: writing.resolve,
      release: release.promise,
    };
    const forgetting = remove();
    await writing.promise;
    const barriersBeforeSwitch = fixture.barrierRequests;
    signInAs("user-b");
    // No completion signal says the switch has asked for the jar: polled.
    await vi.waitFor(() =>
      expect(fixture.barrierRequests).toBe(barriersBeforeSwitch + 1),
    );
    release.resolve();
    fixture.heldWrite = null;
    // The forget, written, asks for the jar behind the switch.
    await vi.waitFor(() =>
      expect(fixture.barrierRequests).toBe(barriersBeforeSwitch + 2),
    );
    fixture.releaseSiteClear?.();
    await clearing;
    await expect(forgetting).rejects.toThrow("Could not send");
    expect(requests).toEqual([]);
    expect(fixture.hostFrames).toEqual([]);
    await vi.waitFor(() => expect(fixture.account).toBe("user-b"));

    expect(fixture.suppressedUnder).not.toContain("user-b");
    expect(fixture.jarClears).not.toContain(accountPartition("user-b"));

    // Still pending for A, it runs on A's jar once A is current again, and is
    // then written down as done: the last write to the folder removed below.
    const marking = Promise.withResolvers<void>();
    fixture.heldWrite = {
      path: ledgerPath,
      entered: marking.resolve,
      release: Promise.resolve(),
    };
    signInAs("user-a");
    await marking.promise;
    await ledger.flushBrowserForgetLedger();
    expect(fixture.jarClears).toContain(accountPartition("user-a"));
    expect(ledger.browserForgetLedgerPendingClears().forgetAll).toBeNull();
    expect(fixture.suppressedUnder).not.toContain("user-b");
    await rm(ledgerDir, { recursive: true, force: true });
  });

  it("stops following the account onto its own jar once disposed", async () => {
    fixture.authSnapshot = verifiedAs("user-a");
    const { registerBrowserViewIpc } = await import("../browser-view-ipc");
    const bridge = makeBridge();
    registerBrowserViewIpc(bridge as never);

    for (const dispose of bridge.disposeFns) dispose();

    expect(fixture.authListeners).toEqual([]);
  });
});

/** Answers the confirmation the handler has raised, once it has raised one. */
async function raisedConfirmation(): Promise<() => void> {
  await vi.waitFor(() => expect(fixture.releaseConfirmation).not.toBeNull());
  const answer = fixture.releaseConfirmation;
  if (answer === null) throw new Error("No confirmation was raised to answer");
  return answer;
}
