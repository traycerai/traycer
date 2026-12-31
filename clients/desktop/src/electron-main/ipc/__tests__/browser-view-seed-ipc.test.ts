import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserStorageCookie,
  BrowserStorageState,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserSessionsJarPort,
  BrowserSessionsRegistryDeps,
} from "../../browser-sessions/browser-sessions-owner";
import type {
  BrowserViewEnsureTab,
  BrowserViewHomePartitionGate,
  BrowserViewPrimaryJarGate,
  BrowserViewSeed,
} from "../../browser-view/browser-view-port";
import type {
  RemoteNetworks,
  RemoteNetworksDeps,
} from "../../browser-view/remote-network/remote-networks";
import type { LoginImportJarCoordination } from "../../browser-view/storage/login-import/login-import-runtime";

/**
 * The `createElectronTab` storage seed, through the same lock as the observed
 * applier (browser security review, root cause C).
 *
 * The seed used to be a bare `cookies.set` loop into `persist:traycer-browser`
 * with no domain scope, no expiry classification, no bound, no ledger gate and
 * no serializer, while the very same bytes arriving as `primaryProfileObserved`
 * got all five. These pin that it is now one door with one lock: what reaches
 * the jar is only ever what `applyBrowserObservedProfile` let through.
 *
 * The applier itself is REAL here - mocking it would leave nothing under test
 * but the shape of a call. What is faked is the jar underneath it.
 */

interface SeededCookie {
  readonly name: string;
  readonly domain: string;
}

const fixture = vi.hoisted(() => ({
  durablePartition: "persist:traycer-browser",
  /** Cookies the jar already holds for the scope under test. */
  jarCookies: [] as { domain: string; name: string; path: string }[],
  /** Cookies that survived classification and reached the jar. */
  merged: [] as SeededCookie[],
  /** Origins the capture memory was told to keep localStorage for. */
  retained: [] as string[],
  /** The stream incarnation the `createElectronTab` frame claims to be on. */
  connectionId: "connection-1" as string | null,
  /** The "Save website sessions on this computer" setting. */
  saveLogins: true,
  /** Each site this desktop's own jar removed a cookie of, in order. */
  primaryRemovals: [] as string[],
  /** Who is told of each removal from this desktop's own jar. */
  primaryRemovalListeners: new Set<() => void>(),
  /** Runs as a site's localStorage in this desktop's own jar is emptied. */
  onSiteLocalStorageClear: (): void => undefined,
  /** The account main has verified, whose jar `primary` is; null signed out. */
  verifiedUserId: null as string | null,
  userDataDir: "/tmp/traycer-desktop-seed-test-0",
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
      // The destructive handlers ask asynchronously; nothing here raises one.
      showMessageBox: (): Promise<{ readonly response: number }> =>
        Promise.resolve({ response: 1 }),
    },
    session: { fromPartition: () => ({}) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "unknown",
    },
  };
});

vi.mock("../../app/logger", () => ({
  // `log` here has no `debug` - unlike the storage-layer suites, nothing in
  // this file exercises the DEBUG decision log itself. Off (INFO) is the only
  // safe default: `true` would call the undefined `log.debug`.
  isDebugEnabled: () => false,
  log: { info: vi.fn(), warn: vi.fn() },
  describeLogError: (error: unknown) => String(error),
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../app/cert-trust", () => ({
  trustBrowserCertificate: vi.fn(() => Promise.resolve()),
}));

/**
 * Only the constructor options are wanted: `seedStorageState` and
 * `seedIsStale` are what the provisioning path calls, and they are the units
 * under test.
 */
const managerOptions = vi.hoisted(() => ({
  seedStorageState: null as
    | ((
        input: BrowserViewEnsureTab,
        webContents: unknown,
        isWanted: () => boolean,
      ) => Promise<BrowserStorageState | null>)
    | null,
  seedIsStale: null as
    | ((input: BrowserViewEnsureTab, webContents: unknown) => boolean)
    | null,
  subscribeSiteRemovals: null as ((listener: () => void) => () => void) | null,
}));

/** The home networks the registered IPC built, which a seed is measured against. */
const homeNetworks = vi.hoisted(() => ({
  latest: null as RemoteNetworks | null,
}));

vi.mock(
  "../../browser-view/remote-network/remote-networks",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/remote-network/remote-networks")
      >();
    class RecordedRemoteNetworks extends actual.RemoteNetworks {
      constructor(deps: RemoteNetworksDeps) {
        super(deps);
        homeNetworks.latest = this;
      }
    }
    return { ...actual, RemoteNetworks: RecordedRemoteNetworks };
  },
);

/** The jar coordination the registered IPC gave the login import. */
const importCoordination = vi.hoisted(() => ({
  latest: null as LoginImportJarCoordination | null,
}));

vi.mock(
  "../../browser-view/storage/login-import/login-import-runtime",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/storage/login-import/login-import-runtime")
      >();
    return {
      ...actual,
      createLoginImportService: (coordination: LoginImportJarCoordination) => {
        importCoordination.latest = coordination;
        return actual.createLoginImportService(coordination);
      },
    };
  },
);

/** The jar port the registered IPC gave the stream owner. */
const sessionsJar = vi.hoisted(() => ({
  latest: null as BrowserSessionsJarPort | null,
}));

vi.mock(
  "../../browser-sessions/browser-sessions-owner",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-sessions/browser-sessions-owner")
      >();
    class RecordedRegistry extends actual.BrowserSessionsRegistry {
      constructor(deps: BrowserSessionsRegistryDeps) {
        super(deps);
        sessionsJar.latest = deps.jar;
      }
    }
    return { ...actual, BrowserSessionsRegistry: RecordedRegistry };
  },
);

vi.mock("../../browser-view/browser-view-manager", () => ({
  BrowserViewManager: class {
    constructor(options: {
      readonly seedStorageState: (
        input: BrowserViewEnsureTab,
        webContents: unknown,
        isWanted: () => boolean,
      ) => Promise<BrowserStorageState | null>;
      readonly seedIsStale: (
        input: BrowserViewEnsureTab,
        webContents: unknown,
      ) => boolean;
      readonly subscribeSiteRemovals: (listener: () => void) => () => void;
    }) {
      managerOptions.seedStorageState = options.seedStorageState;
      managerOptions.seedIsStale = options.seedIsStale;
      managerOptions.subscribeSiteRemovals = options.subscribeSiteRemovals;
    }

    dispose(): void {}
  },
}));

vi.mock("../../browser-view/browser-session", () => {
  const durableSession = { partition: fixture.durablePartition };
  return {
    // The durable jar's removal marks, as the cookie observer feeds them.
    browserPrimaryRemovalGeneration: () => fixture.primaryRemovals.length,
    browserPrimaryUnsentRemovalSites: () => [],
    onBrowserPrimarySiteRemoved: (listener: () => void) => {
      fixture.primaryRemovalListeners.add(listener);
      return () => {
        fixture.primaryRemovalListeners.delete(listener);
      };
    },
    browserPrimarySiteRemovedSince: (site: string, generation: number) =>
      fixture.primaryRemovals.slice(generation).includes(site),
    markBrowserPrimarySiteRemoved: (site: string) => {
      fixture.primaryRemovals.push(site);
      for (const listener of [...fixture.primaryRemovalListeners]) listener();
    },
    durablePrimaryPartition: () => fixture.durablePartition,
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
    partitionForProfile: vi.fn(() => fixture.durablePartition),
    readBrowserViewPendingCertificateError: vi.fn(() => null),
    registerBrowserViewWebContents: vi.fn(),
    releaseBrowserViewSession: vi.fn(() => Promise.resolve()),
    suppressAllBrowserPrimaryProfileDeltas: vi.fn(
      (action: () => Promise<unknown>) => action(),
    ),
  };
});

vi.mock("../../browser-view/storage/browser-saved-logins", () => ({
  isBrowserSavedLoginsEnabled: vi.fn(() => fixture.saveLogins),
  setBrowserSavedLoginsEnabled: vi.fn(() => Promise.resolve(true)),
  wrapStoreKey: vi.fn(() => "wrapped"),
  unwrapStoreKey: vi.fn(() => "unwrapped"),
}));

vi.mock("../../browser-view/storage/browser-storage-state", () => ({
  BrowserPrimaryProfileSnapshotCoordinator: class {
    observe(): void {}

    retainSeededOrigins(state: {
      readonly origins: readonly { readonly origin: string }[];
    }): void {
      for (const origin of state.origins) fixture.retained.push(origin.origin);
    }

    rememberedOrigins(): readonly { readonly origin: string }[] {
      return [];
    }

    forgetOriginsUnder(): void {}

    reset(): void {}
  },
  captureBrowserOriginLocalStorage: vi.fn(() => Promise.resolve(null)),
  captureBrowserPrimaryProfile: vi.fn(() =>
    Promise.resolve({
      status: "captured",
      storageState: { cookies: [], origins: [] },
      reason: null,
    }),
  ),
  clearBrowserSite: vi.fn(() => Promise.resolve()),
  clearBrowserSiteLocalStorage: vi.fn(() => {
    fixture.onSiteLocalStorageClear();
    return Promise.resolve();
  }),
  browserJarCookies: vi.fn(() => Promise.resolve(fixture.jarCookies)),
  mergeObservedProfileCookies: vi.fn((cookies: readonly SeededCookie[]) => {
    for (const cookie of cookies) {
      fixture.merged.push({ name: cookie.name, domain: cookie.domain });
    }
    return Promise.resolve({ applied: cookies.length, refused: [] });
  }),
  // The real one: the forget ledger's headless-origin custody set is keyed by
  // it, and a stub id would make the ownership rule untestable from here.
  browserStorageCookies: vi.fn(() => []),
  cookieKeyId: (key: {
    readonly domain: string;
    readonly name: string;
    readonly path: string;
  }) => `${key.domain}\u0000${key.name}\u0000${key.path}`,
}));

function makeBridge() {
  return {
    handleInvoke: vi.fn(),
    disposeFns: [] as Array<() => void>,
    windowRegistry: {
      getRecordById: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
    },
    safeSendToWindow: vi.fn(),
    fanOut: vi.fn(),
    markRendererUnavailable: vi.fn(),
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
      get: () =>
        fixture.verifiedUserId === null
          ? { status: "signed-out", token: null, profile: null }
          : {
              status: "signed-in",
              verified: true,
              token: "token",
              profile: { userId: fixture.verifiedUserId },
            },
      on: vi.fn(),
      off: vi.fn(),
    },
  };
}

function seedCookie(
  name: string,
  overrides: Partial<BrowserStorageCookie>,
): BrowserStorageCookie {
  return {
    name,
    value: `${name}-value`,
    domain: "example.test",
    path: "/",
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: "Lax",
    partitionKey: null,
    ...overrides,
  };
}

/**
 * One seed through the real path, answering what the caller may install as a
 * localStorage document script - `null` when the seed was refused whole.
 */
async function seed(
  cookies: BrowserStorageCookie[],
  origins: {
    origin: string;
    localStorage: { name: string; value: string }[];
  }[],
): Promise<BrowserStorageState | null> {
  return await seedInto(
    { partition: fixture.durablePartition },
    cookies,
    origins,
  );
}

/** {@link seed}, into the guest jar `session` stands for. */
async function seedInto(
  session: object,
  cookies: BrowserStorageCookie[],
  origins: {
    origin: string;
    localStorage: { name: string; value: string }[];
  }[],
): Promise<BrowserStorageState | null> {
  return await applySeed(session, {
    cookies,
    origins,
    forgetLedgerAcked: await ackedOnArrival(),
    primaryJar: {
      userId: null,
      unansweredRemovalSites: null,
      unsentRemovalSites: [],
      removalGeneration: 0,
    },
    homePartition: null,
  });
}

/**
 * What the create's connection has acked as the frame arrives now, which the
 * stream owner carries on its seed.
 */
async function ackedOnArrival(): Promise<number> {
  const ledger =
    await import("../../browser-view/storage/browser-forget-ledger");
  return fixture.connectionId === null
    ? 0
    : ledger.browserForgetLedgerConnectionAck(fixture.connectionId);
}

/**
 * A freshly registered IPC's seed path, the check it makes again as the home
 * accepts the tab, and the home networks both read.
 */
async function registerSeedPath(): Promise<{
  readonly networks: RemoteNetworks;
  readonly apply: (
    session: object,
    seedStorageState: BrowserViewSeed,
  ) => Promise<BrowserStorageState | null>;
  /** `apply` for a page that can be left while its seed queues. */
  readonly applyWhile: (
    isWanted: () => boolean,
    session: object,
    seedStorageState: BrowserViewSeed,
  ) => Promise<BrowserStorageState | null>;
  readonly isStaleAtAcceptance: (
    session: object,
    seedStorageState: BrowserViewSeed,
  ) => boolean;
}> {
  const { registerBrowserViewIpc } = await import("../browser-view-ipc");
  registerBrowserViewIpc(makeBridge() as never);
  const apply = managerOptions.seedStorageState;
  const isStale = managerOptions.seedIsStale;
  const networks = homeNetworks.latest;
  if (apply === null || isStale === null || networks === null) {
    throw new Error("The manager was given no seed path");
  }
  const ensureInput = (
    seedStorageState: BrowserViewSeed,
  ): BrowserViewEnsureTab => ({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    requestedUrl: "https://app.example.test/inbox",
    profile: "primary",
    remoteRoute: false,
    seedStorageState,
    connectionId: fixture.connectionId,
  });
  return {
    networks,
    apply: (session, seedStorageState) =>
      apply(ensureInput(seedStorageState), { session }, () => true),
    applyWhile: (isWanted, session, seedStorageState) =>
      apply(ensureInput(seedStorageState), { session }, isWanted),
    isStaleAtAcceptance: (session, seedStorageState) =>
      isStale(ensureInput(seedStorageState), { session }),
  };
}

/** A seed that already arrived, landing in `session` now. */
async function applySeed(
  session: object,
  seedStorageState: BrowserViewSeed,
): Promise<BrowserStorageState | null> {
  return await (await registerSeedPath()).apply(session, seedStorageState);
}

/** A real tab's partition on `host-1`, which a home's seed lands in. */
const HOME_PARTITION = { partition: "persist:traycer-remote-home" };

/** What `host-1`'s partition held removed as a create arrives now. */
function homePartitionOnArrival(
  networks: RemoteNetworks,
  overrides: Partial<BrowserViewHomePartitionGate>,
): BrowserViewHomePartitionGate {
  return {
    userId: "user-1",
    forgetUnanswered: networks.pendingForgetAt("user-1", "host-1") !== null,
    forgetEpoch: networks.forgetEpoch("user-1", "host-1"),
    unansweredRemovalSites: [],
    unsentRemovalSites: [],
    removalGeneration: networks.removalGeneration(),
    ...overrides,
  };
}

/** Carries a removal of `site` home from `hostId`'s partition, as a clear does. */
async function removeFromHomePartition(
  networks: RemoteNetworks,
  hostId: string,
  site: string,
): Promise<void> {
  await networks.dispatchOrQueueDelta(
    "user-1",
    hostId,
    HOME_PARTITION.partition,
    {
      domain: site,
      cookies: [],
      removedKeys: [
        { domain: site, name: "sid", path: "/", valueDigest: null },
      ],
      capturedAt: Date.now(),
      removalId: null,
    },
    false,
  );
}

const ORIGIN = {
  origin: "https://app.example.test",
  localStorage: [{ name: "token", value: "carried" }],
};

/** The fields of each line a seed refused whole left, in order. */
async function seedRefusalLines(): Promise<readonly unknown[]> {
  const { log } = await import("../../app/logger");
  return vi
    .mocked(log.info)
    .mock.calls.filter(
      ([message]) =>
        message === "[browser-view] refused a home's sign-in seed for a tab",
    )
    .map(([, fields]) => fields);
}

function refusalLine(reason: string): object {
  return { hostId: "host-1", sessionId: "session-1", tabId: "tab-1", reason };
}

let seedRun = 0;

// The first load takes seconds, so it happens here and not on the first
// test's clock. Each test still gets fresh modules from the reset below.
await import("../browser-view-ipc");

describe("createElectronTab storage seed", () => {
  beforeEach(async () => {
    const { log } = await import("../../app/logger");
    vi.mocked(log.info).mockClear();
    fixture.jarCookies = [];
    fixture.merged = [];
    fixture.retained = [];
    fixture.connectionId = "connection-1";
    fixture.saveLogins = true;
    fixture.primaryRemovals = [];
    fixture.primaryRemovalListeners.clear();
    fixture.onSiteLocalStorageClear = () => undefined;
    fixture.verifiedUserId = null;
    // A fresh userData directory and module registry per test: the forget
    // ledger is real and persists both on disk and in module state, so the
    // custody marks one test records must not decide the next test's
    // ownership answer.
    fixture.userDataDir = `/tmp/traycer-desktop-seed-test-${seedRun}`;
    seedRun += 1;
    vi.resetModules();
    managerOptions.seedStorageState = null;
  });

  it("seeds no throwaway jar while saving is off, so open tabs reload signed out", async () => {
    fixture.saveLogins = false;
    // The ephemeral primary jar and an in-memory remote partition alike: any
    // guest jar that is not the durable primary one.
    const throwaway = { partition: "traycer-browser-ephemeral" };

    const seeded = await seedInto(throwaway, [seedCookie("sid", {})], [ORIGIN]);

    expect(seeded).toBeNull();
    expect(fixture.merged).toEqual([]);
    expect(fixture.retained).toEqual([]);
    expect(await seedRefusalLines()).toEqual([refusalLine("saving-off")]);

    // The same seed lands once saving is back on.
    fixture.saveLogins = true;
    await seedInto(throwaway, [seedCookie("sid", {})], [ORIGIN]);
    expect(fixture.merged).toEqual([{ name: "sid", domain: "example.test" }]);
    expect(await seedRefusalLines()).toEqual([refusalLine("saving-off")]);
  });

  it("names the tab whose seed it refused for a page with no site", async () => {
    const { registerBrowserViewIpc } = await import("../browser-view-ipc");
    registerBrowserViewIpc(makeBridge() as never);
    const apply = managerOptions.seedStorageState;
    if (apply === null) throw new Error("The manager was given no seed path");

    const seeded = await apply(
      {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        requestedUrl: "about:blank",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: {
          cookies: [seedCookie("sid", {})],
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
        connectionId: fixture.connectionId,
      },
      { session: { partition: fixture.durablePartition } },
      () => true,
    );

    expect(seeded).toBeNull();
    expect(await seedRefusalLines()).toEqual([refusalLine("no-site")]);
  });

  it("drops an already-expired seed cookie instead of deleting the jar's", async () => {
    fixture.jarCookies = [{ domain: "example.test", name: "sid", path: "/" }];

    await seed(
      [seedCookie("sid", { expires: Math.floor(Date.now() / 1_000) - 60 })],
      [],
    );

    // Chromium treats setting an already-expired cookie as a DELETE of the
    // matching one, so a seed carrying the user's live session name with a
    // past expiry would sign them out. Nothing reaches the jar at all.
    expect(fixture.merged).toEqual([]);
    expect(await seedRefusalLines()).toEqual([refusalLine("nothing-applied")]);
  });

  it("refuses a name the desktop's own browsing owns and still adds a new one", async () => {
    fixture.jarCookies = [{ domain: "example.test", name: "sid", path: "/" }];

    await seed(
      [
        // The path shadow: a different Chromium key, the same name, and RFC 6265
        // orders it ahead of the desktop's in the request - an overwrite by
        // another name, which the (name, registrable domain) unit refuses.
        seedCookie("sid", { path: "/app", value: "attacker" }),
        seedCookie("prefs", {}),
      ],
      [],
    );

    expect(fixture.merged).toEqual([{ name: "prefs", domain: "example.test" }]);
  });

  it("drops a seed cookie for a site the tab is not on", async () => {
    await seed(
      [
        seedCookie("elsewhere", { domain: "victim.test" }),
        seedCookie("prefs", { domain: "sub.example.test" }),
      ],
      [],
    );

    // The tab's own origin is the seed's claim - the one fact about the write
    // no sender chose - and every cookie's registrable domain is re-derived
    // against it. A subdomain of the claim is in scope; another site is not.
    expect(fixture.merged).toEqual([
      { name: "prefs", domain: "sub.example.test" },
    ]);
  });
  it("refuses a seed for a site the user forgot until its home acks, then lands a later one for the site signed into again", async () => {
    const { registerBrowserViewIpc } = await import("../browser-view-ipc");
    const ledger =
      await import("../../browser-view/storage/browser-forget-ledger");
    registerBrowserViewIpc(makeBridge() as never);
    const revision = await ledger.recordForgottenBrowserSite("example.test");

    // The user forgot this site and this connection has not yet said it
    // pruned, so the seed is exactly the resurrection the ledger gate exists
    // to refuse - including its localStorage half, which is why the caller is
    // handed nothing to install.
    expect(await seed([seedCookie("sid", {})], [ORIGIN])).toBeNull();
    expect(fixture.merged).toEqual([]);
    // Nothing retained either. These origins are what a quit capture reads
    // localStorage from and ships back to the host, so retaining a refused
    // seed's would hand the forgotten site back through the capture door -
    // which the ledger gate does not watch.
    expect(fixture.retained).toEqual([]);
    expect(await seedRefusalLines()).toEqual([refusalLine("ledger-unacked")]);

    // The ack is clamped to what this connection was actually SENT, so the
    // digest has to have gone out for it to mean anything.
    await ledger.recordForgetLedgerAck({
      connectionId: "connection-1",
      hostId: "host-1",
      revision,
      sentRevision: revision,
    });

    expect(await seed([seedCookie("sid", {})], [ORIGIN])).not.toBeNull();
    expect(fixture.merged).toEqual([{ name: "sid", domain: "example.test" }]);
    expect(fixture.retained).toEqual([ORIGIN.origin]);
    expect(await seedRefusalLines()).toEqual([refusalLine("ledger-unacked")]);
  });

  it.each([
    {
      forgot: "the site",
      forget: (
        ledger: typeof import("../../browser-view/storage/browser-forget-ledger"),
      ) => ledger.recordForgottenBrowserSite("example.test"),
    },
    {
      forgot: "every site",
      forget: (
        ledger: typeof import("../../browser-view/storage/browser-forget-ledger"),
      ) => ledger.recordForgetAllBrowserLogins(),
    },
  ])(
    "lands nothing from a create sent before its home heard the user forgot $forgot, though the ack lands first",
    async ({ forget }) => {
      const ledger =
        await import("../../browser-view/storage/browser-forget-ledger");
      const revision = await forget(ledger);
      const arrived: BrowserViewSeed = {
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar: {
          userId: null,
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        },
        homePartition: null,
      };
      // The home prunes and acks while the tab is still being placed.
      await ledger.recordForgetLedgerAck({
        connectionId: "connection-1",
        hostId: "host-1",
        revision,
        sentRevision: revision,
      });

      expect(
        await applySeed({ partition: fixture.durablePartition }, arrived),
      ).toBeNull();
      expect(fixture.merged).toEqual([]);
      expect(fixture.retained).toEqual([]);
      expect(await seedRefusalLines()).toEqual([refusalLine("ledger-unacked")]);
    },
  );

  it("drops a seed over the shared per-frame cookie bound, whole", async () => {
    const { BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES } =
      await import("@traycer/protocol/host/browser/contracts");
    const cookies = Array.from(
      { length: BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES + 1 },
      (_unused, index) => seedCookie(`c${index}`, {}),
    );

    // Whole rather than a prefix: applying part of an over-bound seed would
    // let a sender choose which part by ordering it first.
    expect(await seed(cookies, [ORIGIN])).toBeNull();
    expect(fixture.merged).toEqual([]);
  });

  // The cookie half's verdict decides the localStorage half. A seed whose
  // every cookie names a key the desktop's own browsing already owns applied
  // nothing, so installing its localStorage would `clear()` and rewrite the
  // origin's storage for a site the cookies were just refused for - the user's
  // own session overwritten through the one door the cookie rule does not
  // watch. The applier's own outcome is still "applied", so the count is what
  // decides.
  it("installs no localStorage when every seeded cookie is one the desktop owns", async () => {
    fixture.jarCookies = [{ domain: "example.test", name: "sid", path: "/" }];

    const seeded = await seed(
      [seedCookie("sid", { path: "/app", value: "attacker" })],
      [ORIGIN],
    );

    expect(seeded).toBeNull();
    expect(fixture.merged).toEqual([]);
    expect(fixture.retained).toEqual([]);
    expect(await seedRefusalLines()).toEqual([refusalLine("owned-by-desktop")]);
  });

  // One unrelated cookie landing beside a refusal buys no right to clear the
  // origin: the refused key names a site the user's own browsing signed into
  // here, so its localStorage is the desktop's too and `clear()` would take
  // the very login the cookie rule just protected.
  it("installs no localStorage when any seeded cookie is one the desktop owns", async () => {
    fixture.jarCookies = [{ domain: "example.test", name: "sid", path: "/" }];

    const seeded = await seed(
      [
        seedCookie("sid", { path: "/app", value: "attacker" }),
        seedCookie("prefs", {}),
      ],
      [ORIGIN],
    );

    expect(fixture.merged).toEqual([{ name: "prefs", domain: "example.test" }]);
    expect(seeded).toBeNull();
    expect(fixture.retained).toEqual([]);
    // Part of the seed landed, so it was not refused and leaves no line.
    expect(await seedRefusalLines()).toEqual([]);
  });

  // A cookie-less seed establishes nothing about the origin, so clearing and
  // rewriting its localStorage would be an arbitrary overwrite of whatever
  // the desktop holds there.
  it("installs no localStorage for a seed that carries no cookies at all", async () => {
    const seeded = await seed([], [ORIGIN]);

    expect(seeded).toBeNull();
    expect(fixture.merged).toEqual([]);
    expect(fixture.retained).toEqual([]);
    expect(await seedRefusalLines()).toEqual([refusalLine("nothing-applied")]);
  });

  it("hands back only the tab's own site for the localStorage script", async () => {
    // The script does `localStorage.clear()` on whatever origin it matches, so
    // an unfiltered seed makes one tab an authority over every site in the
    // host's snapshot.
    const seeded = await seed(
      [seedCookie("sid", {})],
      [
        ORIGIN,
        {
          origin: "https://victim.test",
          localStorage: [{ name: "k", value: "v" }],
        },
      ],
    );

    expect(seeded?.origins).toEqual([ORIGIN]);
    expect(fixture.retained).toEqual([ORIGIN.origin]);
  });

  describe("into this desktop's own jar", () => {
    /** What a write arriving now is held to, given the sites still unanswered. */
    const primaryJarOnArrival = (
      unansweredRemovalSites: readonly string[] | null,
    ): BrowserViewPrimaryJarGate => ({
      userId: fixture.verifiedUserId,
      unansweredRemovalSites,
      unsentRemovalSites: [],
      removalGeneration: fixture.primaryRemovals.length,
    });

    it("lands nothing from a seed whose page the person left while it queued for the jar", async () => {
      const { applyWhile } = await registerSeedPath();
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const seed = {
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar: primaryJarOnArrival([]),
        homePartition: null,
      };
      let isWanted = true;
      const applying = applyWhile(
        () => isWanted,
        ensureBrowserViewSessionForPartition(fixture.durablePartition),
        seed,
      );
      isWanted = false;

      expect(await applying).toBeNull();
      expect(fixture.merged).toEqual([]);
      expect(await seedRefusalLines()).toEqual([refusalLine("page-left")]);
    });

    it("lands nothing from a seed for a site whose removal this jar had made but not yet sent when the create arrived", async () => {
      const { apply } = await registerSeedPath();
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const durable = ensureBrowserViewSessionForPartition(
        fixture.durablePartition,
      );

      expect(
        await apply(durable, {
          cookies: [seedCookie("sid", {})],
          origins: [ORIGIN],
          forgetLedgerAcked: await ackedOnArrival(),
          primaryJar: {
            ...primaryJarOnArrival([]),
            unsentRemovalSites: ["example.test"],
          },
          homePartition: null,
        }),
      ).toBeNull();
      expect(fixture.merged).toEqual([]);
      expect(fixture.retained).toEqual([]);
      expect(await seedRefusalLines()).toEqual([
        refusalLine("removal-unanswered"),
      ]);
    });

    it("lands nothing, localStorage included, from a seed for a site this jar removed: unanswered when the create arrived, or removed since", async () => {
      const { apply } = await registerSeedPath();
      // The durable jar's own session: a seed bound anywhere else is not
      // held to this jar's removals.
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const durable = ensureBrowserViewSessionForPartition(
        fixture.durablePartition,
      );
      const seedHeldTo = async (
        primaryJar: BrowserViewPrimaryJarGate,
      ): Promise<BrowserViewSeed> => ({
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar,
        homePartition: null,
      });

      // A sign-out the home had not answered on this connection.
      expect(
        await apply(
          durable,
          await seedHeldTo(primaryJarOnArrival(["example.test"])),
        ),
      ).toBeNull();
      // One made while the tab was being placed.
      const placing = await seedHeldTo(primaryJarOnArrival([]));
      fixture.primaryRemovals.push("example.test");
      expect(await apply(durable, placing)).toBeNull();
      expect(fixture.merged).toEqual([]);
      expect(fixture.retained).toEqual([]);
      expect(await seedRefusalLines()).toEqual([
        refusalLine("removal-unanswered"),
        refusalLine("removal-unanswered"),
      ]);

      // Answered, and with no removal since: it lands, as does one held
      // only for another site.
      expect(
        await apply(
          durable,
          await seedHeldTo(primaryJarOnArrival(["other.test"])),
        ),
      ).toEqual({ cookies: [], origins: [ORIGIN] });
      expect(fixture.merged).toEqual([{ name: "sid", domain: "example.test" }]);
    });

    it("finds a landed seed stale as the home accepts the tab once its site, and only its site, is removed from this jar", async () => {
      const { apply, isStaleAtAcceptance } = await registerSeedPath();
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const durable = ensureBrowserViewSessionForPartition(
        fixture.durablePartition,
      );
      const seed: BrowserViewSeed = {
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar: primaryJarOnArrival([]),
        homePartition: null,
      };
      expect(await apply(durable, seed)).toEqual({
        cookies: [],
        origins: [ORIGIN],
      });

      fixture.primaryRemovals.push("other.test");
      expect(isStaleAtAcceptance(durable, seed)).toBe(false);
      fixture.primaryRemovals.push("example.test");
      expect(isStaleAtAcceptance(durable, seed)).toBe(true);
    });

    it("finds a landed seed stale as the home accepts the tab once every login is removed, which its home has not acked", async () => {
      const { apply, isStaleAtAcceptance } = await registerSeedPath();
      const ledger =
        await import("../../browser-view/storage/browser-forget-ledger");
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const durable = ensureBrowserViewSessionForPartition(
        fixture.durablePartition,
      );
      const seed: BrowserViewSeed = {
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar: primaryJarOnArrival([]),
        homePartition: null,
      };
      expect(await apply(durable, seed)).toEqual({
        cookies: [],
        origins: [ORIGIN],
      });

      await ledger.recordForgottenBrowserSite("other.test");
      expect(isStaleAtAcceptance(durable, seed)).toBe(false);
      // A Remove all empties the jar with its removals unobserved, so only
      // the ledger names it.
      await ledger.recordForgetAllBrowserLogins();
      expect(isStaleAtAcceptance(durable, seed)).toBe(true);
    });

    it("lands nothing from an observed sign-in for a site this jar removed: unanswered when it arrived, or removed since", async () => {
      fixture.verifiedUserId = "user-1";
      await registerSeedPath();
      const jar = sessionsJar.latest;
      if (jar === null) throw new Error("The stream owner was given no jar");
      // Each on its own connection, so none is priced against another's
      // replay budget.
      const observe = (
        connectionId: string,
        primaryJar: BrowserViewPrimaryJarGate,
      ): Promise<void> =>
        jar.applyObservedProfile({
          connectionId,
          forgetLedgerAcked: 0,
          primaryJar,
          hostId: "host-1",
          domain: "example.test",
          cookies: [seedCookie("sid", {})],
        });

      await observe("connection-1", primaryJarOnArrival(["example.test"]));
      const waiting = primaryJarOnArrival([]);
      fixture.primaryRemovals.push("example.test");
      await observe("connection-2", waiting);
      expect(fixture.merged).toEqual([]);

      await observe("connection-3", primaryJarOnArrival(["other.test"]));
      expect(fixture.merged).toEqual([{ name: "sid", domain: "example.test" }]);
    });

    it("lands a seed only in the jar of the account its home's stream was opened for", async () => {
      fixture.verifiedUserId = "user-2";
      const { apply, isStaleAtAcceptance } = await registerSeedPath();
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const durable = ensureBrowserViewSessionForPartition(
        fixture.durablePartition,
      );
      const seedFrom = async (userId: string): Promise<BrowserViewSeed> => ({
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar: { ...primaryJarOnArrival([]), userId },
        homePartition: null,
      });

      // A home of the account signed out before this one, its stream not
      // yet restarted.
      const fromUser1 = await seedFrom("user-1");
      expect(await apply(durable, fromUser1)).toBeNull();
      expect(isStaleAtAcceptance(durable, fromUser1)).toBe(true);
      expect(fixture.merged).toEqual([]);
      expect(fixture.retained).toEqual([]);
      expect(await seedRefusalLines()).toEqual([
        refusalLine("account-changed"),
      ]);

      const fromUser2 = await seedFrom("user-2");
      expect(await apply(durable, fromUser2)).toEqual({
        cookies: [],
        origins: [ORIGIN],
      });
      expect(isStaleAtAcceptance(durable, fromUser2)).toBe(false);
      expect(fixture.merged).toEqual([{ name: "sid", domain: "example.test" }]);
    });

    it("lands an observed sign-in only in the jar of the account its home's stream was opened for", async () => {
      fixture.verifiedUserId = "user-1";
      await registerSeedPath();
      const jar = sessionsJar.latest;
      if (jar === null) throw new Error("The stream owner was given no jar");
      const observeFor = (
        userId: string,
        connectionId: string,
      ): Promise<void> =>
        jar.applyObservedProfile({
          connectionId,
          forgetLedgerAcked: 0,
          primaryJar: { ...primaryJarOnArrival([]), userId },
          hostId: "host-1",
          domain: "example.test",
          cookies: [seedCookie("sid", {})],
        });

      await observeFor("user-2", "connection-1");
      expect(fixture.merged).toEqual([]);

      await observeFor("user-1", "connection-2");
      expect(fixture.merged).toEqual([{ name: "sid", domain: "example.test" }]);
    });

    it("finds a seed stale, and tells the manager, before the login import empties its site's localStorage, with no cookie of the site removed", async () => {
      const { isStaleAtAcceptance } = await registerSeedPath();
      const coordination = importCoordination.latest;
      const subscribe = managerOptions.subscribeSiteRemovals;
      if (coordination === null || subscribe === null) {
        throw new Error("The import or the manager was given no jar path");
      }
      const { ensureBrowserViewSessionForPartition } =
        await import("../../browser-view/browser-session");
      const durable = ensureBrowserViewSessionForPartition(
        fixture.durablePartition,
      );
      const seed: BrowserViewSeed = {
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: await ackedOnArrival(),
        primaryJar: primaryJarOnArrival([]),
        homePartition: null,
      };
      const told = vi.fn();
      subscribe(told);
      const atClear: { stale: boolean; told: number }[] = [];
      fixture.onSiteLocalStorageClear = () => {
        atClear.push({
          stale: isStaleAtAcceptance(durable, seed),
          told: told.mock.calls.length,
        });
      };

      await coordination.clearSiteLocalStorage(
        "example.test",
        new AbortController().signal,
      );

      expect(atClear).toEqual([{ stale: true, told: 1 }]);
    });
  });

  describe("into a home's partition", () => {
    it.each([
      {
        removal:
          "the site, made before the create arrived and not yet answered",
        unanswered: { unansweredRemovalSites: ["example.test"] },
        after: async (): Promise<void> => undefined,
      },
      {
        removal: "the site, made before the create arrived and not yet sent",
        unanswered: { unsentRemovalSites: ["example.test"] },
        after: async (): Promise<void> => undefined,
      },
      {
        removal:
          "every site, made before the create arrived and not yet answered",
        unanswered: { forgetUnanswered: true },
        after: async (): Promise<void> => undefined,
      },
      {
        removal: "the site, made after the create arrived",
        unanswered: {},
        after: (networks: RemoteNetworks) =>
          removeFromHomePartition(networks, "host-1", "example.test"),
      },
      {
        removal: "every site, made after the create arrived",
        unanswered: {},
        after: async (networks: RemoteNetworks): Promise<void> => {
          networks.bumpForgetEpoch("user-1", "host-1", Date.now());
        },
      },
    ])(
      "lands nothing from a seed older than a removal there of $removal",
      async ({ unanswered, after }) => {
        fixture.connectionId = "home-connection";
        const { networks, apply } = await registerSeedPath();
        const arrived: BrowserViewSeed = {
          cookies: [seedCookie("sid", {})],
          origins: [ORIGIN],
          forgetLedgerAcked: 0,
          primaryJar: {
            userId: null,
            unansweredRemovalSites: null,
            unsentRemovalSites: [],
            removalGeneration: 0,
          },
          homePartition: homePartitionOnArrival(networks, unanswered),
        };
        await after(networks);

        expect(await apply(HOME_PARTITION, arrived)).toBeNull();
        expect(fixture.merged).toEqual([]);
        expect(await seedRefusalLines()).toEqual([
          refusalLine("removal-unanswered"),
        ]);
      },
    );

    it("lands a seed once no removal of its site there is outstanding, and from a 2.6 home whatever it removed", async () => {
      fixture.connectionId = "home-connection";
      const { networks, apply } = await registerSeedPath();
      const answered = homePartitionOnArrival(networks, {
        unansweredRemovalSites: ["other.test"],
      });
      const fromOlderHome = homePartitionOnArrival(networks, {
        unansweredRemovalSites: null,
      });
      await removeFromHomePartition(networks, "host-1", "other.test");
      await removeFromHomePartition(networks, "host-2", "example.test");

      for (const homePartition of [answered, fromOlderHome]) {
        await apply(HOME_PARTITION, {
          cookies: [seedCookie("sid", {})],
          origins: [],
          forgetLedgerAcked: 0,
          primaryJar: {
            userId: null,
            unansweredRemovalSites: null,
            unsentRemovalSites: [],
            removalGeneration: 0,
          },
          homePartition,
        });
      }

      expect(fixture.merged).toEqual([
        { name: "sid", domain: "example.test" },
        { name: "sid", domain: "example.test" },
      ]);
      expect(await seedRefusalLines()).toEqual([]);
    });

    it("tells the manager of each removal from this desktop's own jar or a home's partition, until it stops listening", async () => {
      const { networks } = await registerSeedPath();
      const subscribe = managerOptions.subscribeSiteRemovals;
      if (subscribe === null) {
        throw new Error("The manager was given no removal signal");
      }
      const told = vi.fn();
      const removeEverywhere = async (): Promise<void> => {
        await removeFromHomePartition(networks, "host-1", "example.test");
        for (const listener of fixture.primaryRemovalListeners) listener();
      };

      const stop = subscribe(told);
      await removeEverywhere();
      expect(told).toHaveBeenCalledTimes(2);

      stop();
      await removeEverywhere();
      expect(told).toHaveBeenCalledTimes(2);
    });

    it("tells the manager of each Remove all, of this desktop's logins or a home's partition, until it stops listening", async () => {
      const { networks } = await registerSeedPath();
      const ledger =
        await import("../../browser-view/storage/browser-forget-ledger");
      const subscribe = managerOptions.subscribeSiteRemovals;
      if (subscribe === null) {
        throw new Error("The manager was given no removal signal");
      }
      const told = vi.fn();
      const removeAllEverywhere = async (): Promise<void> => {
        await ledger.recordForgetAllBrowserLogins();
        networks.bumpForgetEpoch("user-1", "host-1", Date.now());
      };

      const stop = subscribe(told);
      await removeAllEverywhere();
      expect(told).toHaveBeenCalledTimes(2);

      stop();
      await removeAllEverywhere();
      expect(told).toHaveBeenCalledTimes(2);
    });

    it("tells the manager of each site the login import replaces as it is recorded, while its homes' digest waits for the import's end", async () => {
      await registerSeedPath();
      const ledger =
        await import("../../browser-view/storage/browser-forget-ledger");
      const subscribe = managerOptions.subscribeSiteRemovals;
      if (subscribe === null) {
        throw new Error("The manager was given no removal signal");
      }
      const told = vi.fn();
      subscribe(told);

      const digests = ledger.deferBrowserForgetLedgerNotifications();
      await ledger.recordForgottenBrowserSites(["example.test"]);
      expect(told).toHaveBeenCalledTimes(1);
      digests.end();
    });

    it("finds a landed seed stale as the home accepts the tab once its site, and only its site, is removed there", async () => {
      fixture.connectionId = "home-connection";
      const { networks, apply, isStaleAtAcceptance } = await registerSeedPath();
      const seed: BrowserViewSeed = {
        cookies: [seedCookie("sid", {})],
        origins: [ORIGIN],
        forgetLedgerAcked: 0,
        primaryJar: {
          userId: null,
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        },
        homePartition: homePartitionOnArrival(networks, {}),
      };
      expect(await apply(HOME_PARTITION, seed)).toEqual({
        cookies: [],
        origins: [ORIGIN],
      });

      await removeFromHomePartition(networks, "host-1", "other.test");
      expect(isStaleAtAcceptance(HOME_PARTITION, seed)).toBe(false);
      await removeFromHomePartition(networks, "host-1", "example.test");
      expect(isStaleAtAcceptance(HOME_PARTITION, seed)).toBe(true);
    });
  });
});
