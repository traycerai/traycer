import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runInThisContext } from "node:vm";
import type { Certificate, CertificatePrincipal, Cookie } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserSessionCertificateErrorChange,
  BrowserSessionDownloadChange,
  BrowserSessionProfileRequest,
} from "../browser-session";

type BrowserPermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (permissionGranted: boolean) => void,
  details: unknown,
) => void;
type BrowserPermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin: string,
  details: unknown,
) => boolean;
type BrowserDisplayMediaRequestHandler = (
  request: unknown,
  callback: (streams: object) => void,
) => void;
type FakeCookieChangeListener = (
  event: unknown,
  cookie: Cookie,
  cause: string,
  removed: boolean,
) => void;
type BrowserDownloadListener = (
  event: unknown,
  item: FakeDownloadItem,
  webContents: FakeDownloadWebContents,
) => void;
type BeforeSendHeadersListener = (
  details: {
    readonly url: string;
    readonly method: string;
    readonly requestHeaders: Record<string, string>;
  },
  callback: (response: {
    readonly requestHeaders?: Record<string, string>;
  }) => void,
) => void;

type PasskeyListener = (
  event: unknown,
  details: {
    readonly relyingPartyId: string;
    readonly accounts: readonly {
      readonly credentialId: string;
      readonly name?: string;
      readonly displayName?: string;
    }[];
    readonly frame: object | null;
  },
  callback: (credentialId: string | null | undefined) => void,
) => void;

const KNOWN_FRAME = { known: true };
const electronState = vi.hoisted(() => {
  const state = {
    browserSession: null as FakePolicySession | null,
    defaultSession: null as FakePolicySession | null,
    downloadsDirectory: "",
    messageBoxResult: 1,
    messageBoxCalls: 0,
    /** Scripts main ran in a page's frame, by `processId:routingId`. */
    frameScripts: [] as Array<{
      readonly frame: string;
      readonly script: string;
    }>,
    fromPartitionCalls: [] as Array<{
      readonly partition: string;
      readonly options: { readonly cache: boolean };
    }>,
    /**
     * One session per partition, made by `makeSession`, for the suites about
     * WHICH jar a guest gets. Null: every partition answers `browserSession`.
     */
    byPartition: null as Map<string, FakePolicySession> | null,
    makeSession: (): FakePolicySession => {
      throw new Error("makeSession fake missing");
    },
  };
  return state;
});

vi.mock("electron", () => ({
  webFrameMain: {
    fromId: (processId: number, routingId: number) => ({
      executeJavaScript: (script: string): Promise<unknown> => {
        const frame = `${processId}:${routingId}`;
        electronState.frameScripts.push({ frame, script });
        return Promise.reject(new Error("the frame is gone"));
      },
    }),
  },
  webContents: {
    fromFrame: (frame: object) =>
      frame === KNOWN_FRAME ? { id: 42 } : undefined,
  },
  app: {
    getPath: (key: string): string =>
      key === "downloads"
        ? electronState.downloadsDirectory
        : "/tmp/traycer-desktop-test",
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "unknown",
  },
  dialog: {
    showMessageBox: async () => {
      electronState.messageBoxCalls += 1;
      return { response: electronState.messageBoxResult };
    },
  },
  session: {
    get defaultSession(): FakePolicySession | null {
      return electronState.defaultSession;
    },
    fromPartition: (
      partition: string,
      options: { readonly cache: boolean },
    ): FakePolicySession => {
      electronState.fromPartitionCalls.push({ partition, options });
      const byPartition = electronState.byPartition;
      if (byPartition !== null) {
        const made = byPartition.get(partition) ?? electronState.makeSession();
        byPartition.set(partition, made);
        return made;
      }
      const browserSession = electronState.browserSession;
      if (browserSession === null) {
        throw new Error("browser session fake missing");
      }
      return browserSession;
    },
  },
}));

vi.mock("../../app/logger", () => ({
  isDebugEnabled: () => false,
  log: {
    info: vi.fn(),
    warn: vi.fn(),
  },
  describeLogError: (error: unknown): string => String(error),
}));

class FakePolicySession {
  permissionRequestHandler: BrowserPermissionRequestHandler | null = null;
  permissionCheckHandler: BrowserPermissionCheckHandler | null = null;
  devicePermissionHandler: ((details: unknown) => boolean) | null = null;
  usbProtectedClassesHandler: ((details: unknown) => unknown[]) | null = null;
  bluetoothPairingHandler:
    | ((
        details: unknown,
        callback: (response: { readonly confirmed: boolean }) => void,
      ) => void)
    | null = null;
  displayMediaRequestHandler: BrowserDisplayMediaRequestHandler | null = null;
  readonly downloadListeners: BrowserDownloadListener[] = [];
  beforeRequestListener:
    | ((
        details: { readonly url: string; readonly webContentsId?: number },
        callback: (response: { readonly cancel?: boolean }) => void,
      ) => void)
    | null = null;
  beforeSendHeadersListener: BeforeSendHeadersListener | null = null;
  readonly webRequest = {
    onBeforeRequest: (
      listener: (
        details: { readonly url: string; readonly webContentsId?: number },
        callback: (response: { readonly cancel?: boolean }) => void,
      ) => void,
    ): void => {
      this.beforeRequestListener = listener;
    },
    onBeforeSendHeaders: (listener: BeforeSendHeadersListener): void => {
      this.beforeSendHeadersListener = listener;
    },
  };

  /**
   * The `Session["cookies"]` slice the primary-profile delta observer
   * subscribes to. An empty jar that never fires: these suites are about
   * session policy, not deltas - the observer only has to find the seam.
   */
  readonly cookies = {
    get: (_filter: { readonly domain: string }): Promise<Cookie[]> =>
      Promise.resolve([]),
    on: (_event: "changed", _listener: FakeCookieChangeListener): void => {},
    off: (_event: "changed", _listener: FakeCookieChangeListener): void => {},
  };

  setPermissionRequestHandler(
    handler: BrowserPermissionRequestHandler | null,
  ): void {
    this.permissionRequestHandler = handler;
  }

  setPermissionCheckHandler(
    handler: BrowserPermissionCheckHandler | null,
  ): void {
    this.permissionCheckHandler = handler;
  }

  setDevicePermissionHandler(
    handler: ((details: unknown) => boolean) | null,
  ): void {
    this.devicePermissionHandler = handler;
  }

  setUSBProtectedClassesHandler(
    handler: ((details: unknown) => unknown[]) | null,
  ): void {
    this.usbProtectedClassesHandler = handler;
  }

  readonly preloadScripts: {
    readonly type: "frame" | "service-worker";
    readonly filePath: string;
  }[] = [];

  registerPreloadScript(script: {
    readonly type: "frame" | "service-worker";
    readonly filePath: string;
  }): string {
    this.preloadScripts.push(script);
    return "preload";
  }

  setBluetoothPairingHandler(
    handler:
      | ((
          details: unknown,
          callback: (response: { readonly confirmed: boolean }) => void,
        ) => void)
      | null,
  ): void {
    this.bluetoothPairingHandler = handler;
  }

  setDisplayMediaRequestHandler(
    handler: BrowserDisplayMediaRequestHandler | null,
  ): void {
    this.displayMediaRequestHandler = handler;
  }

  passkeyListener: PasskeyListener | null = null;

  on(event: string, listener: BrowserDownloadListener | PasskeyListener): void {
    if (event === "will-download") {
      this.downloadListeners.push(listener as BrowserDownloadListener);
    } else if (event === "select-webauthn-account") {
      this.passkeyListener = listener as PasskeyListener;
    }
  }

  userAgent: string | null = null;

  setUserAgent(userAgent: string): void {
    this.userAgent = userAgent;
  }

  clearStorageDataCalls = 0;
  /**
   * Holds the clear open for the barrier tests. Electron's returns after the
   * jar is actually empty; the production default of resolving straight away
   * is what hides the window this suite is about.
   */
  clearStorageDataGate: Promise<void> | null = null;

  clearStorageData(): Promise<void> {
    this.clearStorageDataCalls += 1;
    return this.clearStorageDataGate ?? Promise.resolve();
  }
}

/**
 * A session whose jar holds cookies and reports each change the way
 * Electron's `cookies` emitter does, for the suites about which account's
 * sign-ins a jar holds and which jar's changes reach a home.
 */
class FakeJarSession extends FakePolicySession {
  private jar: Cookie[] = [];
  private readonly changeListeners = new Set<FakeCookieChangeListener>();
  /** While set, a read of the jar answers only once it settles. */
  readGate: Promise<void> | null = null;

  override readonly cookies = {
    /** The whole jar for `{}`, as the observer reads it. */
    get: async (filter: { readonly domain?: string }): Promise<Cookie[]> => {
      if (this.readGate !== null) await this.readGate;
      const { domain } = filter;
      if (domain === undefined) return [...this.jar];
      return this.jar.filter(
        (cookie) => cookie.domain === domain || cookie.domain === `.${domain}`,
      );
    },
    on: (_event: "changed", listener: FakeCookieChangeListener): void => {
      this.changeListeners.add(listener);
    },
    off: (_event: "changed", listener: FakeCookieChangeListener): void => {
      this.changeListeners.delete(listener);
    },
  };

  /** A sign-in on a page of this jar. */
  signIn(cookie: Cookie): void {
    this.jar.push(cookie);
    this.emitChange(cookie, "explicit", false);
  }

  /** A cookie read from disk when the jar loads: Chromium reports nothing. */
  seed(cookie: Cookie): void {
    this.jar.push(cookie);
  }

  /** A site's sign-out: a `Set-Cookie` with a past date. */
  signOut(cookie: Cookie): void {
    this.jar = this.jar.filter((held) => held !== cookie);
    this.emitChange(cookie, "expired-overwrite", true);
  }

  override clearStorageData(): Promise<void> {
    const removed = this.jar;
    this.jar = [];
    for (const cookie of removed) this.emitChange(cookie, "explicit", true);
    return super.clearStorageData();
  }

  private emitChange(cookie: Cookie, cause: string, removed: boolean): void {
    for (const listener of this.changeListeners) {
      listener({}, cookie, cause, removed);
    }
  }
}

function persistentCookie(name: string, domain: string): Cookie {
  return {
    name,
    value: "value",
    domain,
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: true,
    session: false,
    expirationDate: Math.floor(Date.now() / 1_000) + 86_400,
    sameSite: "lax",
  };
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class FakeTrackedWebContents extends EventEmitter {
  constructor(readonly id: number) {
    super();
  }

  once(event: "destroyed", listener: () => void): this {
    return super.once(event, listener);
  }
}

class FakeCertificate implements Certificate {
  data = "certificate";
  fingerprint = "fingerprint";
  issuer = certificatePrincipal("issuer");
  issuerCert: Certificate = this;
  issuerName = "issuer";
  serialNumber = "01";
  subject = certificatePrincipal("subject");
  subjectName = "subject";
  validExpiry = 4_102_444_800;
  validStart = 1_704_067_200;
}

function certificatePrincipal(commonName: string): CertificatePrincipal {
  return {
    commonName,
    country: "",
    locality: "",
    organizations: [],
    organizationUnits: [],
    state: "",
  };
}

class FakeDownloadItem {
  readonly emitter = new EventEmitter();
  savePath = "";
  cancelCalls = 0;

  constructor(
    readonly url: string,
    readonly filename: string,
    readonly mimeType: string,
    readonly totalBytes: number,
    public receivedBytes: number,
  ) {}

  getURL(): string {
    return this.url;
  }

  getFilename(): string {
    return this.filename;
  }

  getMimeType(): string {
    return this.mimeType;
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  getReceivedBytes(): number {
    return this.receivedBytes;
  }

  getSavePath(): string {
    return this.savePath;
  }

  setSavePath(path: string): void {
    this.savePath = path;
  }

  cancel(): void {
    this.cancelCalls += 1;
  }

  on(
    event: "updated" | "done",
    listener: (downloadEvent: unknown, state: string) => void,
  ): void {
    this.emitter.on(event, listener);
  }

  emitUpdated(state: string, receivedBytes: number): void {
    this.receivedBytes = receivedBytes;
    this.emitter.emit("updated", {}, state);
  }

  emitDone(state: string, receivedBytes: number): void {
    this.receivedBytes = receivedBytes;
    this.emitter.emit("done", {}, state);
  }
}

class FakeDownloadWebContents {
  constructor(
    readonly id: number,
    readonly url: string,
  ) {}

  once(_event: "destroyed", _listener: () => void): void {}

  removeListener(_event: "destroyed", _listener: () => void): void {}

  getURL(): string {
    return this.url;
  }
}

function readRequestHandler(
  session: FakePolicySession,
): BrowserPermissionRequestHandler {
  const handler = session.permissionRequestHandler;
  if (handler === null) throw new Error("permission request handler missing");
  return handler;
}

function readCheckHandler(
  session: FakePolicySession,
): BrowserPermissionCheckHandler {
  const handler = session.permissionCheckHandler;
  if (handler === null) throw new Error("permission check handler missing");
  return handler;
}

function requestAllowed(
  handler: BrowserPermissionRequestHandler,
  permission: string,
): boolean {
  let allowed = false;
  handler(
    null,
    permission,
    (value) => {
      allowed = value;
    },
    {},
  );
  return allowed;
}

/** The verified account whose durable jar `primary` names. */
const ACCOUNT = "user-1";

const PRIMARY: BrowserSessionProfileRequest = {
  profile: "primary",
  sessionId: "session-1",
};

const ISOLATED: BrowserSessionProfileRequest = {
  profile: "isolated",
  sessionId: "session-9",
};

const ISOLATED_PARTITION = "traycer-isolated-session-9";

describe("browser view session policy", () => {
  beforeEach(() => {
    electronState.browserSession = new FakePolicySession();
    electronState.defaultSession = new FakePolicySession();
    electronState.fromPartitionCalls = [];
    electronState.downloadsDirectory = mkdtempSync(
      join(tmpdir(), "traycer-browser-session-"),
    );
    electronState.messageBoxResult = 1;
    electronState.messageBoxCalls = 0;
    vi.clearAllMocks();
    // `browser-session` memoises one hardened Session per partition name, so
    // each case needs a fresh module instance to pair with its fresh fakes.
    vi.resetModules();
  });

  afterEach(() => {
    rmSync(electronState.downloadsDirectory, { recursive: true, force: true });
  });

  it("uses a dedicated persistent partition without mutating defaultSession", async () => {
    const savedLogins = await import("../storage/browser-saved-logins");
    vi.spyOn(savedLogins, "isBrowserSavedLoginsEnabled").mockReturnValue(true);
    const mod = await import("../browser-session");
    mod.setBrowserPrimaryAccount(ACCOUNT);

    const browserSession = mod.ensureBrowserViewSession(PRIMARY);
    const preferences = mod.createBrowserViewWebPreferences(PRIMARY);

    expect(electronState.fromPartitionCalls).toEqual([
      {
        partition: mod.browserViewPartitionForAccount(ACCOUNT),
        options: { cache: true },
      },
    ]);
    expect(browserSession).toBe(electronState.browserSession);
    expect(
      mod.browserViewPartitionForAccount(ACCOUNT).startsWith("persist:"),
    ).toBe(true);
    expect(preferences).toMatchObject({
      partition: mod.browserViewPartitionForAccount(ACCOUNT),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
    expect(preferences).not.toHaveProperty("preload");
    expect(preferences).not.toHaveProperty("webSecurity", false);
    expect(electronState.defaultSession?.permissionRequestHandler).toBeNull();
    expect(electronState.defaultSession?.permissionCheckHandler).toBeNull();
    expect(electronState.defaultSession?.downloadListeners).toEqual([]);
  });

  it("uses the ephemeral partition when saved logins is turned off", async () => {
    const savedLogins = await import("../storage/browser-saved-logins");
    vi.spyOn(savedLogins, "isBrowserSavedLoginsEnabled").mockReturnValue(false);
    const mod = await import("../browser-session");

    mod.ensureBrowserViewSession(PRIMARY);
    const preferences = mod.createBrowserViewWebPreferences(PRIMARY);
    const partition = preferences.partition;
    if (partition === undefined) throw new Error("partition missing");

    expect(electronState.fromPartitionCalls).toEqual([
      {
        partition,
        options: { cache: true },
      },
    ]);
    expect(partition).toBe(mod.BROWSER_VIEW_EPHEMERAL_PARTITION);
    expect(partition.startsWith("persist:")).toBe(false);
    expect(preferences).toMatchObject({
      partition,
    });
  });

  it("keeps one hardened session per partition and never re-installs policy", async () => {
    const savedLogins = await import("../storage/browser-saved-logins");
    const readEnabled = vi
      .spyOn(savedLogins, "isBrowserSavedLoginsEnabled")
      .mockReturnValue(false);
    const mod = await import("../browser-session");
    mod.setBrowserPrimaryAccount(ACCOUNT);

    const first = mod.ensureBrowserViewSession(PRIMARY);
    const second = mod.ensureBrowserViewSession({
      profile: "primary",
      sessionId: "session-2",
    });

    expect(second).toBe(first);
    expect(electronState.fromPartitionCalls).toHaveLength(1);
    expect(electronState.fromPartitionCalls[0]?.partition).toBe(
      mod.BROWSER_VIEW_EPHEMERAL_PARTITION,
    );

    // Turning saved logins on later moves new guests to the durable
    // partition, which is a different session and gets its own hardening pass.
    readEnabled.mockReturnValue(true);
    const hardened = new FakePolicySession();
    electronState.browserSession = hardened;
    const persistent = mod.ensureBrowserViewSession(PRIMARY);

    expect(persistent).not.toBe(first);
    expect(persistent).toBe(hardened);
    expect(electronState.fromPartitionCalls).toHaveLength(2);
    expect(electronState.fromPartitionCalls[1]?.partition).toBe(
      mod.browserViewPartitionForAccount(ACCOUNT),
    );
    expect(requestAllowed(readRequestHandler(hardened), "fullscreen")).toBe(
      true,
    );
    expect(hardened.downloadListeners).toHaveLength(1);
  });

  it("maps the saved-logins pref to a partition for primary guests", async () => {
    const savedLogins = await import("../storage/browser-saved-logins");
    const readEnabled = vi.spyOn(savedLogins, "isBrowserSavedLoginsEnabled");
    const mod = await import("../browser-session");
    mod.setBrowserPrimaryAccount(ACCOUNT);

    readEnabled.mockReturnValue(true);
    expect(mod.partitionForProfile("primary", "session-1")).toBe(
      mod.browserViewPartitionForAccount(ACCOUNT),
    );
    readEnabled.mockReturnValue(false);
    expect(mod.partitionForProfile("primary", "session-1")).toBe(
      mod.BROWSER_VIEW_EPHEMERAL_PARTITION,
    );
    expect(
      mod.browserViewPartitionForAccount(ACCOUNT).startsWith("persist:"),
    ).toBe(true);
    expect(mod.BROWSER_VIEW_EPHEMERAL_PARTITION.startsWith("persist:")).toBe(
      false,
    );
  });

  it("gives an isolated session its own in-memory partition, hardened alike", async () => {
    const savedLogins = await import("../storage/browser-saved-logins");
    // Saved logins being on must not pull an isolated guest onto the durable
    // jar - the pref is not consulted for this profile at all.
    const readEnabled = vi
      .spyOn(savedLogins, "isBrowserSavedLoginsEnabled")
      .mockReturnValue(true);
    const mod = await import("../browser-session");
    const isolatedSession = new FakePolicySession();
    electronState.browserSession = isolatedSession;

    expect(mod.partitionForProfile("isolated", "session-9")).toBe(
      ISOLATED_PARTITION,
    );
    expect(ISOLATED_PARTITION.startsWith("persist:")).toBe(false);
    expect(ISOLATED_PARTITION).toContain("session-9");
    expect(readEnabled).not.toHaveBeenCalled();

    mod.ensureBrowserViewSession(ISOLATED);
    const preferences = mod.createBrowserViewWebPreferences(ISOLATED);

    expect(electronState.fromPartitionCalls).toEqual([
      { partition: ISOLATED_PARTITION, options: { cache: true } },
    ]);
    expect(preferences).toMatchObject({
      partition: ISOLATED_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
    // Same hardening as any other jar: allow-list permissions, no devices,
    // downloads routed through the app's own prompt.
    const requestHandler = readRequestHandler(isolatedSession);
    expect(requestAllowed(requestHandler, "fullscreen")).toBe(true);
    expect(requestAllowed(requestHandler, "geolocation")).toBe(false);
    expect(
      readCheckHandler(isolatedSession)(
        null,
        "storage-access",
        "https://example.com",
        {},
      ),
    ).toBe(true);
    expect(isolatedSession.devicePermissionHandler?.({})).toBe(false);
    expect(isolatedSession.usbProtectedClassesHandler?.({})).toEqual([]);
    expect(isolatedSession.downloadListeners).toHaveLength(1);
    expect(
      isolatedSession.preloadScripts.map(({ type, filePath }) => ({
        type,
        file: basename(filePath),
      })),
    ).toEqual([
      { type: "frame", file: "guest-prompt.js" },
      { type: "frame", file: "guest-badge.js" },
      { type: "service-worker", file: "guest-badge.js" },
    ]);
    expect(electronState.defaultSession?.preloadScripts).toEqual([]);
    expect(electronState.defaultSession?.permissionRequestHandler).toBeNull();
    expect(electronState.defaultSession?.permissionCheckHandler).toBeNull();
    expect(electronState.defaultSession?.downloadListeners).toEqual([]);
  });

  it("clears an isolated partition and forgets it on release", async () => {
    const mod = await import("../browser-session");
    const first = new FakePolicySession();
    electronState.browserSession = first;

    expect(mod.ensureBrowserViewSession(ISOLATED)).toBe(first);

    await mod.releaseBrowserViewSession(ISOLATED_PARTITION);

    expect(first.clearStorageDataCalls).toBe(1);
    // The memo is dropped too, so a later session id collision cannot inherit
    // the released jar's hardened Session object.
    const second = new FakePolicySession();
    electronState.browserSession = second;
    expect(mod.ensureBrowserViewSession(ISOLATED)).toBe(second);
    expect(electronState.fromPartitionCalls).toHaveLength(2);
    expect(second.downloadListeners).toHaveLength(1);
  });

  it("holds the partition until its clear settles, then hands back a fresh jar", async () => {
    const mod = await import("../browser-session");
    const first = new FakePolicySession();
    const gate = deferred();
    first.clearStorageDataGate = gate.promise;
    electronState.browserSession = first;
    expect(mod.ensureBrowserViewSession(ISOLATED)).toBe(first);
    expect(
      mod.pendingBrowserViewPartitionRelease(ISOLATED_PARTITION),
    ).toBeNull();

    const released = mod.releaseBrowserViewSession(ISOLATED_PARTITION);
    const barrier = mod.pendingBrowserViewPartitionRelease(ISOLATED_PARTITION);
    if (barrier === null) throw new Error("expected a pending release");
    expect(first.clearStorageDataCalls).toBe(1);

    // The whole point: the clear has STARTED and has not finished, and a
    // would-be acquirer of this partition is still held. Without the barrier
    // there is nothing here to hold it, and the guest it is about to mint gets
    // its cookies emptied out from under it a moment later.
    let admitted = false;
    const waiter = barrier.then(() => {
      admitted = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(admitted).toBe(false);

    gate.resolve();
    await released;
    await waiter;
    expect(admitted).toBe(true);
    // Lifted, so the next acquisition costs nothing and leaks no map entry.
    expect(
      mod.pendingBrowserViewPartitionRelease(ISOLATED_PARTITION),
    ).toBeNull();

    const second = new FakePolicySession();
    electronState.browserSession = second;
    expect(mod.ensureBrowserViewSession(ISOLATED)).toBe(second);
  });

  it("lifts the partition barrier when the clear itself fails", async () => {
    const mod = await import("../browser-session");
    const jar = new FakePolicySession();
    const gate = deferred();
    jar.clearStorageDataGate = gate.promise;
    electronState.browserSession = jar;
    mod.ensureBrowserViewSession(ISOLATED);

    const released = mod.releaseBrowserViewSession(ISOLATED_PARTITION);
    const barrier = mod.pendingBrowserViewPartitionRelease(ISOLATED_PARTITION);
    if (barrier === null) throw new Error("expected a pending release");

    gate.reject(new Error("clear failed"));
    // Neither half may reject: a failed clear is a jar that MIGHT still hold
    // the old data, and refusing to ever mint a guest into that partition
    // again would be a hang rather than a fix. The release logs and moves on,
    // and every waiter is let through the same way.
    await expect(released).resolves.toBeUndefined();
    await expect(barrier).resolves.toBeUndefined();
    expect(
      mod.pendingBrowserViewPartitionRelease(ISOLATED_PARTITION),
    ).toBeNull();
  });

  it("refuses to clear a shared browser partition", async () => {
    const mod = await import("../browser-session");
    const shared = new FakePolicySession();
    electronState.browserSession = shared;
    mod.ensureBrowserViewSessionForPartition(
      mod.browserViewPartitionForAccount(ACCOUNT),
    );

    await expect(
      mod.releaseBrowserViewSession(
        mod.browserViewPartitionForAccount(ACCOUNT),
      ),
    ).rejects.toThrow(/Refusing to clear/);
    await expect(
      mod.releaseBrowserViewSession(mod.BROWSER_VIEW_EPHEMERAL_PARTITION),
    ).rejects.toThrow(/Refusing to clear/);
    expect(shared.clearStorageDataCalls).toBe(0);
  });

  it("installs browser-specific permission and download handlers", async () => {
    const mod = await import("../browser-session");
    const session = new FakePolicySession();
    electronState.browserSession = session;

    mod.ensureBrowserViewSession(PRIMARY);

    const requestHandler = readRequestHandler(session);
    const checkHandler = readCheckHandler(session);
    expect(requestAllowed(requestHandler, "storage-access")).toBe(true);
    expect(requestAllowed(requestHandler, "top-level-storage-access")).toBe(
      true,
    );
    expect(requestAllowed(requestHandler, "media")).toBe(false);
    expect(requestAllowed(requestHandler, "geolocation")).toBe(false);
    expect(
      checkHandler(null, "storage-access", "https://example.com", {}),
    ).toBe(true);
    expect(checkHandler(null, "media", "https://example.com", {})).toBe(false);
    expect(session.devicePermissionHandler?.({})).toBe(false);
    expect(session.usbProtectedClassesHandler?.({})).toEqual([]);
    expect(session.downloadListeners).toHaveLength(1);
  });

  it("saves downloads into Downloads without a dialog and surfaces progress, completion and cancellation", async () => {
    const mod = await import("../browser-session");
    const session = new FakePolicySession();
    const changes: BrowserSessionDownloadChange[] = [];
    const offDownloadChange = mod.onBrowserViewDownloadChange((change) => {
      changes.push(change);
    });
    electronState.browserSession = session;

    mod.ensureBrowserViewSession(PRIMARY);
    const listener = session.downloadListeners[0];
    if (listener === undefined) throw new Error("download listener missing");
    const webContents = new FakeDownloadWebContents(7, "https://app.test/");
    const completedItem = new FakeDownloadItem(
      "https://app.test/file.txt",
      "file.txt",
      "text/plain",
      100,
      0,
    );

    listener({}, completedItem, webContents);

    const expectedPath = join(electronState.downloadsDirectory, "file.txt");
    // Held under a name of the download's own until it completes.
    expect(dirname(completedItem.savePath)).toBe(
      electronState.downloadsDirectory,
    );
    expect(basename(completedItem.savePath)).toMatch(
      /^Unconfirmed .*\.traycer-download$/,
    );
    expect(electronState.messageBoxCalls).toBe(0);
    expect(changes.map((change) => change.state)).toEqual(["progressing"]);
    completedItem.emitUpdated("progressing", 50);
    expect(changes.at(-1)).toMatchObject({
      state: "progressing",
      receivedBytes: 50,
      canCancel: true,
      savePath: null,
    });
    writeFileSync(completedItem.savePath, "file bytes");
    completedItem.emitDone("completed", 100);
    await vi.waitFor(() => {
      expect(changes.at(-1)?.state).toBe("completed");
    });
    expect(changes.at(-1)).toMatchObject({
      state: "completed",
      receivedBytes: 100,
      canCancel: false,
      savePath: expectedPath,
    });
    expect(readFileSync(expectedPath, "utf8")).toBe("file bytes");
    expect(existsSync(completedItem.savePath)).toBe(false);

    const cancellableItem = new FakeDownloadItem(
      "https://app.test/large.bin",
      "large.bin",
      "application/octet-stream",
      200,
      25,
    );
    listener({}, cancellableItem, webContents);
    const cancellableDownloadId = changes.at(-1)?.downloadId;
    if (cancellableDownloadId === undefined) {
      throw new Error("download id missing");
    }

    expect(mod.cancelBrowserViewDownload(cancellableDownloadId)).toBe(true);
    expect(cancellableItem.cancelCalls).toBe(1);
    writeFileSync(cancellableItem.savePath, "partial");
    cancellableItem.emitDone("cancelled", 25);
    await vi.waitFor(() => {
      expect(changes.at(-1)?.state).toBe("cancelled");
    });
    expect(changes.at(-1)).toMatchObject({ canCancel: false });
    expect(existsSync(cancellableItem.savePath)).toBe(false);

    offDownloadChange();
  });

  it("cancels a dangerous download on a tab nobody can see, without asking", async () => {
    const mod = await import("../browser-session");
    const session = new FakePolicySession();
    const changes: BrowserSessionDownloadChange[] = [];
    const offDownloadChange = mod.onBrowserViewDownloadChange((change) => {
      changes.push(change);
    });
    electronState.browserSession = session;

    mod.ensureBrowserViewSession(PRIMARY);
    const listener = session.downloadListeners[0];
    if (listener === undefined) throw new Error("download listener missing");
    const item = new FakeDownloadItem(
      "https://app.test/install.sh",
      "install.sh",
      "text/x-shellscript",
      10,
      0,
    );

    listener({}, item, new FakeDownloadWebContents(8, "https://app.test/"));

    expect(electronState.messageBoxCalls).toBe(0);
    expect(item.cancelCalls).toBe(1);
    expect(item.savePath).toBe("");
    expect(changes.map((change) => change.state)).toEqual(["cancelled"]);
    expect(changes[0]).toMatchObject({ dangerType: ".sh" });

    offDownloadChange();
  });

  it("holds a dangerous download on screen under a held name and asks once", async () => {
    const mod = await import("../browser-session");
    const session = new FakePolicySession();
    const changes: BrowserSessionDownloadChange[] = [];
    const offDownloadChange = mod.onBrowserViewDownloadChange((change) => {
      changes.push(change);
    });
    electronState.browserSession = session;
    mod.setBrowserViewOnScreenProbe(() => true);

    mod.ensureBrowserViewSession(PRIMARY);
    const listener = session.downloadListeners[0];
    if (listener === undefined) throw new Error("download listener missing");
    const item = new FakeDownloadItem(
      "https://app.test/install.sh",
      "install.sh",
      "text/x-shellscript",
      10,
      0,
    );

    listener({}, item, new FakeDownloadWebContents(8, "https://app.test/"));

    expect(electronState.messageBoxCalls).toBe(1);
    expect(dirname(item.savePath)).toBe(electronState.downloadsDirectory);
    expect(basename(item.savePath)).toMatch(
      /^Unconfirmed .*\.traycer-download$/,
    );
    expect(item.cancelCalls).toBe(0);
    expect(changes.map((change) => change.state)).toEqual(["prompting"]);
    expect(changes[0]).toMatchObject({ dangerType: ".sh" });

    mod.setBrowserViewOnScreenProbe(() => false);
    offDownloadChange();
  });

  it("takes the app icon's badge away from a page embedded in the tab", async () => {
    const mod = await import("../browser-session");
    const webContents = new FakeTrackedWebContents(44);
    electronState.frameScripts.length = 0;
    mod.registerBrowserViewWebContents(webContents);

    const url = "https://chat.test/";
    webContents.emit("did-frame-navigate", {}, url, 200, "OK", true, 7, 1);
    webContents.emit("did-frame-navigate", {}, url, 200, "OK", false, 7, 2);

    expect(electronState.frameScripts.map(({ frame }) => frame)).toEqual([
      "7:2",
    ]);
    const page = { setAppBadge: () => {}, clearAppBadge: () => {} };
    vi.stubGlobal("navigator", Object.create(page));
    try {
      runInThisContext(electronState.frameScripts[0]?.script ?? "");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(Object.keys(page)).toEqual([]);
  });

  it("clears browser identity and pending certificate errors on destruction", async () => {
    const mod = await import("../browser-session");
    const webContents = new FakeTrackedWebContents(42);
    const certificateErrors: BrowserSessionCertificateErrorChange[] = [];
    const stop = mod.onBrowserViewCertificateError((change) => {
      certificateErrors.push(change);
    });

    mod.registerBrowserViewWebContents(webContents);
    expect(mod.isBrowserViewWebContents(webContents)).toBe(true);
    mod.handleBrowserViewCertificateError({
      webContentsId: webContents.id,
      url: "https://invalid.test",
      hostname: "invalid.test",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      fingerprint: "fingerprint",
      certificate: new FakeCertificate(),
    });
    const certificateErrorId = certificateErrors[0]?.certificateErrorId;
    if (certificateErrorId === undefined) {
      throw new Error("certificate error was not recorded");
    }
    expect(
      mod.readBrowserViewPendingCertificateError(certificateErrorId),
    ).not.toBeNull();

    webContents.emit("destroyed");
    expect(mod.isBrowserViewWebContents(webContents)).toBe(false);
    expect(
      mod.readBrowserViewPendingCertificateError(certificateErrorId),
    ).toBeNull();
    stop();
  });

  it("reports a certificate error on a private URL as its route", async () => {
    const mod = await import("../browser-session");
    const webContents = new FakeTrackedWebContents(43);
    const certificateErrors: BrowserSessionCertificateErrorChange[] = [];
    const stop = mod.onBrowserViewCertificateError((change) => {
      certificateErrors.push(change);
    });
    mod.registerBrowserViewWebContents(webContents);

    mod.handleBrowserViewCertificateError({
      webContentsId: webContents.id,
      url: "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test",
      hostname: "authn.dev.traycer.ai",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      fingerprint: "fingerprint",
      certificate: new FakeCertificate(),
    });

    expect(certificateErrors).toHaveLength(1);
    expect(certificateErrors[0]?.url).toBe(
      "https://authn.dev.traycer.ai/api/connector-returns/callback/jira",
    );
    expect(JSON.stringify(certificateErrors)).not.toContain("synthetic-test");
    webContents.emit("destroyed");
    stop();
  });

  it("cancels gated guest https until a disposer runs", async () => {
    const mod = await import("../browser-session");
    const session = electronState.browserSession;
    if (session === null) throw new Error("browser session fake missing");
    mod.ensureBrowserViewSession(PRIMARY);
    const listener = session.beforeRequestListener;
    if (listener === null) throw new Error("beforeRequest listener missing");

    const replies: Array<{ readonly cancel?: boolean }> = [];
    const ask = (details: {
      readonly url: string;
      readonly webContentsId: number;
    }): void => {
      listener(details, (response) => {
        replies.push(response);
      });
    };

    const dispose = mod.gateBrowserViewGuestRequests(77);
    ask({ url: "https://example/", webContentsId: 77 });
    ask({ url: "about:blank", webContentsId: 77 });
    ask({ url: "https://example/", webContentsId: 78 });
    expect(replies).toEqual([{ cancel: true }, {}, {}]);

    replies.length = 0;
    dispose();
    ask({ url: "https://example/", webContentsId: 77 });
    expect(replies).toEqual([{}]);
  });

  it.each([
    ["without a webContents id", undefined],
    ["with an unrelated webContents id", 78],
  ])(
    "denies connector launch routes independently of guest identity (%s)",
    async (_label, webContentsId) => {
      const mod = await import("../browser-session");
      const session = electronState.browserSession;
      if (session === null) throw new Error("browser session fake missing");
      mod.ensureBrowserViewSession(PRIMARY);
      const listener = session.beforeRequestListener;
      if (listener === null) throw new Error("beforeRequest listener missing");

      const replies: Array<{ readonly cancel?: boolean }> = [];
      for (const url of [
        "https://dev.traycer.ai/connect/launch?state=synthetic-test",
        "https://authn.dev.traycer.ai/api/connector-returns/launch",
        "traycer://connector/return?code=synthetic-test",
      ]) {
        listener(
          {
            url,
            ...(webContentsId === undefined ? {} : { webContentsId }),
          },
          (response) => replies.push(response),
        );
      }

      expect(replies).toEqual([
        { cancel: true },
        { cancel: true },
        { cancel: true },
      ]);
    },
  );

  it.each([
    [
      "Jira",
      "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=fixture",
    ],
    [
      "Sentry",
      "https://authn.dev.traycer.ai/api/connector-returns/callback/sentry?code=fixture",
    ],
    [
      "GitHub",
      "https://authn.dev.traycer.ai/api/github-app/callback?code=fixture",
    ],
    [
      "Teams",
      "https://authn.dev.traycer.ai/api/connector-installs/teams/admin-consent?code=fixture",
    ],
  ])(
    "forces guest ownership on a shared %s GET despite caller headers",
    async (_label, url) => {
      const mod = await import("../browser-session");
      const session = electronState.browserSession;
      if (session === null) throw new Error("browser session fake missing");
      mod.ensureBrowserViewSession(PRIMARY);
      const listener = session.beforeSendHeadersListener;
      if (listener === null)
        throw new Error("beforeSendHeaders listener missing");

      let response: {
        readonly requestHeaders?: Record<string, string>;
      } | null = null;
      listener(
        {
          url,
          method: "GET",
          requestHeaders: {
            "User-Agent": "spoofed browser",
            "x-traycer-browser-guest": "caller-value",
            Accept: "text/html",
          },
        },
        (next) => {
          response = next;
        },
      );

      expect(response).toEqual({
        requestHeaders: {
          "User-Agent": "spoofed browser",
          Accept: "text/html",
          "X-Traycer-Browser-Guest": "1",
        },
      });
    },
  );

  it.each([
    ["HEAD", true],
    ["POST", false],
  ])(
    "marks shared callback %s requests only when they are reads",
    async (method, shouldMark) => {
      const mod = await import("../browser-session");
      const session = electronState.browserSession;
      if (session === null) throw new Error("browser session fake missing");
      mod.ensureBrowserViewSession(PRIMARY);
      const listener = session.beforeSendHeadersListener;
      if (listener === null)
        throw new Error("beforeSendHeaders listener missing");
      const responses: Array<{
        readonly requestHeaders?: Record<string, string>;
      }> = [];

      listener(
        {
          url: "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test",
          method,
          requestHeaders: { "User-Agent": "synthetic agent" },
        },
        (response) => responses.push(response),
      );

      expect(responses).toHaveLength(1);
      expect(
        responses[0]?.requestHeaders?.["X-Traycer-Browser-Guest"] === "1",
      ).toBe(shouldMark);
    },
  );

  it("does not mark an unrelated GitHub dashboard query", async () => {
    const mod = await import("../browser-session");
    const session = electronState.browserSession;
    if (session === null) throw new Error("browser session fake missing");
    mod.ensureBrowserViewSession(PRIMARY);
    const listener = session.beforeSendHeadersListener;
    if (listener === null)
      throw new Error("beforeSendHeaders listener missing");
    let response: { readonly requestHeaders?: Record<string, string> } | null =
      null;

    listener(
      {
        url: "https://dev.traycer.ai/github?tab=home",
        method: "GET",
        requestHeaders: { Accept: "text/html" },
      },
      (next) => {
        response = next;
      },
    );

    expect(response).toEqual({});
  });

  describe("passkey requests", () => {
    async function open() {
      const savedLogins = await import("../storage/browser-saved-logins");
      vi.spyOn(savedLogins, "isBrowserSavedLoginsEnabled").mockReturnValue(
        true,
      );
      const mod = await import("../browser-session");
      const browserSession = new FakePolicySession();
      electronState.browserSession = browserSession;
      mod.ensureBrowserViewSession(PRIMARY);
      const callback =
        vi.fn<(credentialId: string | null | undefined) => void>();
      const ask = (frame: object | null): void => {
        browserSession.passkeyListener?.(
          {},
          {
            relyingPartyId: "example.test",
            accounts: [
              { credentialId: "cred-a", name: "ada", displayName: "Ada" },
              { credentialId: "cred-b" },
            ],
            frame,
          },
          callback,
        );
      };
      return { mod, callback, ask };
    }

    it("answers Electron once, however often the listener answers", async () => {
      const { mod, callback, ask } = await open();
      const seen: unknown[] = [];
      mod.onBrowserViewPasskeyRequest((request) => {
        seen.push({
          webContentsId: request.webContentsId,
          relyingPartyId: request.relyingPartyId,
          accounts: request.accounts,
        });
        request.choose("cred-a");
        request.choose(undefined);
        return true;
      });

      ask(KNOWN_FRAME);

      expect(callback.mock.calls).toEqual([["cred-a"]]);
      expect(seen).toEqual([
        {
          webContentsId: 42,
          relyingPartyId: "example.test",
          accounts: [
            { credentialId: "cred-a", name: "ada", displayName: "Ada" },
            { credentialId: "cred-b", name: null, displayName: null },
          ],
        },
      ]);
    });

    it.each([
      { why: "the frame is gone", frame: null, listener: () => true },
      {
        why: "no listener takes it",
        frame: KNOWN_FRAME,
        listener: () => false,
      },
      {
        why: "the listener throws",
        frame: KNOWN_FRAME,
        listener: (): boolean => {
          throw new Error("boom");
        },
      },
    ])("cancels once when $why", async ({ frame, listener }) => {
      const { mod, callback, ask } = await open();
      mod.onBrowserViewPasskeyRequest(listener);

      ask(frame);

      expect(callback.mock.calls).toEqual([[undefined]]);
    });
  });
});

describe("each account's own durable jar", () => {
  function jarOf(partition: string): FakeJarSession {
    const made = electronState.byPartition?.get(partition);
    if (!(made instanceof FakeJarSession)) {
      throw new Error(`no jar was opened for ${partition}`);
    }
    return made;
  }

  beforeEach(async () => {
    electronState.byPartition = new Map();
    electronState.makeSession = () => new FakeJarSession();
    electronState.defaultSession = new FakePolicySession();
    electronState.fromPartitionCalls = [];
    vi.clearAllMocks();
    vi.resetModules();
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    const savedLogins = await import("../storage/browser-saved-logins");
    vi.spyOn(savedLogins, "isBrowserSavedLoginsEnabled").mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    electronState.byPartition = null;
  });

  it("gives each verified account its own jar: another account never sees its sign-ins, and they come back when it signs in again", async () => {
    const mod = await import("../browser-session");
    mod.setBrowserPrimaryAccount("user-a");
    const jarA = mod.ensureBrowserViewSession(PRIMARY);
    jarOf(mod.browserViewPartitionForAccount("user-a")).signIn(
      persistentCookie("user_session", "github.com"),
    );

    mod.setBrowserPrimaryAccount("user-b");
    const jarB = mod.ensureBrowserViewSession(PRIMARY);
    expect(jarB).not.toBe(jarA);
    expect(await jarB.cookies.get({ domain: "github.com" })).toEqual([]);

    // Nobody verified: the throwaway jar, never an account's.
    mod.setBrowserPrimaryAccount(null);
    expect(mod.partitionForProfile("primary", "session-1")).toBe(
      mod.BROWSER_VIEW_EPHEMERAL_PARTITION,
    );

    mod.setBrowserPrimaryAccount("user-a");
    const again = mod.ensureBrowserViewSession(PRIMARY);
    expect(again).toBe(jarA);
    expect(
      (await again.cookies.get({ domain: "github.com" })).map(
        (cookie) => cookie.name,
      ),
    ).toEqual(["user_session"]);
  });

  it("reports a sign-in only from the signed-in account's jar, naming that account", async () => {
    const mod = await import("../browser-session");
    const { BROWSER_COOKIE_DELTA_WINDOW_MS } =
      await import("../storage/browser-cookie-change-observer");
    const domains: string[] = [];
    mod.onBrowserPrimaryProfileDelta((delta, userId) =>
      domains.push(`${userId}:${delta.domain}`),
    );
    mod.setBrowserPrimaryAccount("user-a");
    mod.ensureBrowserViewSession(PRIMARY);
    mod.setBrowserPrimaryAccount("user-b");
    mod.ensureBrowserViewSession(PRIMARY);

    jarOf(mod.browserViewPartitionForAccount("user-a")).signIn(
      persistentCookie("a_session", "a.test"),
    );
    jarOf(mod.browserViewPartitionForAccount("user-b")).signIn(
      persistentCookie("b_session", "b.test"),
    );
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(domains).toEqual(["user-b:b.test"]);
  });

  it.each([
    { when: "its window is still open", readInFlight: false },
    { when: "its read of the jar is in flight", readInFlight: true },
  ])(
    "reports a sign-out the leaving account made just before the switch, naming that account, when $when, and nothing its jar does after",
    async ({ readInFlight }) => {
      const mod = await import("../browser-session");
      const { BROWSER_COOKIE_DELTA_WINDOW_MS } =
        await import("../storage/browser-cookie-change-observer");
      const reported: unknown[] = [];
      mod.onBrowserPrimaryProfileDelta((delta, userId) =>
        reported.push({
          userId,
          domain: delta.domain,
          cookies: delta.cookies.map((cookie) => cookie.name),
          removed: delta.removedKeys.map((key) => key.name),
        }),
      );
      mod.setBrowserPrimaryAccount("user-a");
      mod.ensureBrowserViewSession(PRIMARY);
      const jarA = jarOf(mod.browserViewPartitionForAccount("user-a"));
      const session = persistentCookie("user_session", "github.com");
      jarA.seed(session);
      jarA.seed(persistentCookie("prefs", "github.com"));
      let releaseRead = (): void => undefined;
      jarA.readGate = new Promise<void>((resolve) => {
        releaseRead = () => resolve();
      });

      jarA.signOut(session);
      if (readInFlight) {
        await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
      }
      mod.setBrowserPrimaryAccount("user-b");
      jarA.signIn(persistentCookie("a_session", "a.test"));
      releaseRead();
      await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

      expect(reported).toEqual([
        {
          userId: "user-a",
          domain: "github.com",
          cookies: ["prefs"],
          removed: ["user_session"],
        },
      ]);
    },
  );

  it("marks a sign-out in the signed-in account's jar as it happens, before its delta goes, and tells its listeners", async () => {
    const mod = await import("../browser-session");
    mod.setBrowserPrimaryAccount("user-a");
    mod.ensureBrowserViewSession(PRIMARY);
    const jar = jarOf(mod.browserViewPartitionForAccount("user-a"));
    const session = persistentCookie("user_session", "github.com");
    jar.seed(session);
    const arrived = mod.browserPrimaryRemovalGeneration();
    const told = vi.fn();
    const stop = mod.onBrowserPrimarySiteRemoved(told);

    jar.signOut(session);
    stop();

    expect(told).toHaveBeenCalledTimes(1);

    expect(mod.browserPrimarySiteRemovedSince("github.com", arrived)).toBe(
      true,
    );
    expect(mod.browserPrimarySiteRemovedSince("gitlab.com", arrived)).toBe(
      false,
    );
    expect(
      mod.browserPrimarySiteRemovedSince(
        "github.com",
        mod.browserPrimaryRemovalGeneration(),
      ),
    ).toBe(false);
  });

  it("marks a site a muted write removed as it marks a sign-out the observer saw, and tells its listeners", async () => {
    const mod = await import("../browser-session");
    const arrived = mod.browserPrimaryRemovalGeneration();
    const told = vi.fn();
    const stop = mod.onBrowserPrimarySiteRemoved(told);

    mod.markBrowserPrimarySiteRemoved("github.com");
    stop();

    expect(told).toHaveBeenCalledTimes(1);
    expect(mod.browserPrimarySiteRemovedSince("github.com", arrived)).toBe(
      true,
    );
    expect(mod.browserPrimarySiteRemovedSince("gitlab.com", arrived)).toBe(
      false,
    );
  });

  it("empties the jar every account shared without reporting its cookies as sign-outs", async () => {
    const mod = await import("../browser-session");
    const { BROWSER_COOKIE_DELTA_WINDOW_MS, BROWSER_COOKIE_REMOVAL_GRACE_MS } =
      await import("../storage/browser-cookie-change-observer");
    const deltas: unknown[] = [];
    mod.onBrowserPrimaryProfileDelta((delta) => deltas.push(delta));
    mod.ensureBrowserViewSessionForPartition(mod.LEGACY_BROWSER_VIEW_PARTITION);
    const legacy = jarOf(mod.LEGACY_BROWSER_VIEW_PARTITION);
    legacy.seed(persistentCookie("user_session", "github.com"));
    // Long past the startup window an observer on that jar would have opened.
    await vi.advanceTimersByTimeAsync(
      BROWSER_COOKIE_REMOVAL_GRACE_MS + BROWSER_COOKIE_DELTA_WINDOW_MS,
    );

    await mod.clearLegacyBrowserViewJar();
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(legacy.clearStorageDataCalls).toBe(1);
    expect(await legacy.cookies.get({ domain: "github.com" })).toEqual([]);
    expect(deltas).toEqual([]);
  });
});
