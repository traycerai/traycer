import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { parseDesktopAuthSession } from "../../../../../desktop/src/electron-main/ipc/ipc-parsers";
import {
  AUTH_ERROR_SIGN_IN_FAILED,
  type AuthService,
} from "@/lib/auth/auth-service";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { worktreeIntentStagingKey } from "@/lib/persist";
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  DesktopStateTestMain,
  freshAccountRecords,
  type DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type {
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
} from "@/lib/windows/types";

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";

interface HeldVerify {
  readonly token: string;
  readonly userId: string;
  resolve(reason: DesktopAuthSessionRefusalReason | null): void;
}

interface AuthBus {
  readonly sets: DesktopAuthSessionSnapshot[];
  holdTokens: Set<string>;
  heldCount(): number;
  inflight(): number;
  releaseHolds(): void;
  api(): WindowAuthSession;
}

interface WindowAuthSession {
  get(): Promise<DesktopAuthSessionSnapshot>;
  set(
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<DesktopAuthSessionSetResult | { readonly outcome: "superseded" }>;
  onChange(handler: (snapshot: DesktopAuthSessionSnapshot) => void): {
    dispose(): void;
  };
  onAccountRetired(handler: (accountId: string) => void): {
    dispose(): void;
  };
}

interface OpenedWindow {
  readonly service: AuthService;
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly storage: typeof import("@/lib/persist/preference-storage");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly unmount: () => void;
}

interface Pair {
  readonly host: MockRunnerHost;
  readonly main: DesktopStateTestMain;
  readonly session: DesktopAuthSession;
  readonly bus: AuthBus;
  readonly first: OpenedWindow;
  readonly second: OpenedWindow;
}

const ACCOUNT_A = {
  id: "user-1",
  email: "user-1@example.com",
  name: "user-1 display",
};

const PROFILE_A = {
  userId: "user-1",
  userName: "user-1 display",
  email: "user-1@example.com",
};

function makeHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function installFetch(
  handler: (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
  ) => Promise<Response>,
): () => void {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = previous;
  };
}

function profileResponse(userId: string): Response {
  return new Response(
    JSON.stringify({
      user: {
        id: userId,
        name: `${userId} display`,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    },
  );
}

function authorizationOf(init: RequestInit | undefined): string | null {
  const headers = init?.headers;
  if (headers === undefined) return null;
  if (headers instanceof Headers) return headers.get("Authorization");
  if (Array.isArray(headers)) {
    const found = headers.find((entry) => entry[0] === "Authorization");
    return found === undefined ? null : found[1];
  }
  const value = headers.Authorization;
  return typeof value === "string" ? value : null;
}

function userIdForAuthorization(authorization: string | null): string {
  if (authorization === "Bearer account-b-token") return "user-2";
  return "user-1";
}

function eioError(): Error {
  const error = new Error("EIO");
  return Object.assign(error, { code: "EIO" });
}

function signedInSnapshot(
  token: string,
  profile: DesktopAuthSessionSnapshot["profile"],
): DesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token,
    profile,
    credentialVersion: 0,
  };
}

function createBus(
  session: DesktopAuthSession,
  onAccountRetired: (handler: (accountId: string) => void) => () => void,
): AuthBus {
  const changeHandlers = new Set<
    (snapshot: DesktopAuthSessionSnapshot) => void
  >();
  const holds: HeldVerify[] = [];
  const sets: DesktopAuthSessionSnapshot[] = [];
  const holdTokens = new Set<string>();
  let pendingSets = 0;
  session.on("change", (snapshot) => {
    for (const handler of changeHandlers) handler(snapshot);
  });
  const settle = async (
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<
    DesktopAuthSessionSetResult | { readonly outcome: "superseded" }
  > => {
    sets.push(snapshot);
    const token = snapshot.token;
    const profile = snapshot.profile;
    if (token === null || profile === null) {
      return { outcome: "accepted", credentialVersion: 0 };
    }
    const userId = profile.userId;
    const generation = session.beginCredentialSet(snapshot);
    const reason = await new Promise<DesktopAuthSessionRefusalReason | null>(
      (resolve) => {
        if (!holdTokens.has(token)) {
          resolve(null);
          return;
        }
        holds.push({ token, userId, resolve });
      },
    );
    if (reason !== null) {
      session.discardCredentialSet(generation);
      return { outcome: "refused", reason };
    }
    if (!session.setVerified(snapshot, generation)) {
      return { outcome: "superseded" };
    }
    return {
      outcome: "accepted",
      credentialVersion: session.get().credentialVersion,
    };
  };
  const api = (): WindowAuthSession => ({
    get: () => Promise.resolve(session.get()),
    set: async (snapshot) => {
      pendingSets += 1;
      try {
        return await settle(snapshot);
      } finally {
        pendingSets -= 1;
      }
    },
    onChange: (handler) => {
      changeHandlers.add(handler);
      return { dispose: () => changeHandlers.delete(handler) };
    },
    onAccountRetired: (handler) => {
      const stop = onAccountRetired(handler);
      return { dispose: stop };
    },
  });
  return {
    sets,
    holdTokens,
    heldCount: () => holds.length,
    inflight: () => pendingSets,
    releaseHolds: () => {
      const pending = holds.splice(0);
      for (const hold of pending) hold.resolve(null);
    },
    api,
  };
}

async function seedDistinct(
  main: DesktopStateTestMain,
  accountId: string,
  label: string,
): Promise<void> {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    if (key === "traycer-gui-app:surface-host-selection") {
      await main.writeRecord(accountId, key, {
        version: 1,
        state: { selections: { surface: label } },
      });
      continue;
    }
    await main.writeRecord(accountId, key, {
      version: 1,
      state: { label, key },
    });
  }
}

async function openWindow(
  host: MockRunnerHost,
  preferenceBridge: DesktopStateTestBridge,
  authSession: WindowAuthSession,
): Promise<OpenedWindow> {
  vi.resetModules();
  const slot: {
    service: AuthService | null;
    directory: HostDirectoryService | null;
  } = { service: null, directory: null };
  vi.doMock("@/lib/host", () => ({
    useAuthService: () => {
      if (slot.service === null) {
        throw new Error("auth service is not ready");
      }
      return slot.service;
    },
    useHostDirectory: () => {
      if (slot.directory === null)
        throw new Error("host directory is not ready");
      return slot.directory;
    },
  }));
  vi.doMock("@/providers/windows-bridge-context", () => ({
    useWindowsBridge: () => ({ authSession }),
  }));
  const authModule = await import("@/lib/auth/auth-service");
  const auth = await import("@/stores/auth/auth-store");
  const storage = await import("@/lib/persist/preference-storage");
  const edge = await import("@/providers/account-preference-edge");
  const surface = await import("@/stores/host/surface-host-selection-store");
  const windows = await import("@/providers/windows-bridge-auth-session");
  const { QueryClient, QueryClientProvider } =
    await import("@tanstack/react-query");
  const { createAuthBoundHostDirectory } =
    await import("@/lib/host/auth-bound-host-directory");
  const service = new authModule.AuthService({ runnerHost: host });
  slot.service = service;
  const directory = createAuthBoundHostDirectory({
    auth: service,
    runnerHost: host,
    remoteFetcher: null,
    localHostIdSeeder: () => Promise.resolve(null),
    onRegistryPollTick: null,
  });
  slot.directory = directory;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await service.start();
  await storage.openDesktopPreferences(preferenceBridge);
  const stopEdge = edge.startAccountPreferenceEdge({
    onLaterEdge: () => undefined,
  });
  let view: { unmount(): void } | null = null;
  act(() => {
    view = render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(windows.WindowsBridgeAuthSessionBridge, {
          children: createElement("div"),
        }),
      ),
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return {
    service,
    auth,
    storage,
    surface,
    unmount: () => {
      stopEdge();
      view?.unmount();
      directory.dispose();
      queryClient.clear();
      service.dispose();
    },
  };
}

async function seedBoth(main: DesktopStateTestMain): Promise<void> {
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
}

async function bootPair(prime: boolean, pairs: Pair[]): Promise<Pair> {
  const host = makeHost();
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  if (prime) {
    session.set(signedInSnapshot("account-a-token", PROFILE_A));
  }
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedBoth(main);
  const bus = createBus(session, (handler) => main.onAccountRetired(handler));
  const authSession = bus.api();
  const first = await openWindow(host, main.bridge, authSession);
  const second = await openWindow(
    host,
    main.openWindow("window-2"),
    authSession,
  );
  const pair: Pair = { host, main, session, bus, first, second };
  pairs.push(pair);
  if (prime) {
    await vi.waitFor(() => {
      expect(session.get().verified).toBe(true);
      expect(first.auth.useAuthStore.getState().profile?.userId).toBe("user-1");
      expect(second.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
    });
  }
  return pair;
}

function principal(session: DesktopAuthSession): string | null {
  const current = session.get();
  if (!current.verified) return null;
  return current.profile?.userId ?? null;
}

async function expectAccount(
  main: DesktopStateTestMain,
  accountId: string,
  present: boolean,
): Promise<void> {
  await main.flush();
  const loaded = await freshAccountRecords(main, accountId);
  expect(loaded).not.toBeNull();
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    const value = loaded?.records[key]?.value ?? null;
    if (present) expect(value).not.toBeNull();
    else expect(value).toBeNull();
  }
}

function expectWindows(
  pair: Pair,
  status: string,
  userId: string | null,
): void {
  expect(pair.first.auth.useAuthStore.getState().status).toBe(status);
  expect(pair.second.auth.useAuthStore.getState().status).toBe(status);
  expect(pair.first.auth.useAuthStore.getState().profile?.userId ?? null).toBe(
    userId,
  );
  expect(pair.second.auth.useAuthStore.getState().profile?.userId ?? null).toBe(
    userId,
  );
}

async function beginSignIn(
  window: OpenedWindow,
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await window.service.signIn();
  host.deviceFlow.emitResult({
    kind: "authorized",
    token,
    refreshToken: `${token}-refresh`,
  });
}

async function signInAs(
  window: OpenedWindow,
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await beginSignIn(window, host, token);
  await vi.waitFor(() => {
    expect(window.service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

/**
 * The held verification and the local token are one moment. A later commit
 * can replace that token, and a wait that outlives the hold would observe
 * the replacement.
 */
async function waitUntilHeld(
  bus: AuthBus,
  window: OpenedWindow,
  token: string,
): Promise<void> {
  await vi.waitFor(() => {
    expect(bus.heldCount()).toBeGreaterThan(0);
    expect(window.service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

function observeInboundProjectionCompletions(
  window: OpenedWindow,
  token: string,
  completions: Promise<void>[],
  onStarted: () => void,
): () => void {
  const ingest = window.service.ingestProjectedSessionSnapshot.bind(
    window.service,
  );
  window.service.ingestProjectedSessionSnapshot = (snapshot) => {
    const completion = ingest(snapshot);
    if (snapshot.token === token) {
      onStarted();
      completions.push(completion);
      void completion.catch(() => undefined);
    }
    return completion;
  };
  return () => {
    window.service.ingestProjectedSessionSnapshot = ingest;
  };
}

function stage(accountId: string, label: string): string {
  const key = worktreeIntentStagingKey(accountId);
  localStorage.setItem(key, label);
  return key;
}

describe("named account retirement", () => {
  let restoreFetch: () => void = () => undefined;
  const pairs: Pair[] = [];
  let heldAuthorization: string | null = null;
  const releaseInbound: Array<(response: Response) => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    heldAuthorization = null;
    releaseInbound.length = 0;
    restoreFetch = installFetch((input, init) => {
      const authorization = authorizationOf(init);
      const url = requestUrl(input);
      if (
        url === VALIDATION_URL &&
        heldAuthorization !== null &&
        authorization === heldAuthorization
      ) {
        return new Promise((resolve) => {
          releaseInbound.push(resolve);
        });
      }
      return Promise.resolve(
        profileResponse(userIdForAuthorization(authorization)),
      );
    });
  });

  afterEach(async () => {
    cleanup();
    while (pairs.length > 0) {
      const pair = pairs.pop();
      if (pair === undefined) continue;
      pair.first.unmount();
      pair.second.unmount();
      await pair.main.close();
    }
    localStorage.clear();
    vi.useRealTimers();
    restoreFetch();
    vi.doUnmock("@/lib/host");
    vi.doUnmock("@/providers/windows-bridge-context");
    vi.resetModules();
  });

  it("does not retire on EIO, and a tokenless write does not move the session", async () => {
    const verified = await bootPair(true, pairs);
    const version = verified.session.get().credentialVersion;
    const admission = verified.main.admissions.current();
    const originalGet = verified.host.tokenStore.get.bind(
      verified.host.tokenStore,
    );
    let failedStartup = false;
    verified.host.tokenStore.get = () => {
      if (!failedStartup) {
        failedStartup = true;
        return Promise.reject(eioError());
      }
      return originalGet();
    };
    const startup = await openWindow(
      verified.host,
      verified.main.openWindow("window-eio"),
      verified.bus.api(),
    );
    await vi.waitFor(() => {
      expect(startup.auth.useAuthStore.getState().status).toBe("signed-in");
      expect(startup.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
    });
    expect(principal(verified.session)).toBe("user-1");
    expect(verified.session.get().credentialVersion).toBe(version);
    expect(verified.main.admissions.current()).toEqual(admission);
    expectWindows(verified, "signed-in", "user-1");
    await expectAccount(verified.main, "user-1", true);
    await expectAccount(verified.main, "user-2", true);
    startup.unmount();
    verified.host.tokenStore.get = originalGet;

    const offlineHost = makeHost();
    await offlineHost.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      ACCOUNT_A,
    );
    const offlineSession = new DesktopAuthSession();
    const generation = offlineSession.beginSet();
    expect(
      offlineSession.setLocal(
        {
          status: "unverified",
          token: "account-a-token",
          profile: PROFILE_A,
          credentialVersion: 0,
        },
        generation,
      ),
    ).toBe(true);
    const offlineMain =
      await DesktopStateTestMain.createWithSession(offlineSession);
    await seedBoth(offlineMain);
    const offlineBus = createBus(offlineSession, (handler) =>
      offlineMain.onAccountRetired(handler),
    );
    offlineHost.tokenStore.get = () => Promise.reject(eioError());
    const offlineFirst = await openWindow(
      offlineHost,
      offlineMain.bridge,
      offlineBus.api(),
    );
    const offlineSecond = await openWindow(
      offlineHost,
      offlineMain.openWindow("window-offline"),
      offlineBus.api(),
    );
    const offline: Pair = {
      host: offlineHost,
      main: offlineMain,
      session: offlineSession,
      bus: offlineBus,
      first: offlineFirst,
      second: offlineSecond,
    };
    pairs.push(offline);
    await vi.waitFor(() => {
      expect(offlineFirst.auth.useAuthStore.getState().status).toBe(
        "unverified",
      );
      expect(offlineFirst.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
      expect(offlineSecond.auth.useAuthStore.getState().status).toBe(
        "unverified",
      );
      expect(offlineSecond.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
    });
    expect(principal(offlineSession)).toBeNull();
    expect(offlineSession.get().status).toBe("unverified");
    expect(offlineSession.get().profile?.userId).toBe("user-1");
    expect(offlineMain.admissions.current().accountId).toBe("user-1");
    await expectAccount(offlineMain, "user-1", true);
    await expectAccount(offlineMain, "user-2", true);

    const pending = await bootPair(true, pairs);
    const before = pending.session.get();
    pending.bus.holdTokens.add("account-b-token");
    await beginSignIn(pending.second, pending.host, "account-b-token");
    await waitUntilHeld(pending.bus, pending.second, "account-b-token");
    const pendingGet = pending.host.tokenStore.get.bind(
      pending.host.tokenStore,
    );
    let reads = 0;
    pending.host.tokenStore.get = () => {
      reads += 1;
      return Promise.reject(eioError());
    };
    pending.host.notifyTokenStoreChanged();
    await vi.waitFor(() => {
      expect(reads).toBeGreaterThan(0);
    });
    expect(principal(pending.session)).toBe("user-1");
    await expectAccount(pending.main, "user-1", true);
    pending.host.tokenStore.get = pendingGet;
    const legacy = parseDesktopAuthSession({
      status: "unverified",
      token: "stored-token",
      profile: {
        userId: "user-1",
        userName: "Renderer Claim",
        email: "renderer@example.com",
      },
      signedOutCause: "retired",
    });
    expect(legacy.token).toBeNull();
    expect(legacy.credentialVersion).toBe(0);
    pending.session.set(legacy);
    pending.session.set(
      parseDesktopAuthSession({
        status: "signed-out",
        token: null,
        profile: null,
        signedOutCause: "attempt-failed",
      }),
    );
    expect(pending.session.get()).toEqual(before);
    pending.bus.releaseHolds();
    await vi.waitFor(() => {
      expect(principal(pending.session)).toBe("user-2");
      expectWindows(pending, "signed-in", "user-2");
    });
    await expectAccount(pending.main, "user-1", true);
    await expectAccount(pending.main, "user-2", true);
  });

  it("keeps both windows signed in through a failed attempt, then both move to B", async () => {
    const pair = await bootPair(true, pairs);
    const stagingKey = stage("user-1", "staged-attempt");
    const siblingStatuses: string[] = [];
    const stopSibling = pair.second.auth.useAuthStore.subscribe((state) => {
      siblingStatuses.push(state.status);
    });
    await pair.first.service.signIn();
    pair.host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(pair.first.service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
      expectWindows(pair, "signed-in", "user-1");
    });
    expect(siblingStatuses).not.toContain("signed-out");
    expect(pair.second.auth.useAuthStore.getState().status).toBe("signed-in");
    expect(pair.second.auth.useAuthStore.getState().profile?.userId).toBe(
      "user-1",
    );
    expect(localStorage.getItem(stagingKey)).not.toBeNull();
    await expectAccount(pair.main, "user-1", true);
    await expectAccount(pair.main, "user-2", true);
    expect(principal(pair.session)).toBe("user-1");

    stopSibling();

    await signInAs(pair.first, pair.host, "account-b-token");
    await vi.waitFor(() => {
      expectWindows(pair, "signed-in", "user-2");
    });
    expect(principal(pair.session)).toBe("user-2");
    expect(pair.main.admissions.current().accountId).toBe("user-2");
    await expectAccount(pair.main, "user-1", true);
    await expectAccount(pair.main, "user-2", true);
  });

  it("drops a stale inbound A after B commits, including a local switch", async () => {
    const overtaken = await bootPair(true, pairs);
    overtaken.bus.holdTokens.add("fresh-a-token");
    await beginSignIn(overtaken.first, overtaken.host, "fresh-a-token");
    await waitUntilHeld(overtaken.bus, overtaken.first, "fresh-a-token");
    await signInAs(overtaken.second, overtaken.host, "account-b-token");
    await vi.waitFor(() => {
      expect(principal(overtaken.session)).toBe("user-2");
    });
    overtaken.bus.releaseHolds();
    await vi.waitFor(() => {
      expect(overtaken.bus.inflight()).toBe(0);
    });
    await vi.waitFor(() => {
      expectWindows(overtaken, "signed-in", "user-2");
    });
    expect(principal(overtaken.session)).toBe("user-2");
    expect(overtaken.session.get().token).toBe("account-b-token");
    await expectAccount(overtaken.main, "user-1", true);
    await expectAccount(overtaken.main, "user-2", true);

    const local = await bootPair(true, pairs);
    const inboundCompletions: Promise<void>[] = [];
    let firstInboundStarted = 0;
    let secondInboundStarted = 0;
    const restoreFirstObserver = observeInboundProjectionCompletions(
      local.first,
      "inbound-a-token",
      inboundCompletions,
      () => {
        firstInboundStarted += 1;
      },
    );
    const restoreSecondObserver = observeInboundProjectionCompletions(
      local.second,
      "inbound-a-token",
      inboundCompletions,
      () => {
        secondInboundStarted += 1;
      },
    );
    const postBWindowUsers: Array<string | null> = [];
    const firstProjection = local.first.service.onSessionSnapshotChange(
      (snapshot) => {
        if (local.session.get().token === "account-b-token")
          postBWindowUsers.push(snapshot.profile?.userId ?? null);
      },
    );
    const secondProjection = local.second.service.onSessionSnapshotChange(
      (snapshot) => {
        if (local.session.get().token === "account-b-token")
          postBWindowUsers.push(snapshot.profile?.userId ?? null);
      },
    );
    try {
      heldAuthorization = "Bearer inbound-a-token";
      await local.bus.api().set(signedInSnapshot("inbound-a-token", PROFILE_A));
      await vi.waitFor(() => {
        expect(firstInboundStarted).toBeGreaterThan(0);
        expect(secondInboundStarted).toBeGreaterThan(0);
        expect(releaseInbound).toHaveLength(inboundCompletions.length);
      });
      await signInAs(local.second, local.host, "account-b-token");
      await vi.waitFor(() => {
        expect(local.session.get().token).toBe("account-b-token");
        expect(principal(local.session)).toBe("user-2");
        expectWindows(local, "signed-in", "user-2");
        expect(local.first.service.getCurrentSessionSnapshot()).toMatchObject({
          status: "signed-in",
          token: "account-b-token",
        });
        expect(local.second.service.getCurrentSessionSnapshot()).toMatchObject({
          status: "signed-in",
          token: "account-b-token",
        });
      });
      const release = releaseInbound.splice(0);
      heldAuthorization = null;
      for (const resolve of release) resolve(profileResponse("user-1"));
      await Promise.all(inboundCompletions);
      expect(postBWindowUsers).not.toContain("user-1");
      expect(principal(local.session)).toBe("user-2");
      expect(local.session.get().token).toBe("account-b-token");
      expectWindows(local, "signed-in", "user-2");
      expect(local.first.service.getCurrentSessionSnapshot()).toMatchObject({
        status: "signed-in",
        token: "account-b-token",
      });
      expect(local.second.service.getCurrentSessionSnapshot()).toMatchObject({
        status: "signed-in",
        token: "account-b-token",
      });
    } finally {
      heldAuthorization = null;
      const pending = releaseInbound.splice(0);
      for (const resolve of pending) resolve(profileResponse("user-1"));
      await Promise.allSettled(inboundCompletions);
      firstProjection.dispose();
      secondProjection.dispose();
      restoreFirstObserver();
      restoreSecondObserver();
    }
  });
});
