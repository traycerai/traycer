import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { TokenRotateResult } from "@traycer-clients/shared/platform/runner-host";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { parseDesktopAuthSession } from "../../../../../desktop/src/electron-main/ipc/ipc-parsers";
import type { AuthService } from "@/lib/auth/auth-service";
import { worktreeIntentStagingKey } from "@/lib/persist";
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  DesktopStateTestMain,
  freshAccountRecords,
  type DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type {
  DesktopAuthPresentation,
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
} from "@/lib/windows/types";

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";

type RotateOutcome = "deleted" | "tombstoned" | "user-mismatch";

interface HeldVerify {
  readonly token: string;
  readonly userId: string;
  resolve(reason: DesktopAuthSessionRefusalReason | null): void;
}

interface AuthBus {
  readonly sets: DesktopAuthSessionSnapshot[];
  holdTokens: Set<string>;
  heldCount(): number;
  releaseHolds(): void;
  emitInbound(snapshot: DesktopAuthSessionSnapshot): void;
  api(): WindowAuthSession;
}

interface WindowAuthSession {
  get(): Promise<DesktopAuthSessionSnapshot>;
  set(
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<DesktopAuthSessionSetResult | { readonly outcome: "superseded" }>;
  setPresentation(presentation: DesktopAuthPresentation): Promise<void>;
  onChange(handler: (snapshot: DesktopAuthSessionSnapshot) => void): {
    dispose(): void;
  };
  onPresentation(handler: (presentation: DesktopAuthPresentation) => void): {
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
  hearRetirement(listener: (accountId: string) => void): () => void;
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

async function applyRotateToStore(
  host: MockRunnerHost,
  result: TokenRotateResult,
): Promise<void> {
  // A deleted or tombstoned answer has removed the file. A mismatch answer
  // has replaced it with the other account. The store the test reads is the
  // same one the rotate just changed.
  if (result.outcome === "deleted" || result.outcome === "tombstoned") {
    await host.tokenStore.delete();
    return;
  }
  if (result.outcome !== "user-mismatch" || result.pair === null) return;
  await host.tokenStore.signIn(
    { token: result.pair.token, refreshToken: result.pair.refreshToken },
    result.pair.user,
  );
}

function rotateResult(outcome: RotateOutcome): TokenRotateResult {
  if (outcome === "user-mismatch") {
    return {
      outcome,
      pair: {
        token: "account-b-token",
        refreshToken: "account-b-refresh",
        savedAt: "2026-11-30T00:00:00.000Z",
        user: {
          id: "user-2",
          email: "user-2@example.com",
          name: "user-2 display",
        },
      },
      rejection: null,
      diskPressure: null,
    };
  }
  return {
    outcome,
    pair: null,
    rejection: null,
    diskPressure: null,
  };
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
  const presentationHandlers = new Set<
    (presentation: DesktopAuthPresentation) => void
  >();
  const holds: HeldVerify[] = [];
  const sets: DesktopAuthSessionSnapshot[] = [];
  const holdTokens = new Set<string>();
  session.on("change", (snapshot) => {
    for (const handler of changeHandlers) handler(snapshot);
  });
  const api = (): WindowAuthSession => ({
    get: () => Promise.resolve(session.get()),
    set: async (snapshot) => {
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
    },
    setPresentation: (presentation) => {
      for (const handler of presentationHandlers) handler(presentation);
      return Promise.resolve();
    },
    onChange: (handler) => {
      changeHandlers.add(handler);
      return { dispose: () => changeHandlers.delete(handler) };
    },
    onPresentation: (handler) => {
      presentationHandlers.add(handler);
      return { dispose: () => presentationHandlers.delete(handler) };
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
    releaseHolds: () => {
      const pending = holds.splice(0);
      for (const hold of pending) hold.resolve(null);
    },
    emitInbound: (snapshot) => {
      for (const handler of changeHandlers) handler(snapshot);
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
  const slot: { service: AuthService | null } = { service: null };
  vi.doMock("@/lib/host", () => ({
    useAuthService: () => {
      if (slot.service === null) {
        throw new Error("auth service is not ready");
      }
      return slot.service;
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
  const retirement = await import("@/lib/persist/named-account-retirement");
  const stagingBridge =
    await import("@/providers/worktree-intent-staging-persist-lifecycle-bridge");
  const windows = await import("@/providers/windows-bridge-auth-session");
  const service = new authModule.AuthService({ runnerHost: host });
  slot.service = service;
  await service.start();
  await storage.openDesktopPreferences(preferenceBridge);
  const stopEdge = edge.startAccountPreferenceEdge({
    onLaterEdge: () => undefined,
  });
  let view: { unmount(): void } | null = null;
  act(() => {
    view = render(
      createElement(windows.WindowsBridgeAuthSessionBridge, {
        children: createElement(
          stagingBridge.WorktreeIntentStagingPersistLifecycleBridge,
          { children: createElement("div") },
        ),
      }),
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
      service.dispose();
    },
    hearRetirement: (listener) =>
      retirement.subscribeNamedAccountRetirement(listener),
  };
}

async function seedBoth(main: DesktopStateTestMain): Promise<void> {
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
}

async function bootPair(prime: boolean): Promise<Pair> {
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
  if (prime) {
    await vi.waitFor(() => {
      expect(session.get().verified).toBe(true);
      expect(first.auth.useAuthStore.getState().profile?.userId).toBe("user-1");
      expect(second.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
    });
  }
  return { host, main, session, bus, first, second };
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

async function retireNamed(
  pair: Pair,
  accountId: string,
  credentialVersion: number,
): Promise<void> {
  await pair.main.bridge.retireAccount({
    requestId: `retire-${accountId}-${String(credentialVersion)}`,
    accountId,
    credentialVersion,
  });
  await pair.main.flush();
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

  it("retires A for a definitive file outcome and leaves B", async () => {
    const outcomes: readonly RotateOutcome[] = [
      "deleted",
      "tombstoned",
      "user-mismatch",
    ];
    for (const outcome of outcomes) {
      const live = await bootPair(true);
      pairs.push(live);
      const stagingKey = stage("user-1", `staged-${outcome}`);
      const heard: string[] = [];
      const stopHear = live.second.hearRetirement((accountId) => {
        heard.push(accountId);
      });
      let releaseRotate: (result: TokenRotateResult) => void = () => undefined;
      let rotateStarted = false;
      live.host.tokenStore.rotate = () => {
        rotateStarted = true;
        return new Promise((resolve) => {
          releaseRotate = (result) => {
            void applyRotateToStore(live.host, result).then(() => {
              resolve(result);
            });
          };
        });
      };
      restoreFetch();
      restoreFetch = installFetch((_input, init) =>
        authorizationOf(init) === "Bearer account-a-token"
          ? Promise.resolve(new Response("{}", { status: 401 }))
          : Promise.resolve(
              profileResponse(userIdForAuthorization(authorizationOf(init))),
            ),
      );
      const pending = live.first.service.revalidateCurrentContext();
      await vi.waitFor(() => {
        expect(rotateStarted).toBe(true);
      });
      // The window has already left A. The file outcome still names A.
      live.first.auth.useAuthStore.getState().setSignedOut();
      releaseRotate(rotateResult(outcome));
      await pending;
      if (outcome === "user-mismatch") {
        // The file now holds B. That is a switch, so A's records stay.
        await vi.waitFor(() => {
          expect(principal(live.session)).toBe("user-2");
          expectWindows(live, "signed-in", "user-2");
        });
        expect(live.session.get().token).toBe("account-b-token");
        expect(live.main.admissions.current().accountId).toBe("user-2");
        await expectAccount(live.main, "user-1", true);
        await expectAccount(live.main, "user-2", true);
        expect(heard).not.toContain("user-1");
        expect(live.main.bridge.retireCalls).not.toContain("user-1");
      } else {
        await vi.waitFor(async () => {
          await expectAccount(live.main, "user-1", false);
        });
        expect(principal(live.session)).toBeNull();
        expect(live.session.get().status).toBe("signed-out");
        expect(live.main.admissions.current().accountId).toBeNull();
        await expectAccount(live.main, "user-1", false);
        await expectAccount(live.main, "user-2", true);
        expectWindows(live, "signed-out", null);
        expect(localStorage.getItem(stagingKey)).toBeNull();
        expect(heard).toContain("user-1");
        expect(live.main.bridge.retireCalls).toContain("user-1");
      }
      stopHear();

      restoreFetch();
      restoreFetch = installFetch((_input, init) =>
        authorizationOf(init) === "Bearer account-a-token"
          ? Promise.resolve(new Response("{}", { status: 401 }))
          : Promise.resolve(
              profileResponse(userIdForAuthorization(authorizationOf(init))),
            ),
      );
      const host = makeHost();
      await host.tokenStore.signIn(
        { token: "account-a-token", refreshToken: "account-a-refresh" },
        ACCOUNT_A,
      );
      host.tokenStore.rotate = async () => {
        const result = rotateResult(outcome);
        await applyRotateToStore(host, result);
        return result;
      };
      const session = new DesktopAuthSession();
      const main = await DesktopStateTestMain.createWithSession(session);
      await seedBoth(main);
      const bus = createBus(session, (handler) =>
        main.onAccountRetired(handler),
      );
      const authSession = bus.api();
      const first = await openWindow(host, main.bridge, authSession);
      const second = await openWindow(
        host,
        main.openWindow("window-recovery"),
        authSession,
      );
      const recovery: Pair = { host, main, session, bus, first, second };
      pairs.push(recovery);
      await main.flush();
      if (outcome === "user-mismatch") {
        await vi.waitFor(() => {
          expect(principal(session)).toBe("user-2");
          expectWindows(recovery, "signed-in", "user-2");
        });
        await expectAccount(main, "user-1", true);
        await expectAccount(main, "user-2", true);
      } else {
        expect(principal(session)).toBeNull();
        expect(session.get().status).toBe("signed-out");
        await expectAccount(main, "user-1", false);
        await expectAccount(main, "user-2", true);
        expectWindows(recovery, "signed-out", null);
      }
      restoreFetch();
      restoreFetch = installFetch((_input, init) =>
        Promise.resolve(
          profileResponse(userIdForAuthorization(authorizationOf(init))),
        ),
      );
    }
  });

  it("keeps a committed B when a stale retirement of A arrives", async () => {
    const pair = await bootPair(true);
    pairs.push(pair);
    const versionA = pair.session.get().credentialVersion;
    await signInAs(pair.second, pair.host, "account-b-token");
    await vi.waitFor(() => {
      expect(principal(pair.session)).toBe("user-2");
      expectWindows(pair, "signed-in", "user-2");
    });
    // The named command, not signOut(): signOut deletes whatever credential
    // file is current, which is existing auth behaviour and out of scope.
    await retireNamed(pair, "user-1", versionA);
    expect(principal(pair.session)).toBe("user-2");
    expect(pair.session.get().profile?.userId).toBe("user-2");
    expect(pair.main.admissions.current().accountId).toBe("user-2");
    expectWindows(pair, "signed-in", "user-2");
    await expectAccount(pair.main, "user-1", false);
    await expectAccount(pair.main, "user-2", true);

    const held = await bootPair(true);
    pairs.push(held);
    const heldVersion = held.session.get().credentialVersion;
    held.bus.holdTokens.add("account-b-token");
    const signingIn = signInAs(held.second, held.host, "account-b-token");
    await vi.waitFor(() => {
      expect(held.bus.heldCount()).toBeGreaterThan(0);
    });
    await retireNamed(held, "user-1", heldVersion);
    expect(principal(held.session)).toBeNull();
    expect(held.session.get().status).toBe("signed-out");
    await expectAccount(held.main, "user-1", false);
    await expectAccount(held.main, "user-2", true);
    held.bus.releaseHolds();
    await signingIn;
    await vi.waitFor(() => {
      expect(principal(held.session)).toBe("user-2");
      expectWindows(held, "signed-in", "user-2");
    });
    expect(held.main.admissions.current().accountId).toBe("user-2");
    await expectAccount(held.main, "user-2", true);
  });

  it("does not retire on EIO, and a tokenless write does not move the session", async () => {
    const verified = await bootPair(true);
    pairs.push(verified);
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
    expect(startup.auth.useAuthStore.getState().status).toBe("signed-out");
    expect(startup.auth.useAuthStore.getState().signedOutCause).toBe(
      "unclassified",
    );
    expect(principal(verified.session)).toBe("user-1");
    expect(verified.session.get().credentialVersion).toBe(version);
    expect(verified.main.admissions.current()).toEqual(admission);
    expect(verified.main.bridge.retireCalls).toEqual([]);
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
    expect(principal(offlineSession)).toBeNull();
    expect(offlineSession.get().status).toBe("unverified");
    expect(offlineSession.get().profile?.userId).toBe("user-1");
    expect(offlineMain.admissions.current().accountId).toBe("user-1");
    expect(offlineMain.bridge.retireCalls).toEqual([]);
    await expectAccount(offlineMain, "user-1", true);
    await expectAccount(offlineMain, "user-2", true);

    const pending = await bootPair(true);
    pairs.push(pending);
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
    expect(pending.main.bridge.retireCalls).toEqual([]);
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

  it("keeps the sibling signed in through a failed attempt, then both move to B", async () => {
    const pair = await bootPair(true);
    pairs.push(pair);
    const stagingKey = stage("user-1", "staged-attempt");
    const siblingStatuses: string[] = [];
    const stopSibling = pair.second.auth.useAuthStore.subscribe((state) => {
      siblingStatuses.push(state.status);
    });
    await pair.first.service.signIn();
    pair.host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(pair.first.auth.useAuthStore.getState().signedOutCause).toBe(
        "attempt-failed",
      );
    });
    expect(siblingStatuses).not.toContain("signed-out");
    expect(pair.second.auth.useAuthStore.getState().status).toBe("signed-in");
    expect(pair.second.auth.useAuthStore.getState().profile?.userId).toBe(
      "user-1",
    );
    expect(pair.main.bridge.retireCalls).toEqual([]);
    expect(localStorage.getItem(stagingKey)).not.toBeNull();
    await expectAccount(pair.main, "user-1", true);
    await expectAccount(pair.main, "user-2", true);
    expect(principal(pair.session)).toBe("user-1");

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(pair.first.auth.useAuthStore.getState().status).toBe("signed-in");
      expect(pair.first.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
    });
    expect(pair.second.auth.useAuthStore.getState().status).toBe("signed-in");
    await expectAccount(pair.main, "user-1", true);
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

  it("drops a stale inbound A after B commits, including sign-out and a local switch", async () => {
    const overtaken = await bootPair(true);
    pairs.push(overtaken);
    overtaken.bus.holdTokens.add("fresh-a-token");
    await beginSignIn(overtaken.first, overtaken.host, "fresh-a-token");
    await waitUntilHeld(overtaken.bus, overtaken.first, "fresh-a-token");
    await signInAs(overtaken.second, overtaken.host, "account-b-token");
    await vi.waitFor(() => {
      expect(principal(overtaken.session)).toBe("user-2");
    });
    overtaken.bus.releaseHolds();
    await vi.waitFor(() => {
      expectWindows(overtaken, "signed-in", "user-2");
    });
    expect(principal(overtaken.session)).toBe("user-2");
    expect(overtaken.session.get().token).toBe("account-b-token");
    await expectAccount(overtaken.main, "user-1", true);
    await expectAccount(overtaken.main, "user-2", true);

    const ended = await bootPair(true);
    pairs.push(ended);
    ended.bus.holdTokens.add("fresh-a-token");
    await beginSignIn(ended.first, ended.host, "fresh-a-token");
    await waitUntilHeld(ended.bus, ended.first, "fresh-a-token");
    await ended.first.service.signOut();
    ended.bus.releaseHolds();
    await vi.waitFor(() => {
      expect(ended.session.get().token).toBe("fresh-a-token");
    });
    // The sign-out raced a pending set of the same account. Removing A1 does
    // not end that set, so it commits and A's records stay.
    expect(ended.session.get().status).toBe("signed-in");
    expect(principal(ended.session)).toBe("user-1");
    expectWindows(ended, "signed-in", "user-1");
    await expectAccount(ended.main, "user-1", true);
    await expectAccount(ended.main, "user-2", true);

    const local = await bootPair(true);
    pairs.push(local);
    heldAuthorization = "Bearer inbound-a-token";
    local.bus.emitInbound(signedInSnapshot("inbound-a-token", PROFILE_A));
    await vi.waitFor(() => {
      expect(releaseInbound.length).toBeGreaterThan(0);
    });
    await signInAs(local.first, local.host, "account-b-token");
    expect(
      local.bus.sets.some((snapshot) => snapshot.token === "account-b-token"),
    ).toBe(true);
    const release = releaseInbound.splice(0);
    for (const resolve of release) resolve(profileResponse("user-1"));
    heldAuthorization = null;
    await vi.waitFor(() => {
      expect(principal(local.session)).toBe("user-2");
      expectWindows(local, "signed-in", "user-2");
    });
    expect(local.session.get().token).toBe("account-b-token");
  });

  it("renews A when a late retirement names the old credential", async () => {
    const pair = await bootPair(true);
    pairs.push(pair);
    const oldVersion = pair.session.get().credentialVersion;
    const admissionBefore = pair.main.admissions.current().admissionId;
    await signInAs(pair.first, pair.host, "fresh-a-token");
    await vi.waitFor(() => {
      expect(pair.session.get().credentialVersion).toBeGreaterThan(oldVersion);
      expect(pair.session.get().verified).toBe(true);
      expectWindows(pair, "signed-in", "user-1");
    });
    await retireNamed(pair, "user-1", oldVersion);
    expect(pair.session.get().status).toBe("signed-in");
    expect(principal(pair.session)).toBe("user-1");
    expect(pair.session.get().token).toBe("fresh-a-token");
    expect(pair.main.admissions.current().accountId).toBe("user-1");
    expect(pair.main.admissions.current().admissionId).toBeGreaterThan(
      admissionBefore,
    );
    expectWindows(pair, "signed-in", "user-1");
    await expectAccount(pair.main, "user-1", false);
    await expectAccount(pair.main, "user-2", true);
    act(() => {
      pair.first.surface.useSurfaceHostSelectionStore
        .getState()
        .setSelection("surface", "rewritten-a");
    });
    await vi.waitFor(async () => {
      await pair.main.flush();
      const loaded = await freshAccountRecords(pair.main, "user-1");
      expect(
        loaded?.records["traycer-gui-app:surface-host-selection"]?.value,
      ).toEqual({
        version: 1,
        state: { selections: { surface: "rewritten-a" } },
      });
    });
  });

  it("clears staging on a real sign-out and on a retirement of an account no window shows", async () => {
    const signedOut = await bootPair(true);
    pairs.push(signedOut);
    const stagingKey = stage("user-1", "staged-sign-out");
    await signedOut.first.service.signOut();
    await vi.waitFor(() => {
      expectWindows(signedOut, "signed-out", null);
    });
    expect(localStorage.getItem(stagingKey)).toBeNull();
    expect(principal(signedOut.session)).toBeNull();
    await expectAccount(signedOut.main, "user-1", false);
    await expectAccount(signedOut.main, "user-2", true);

    const switched = await bootPair(true);
    pairs.push(switched);
    const versionA = switched.session.get().credentialVersion;
    await signInAs(switched.second, switched.host, "account-b-token");
    await vi.waitFor(() => {
      expectWindows(switched, "signed-in", "user-2");
    });
    const leftBehind = stage("user-1", "staged-after-switch");
    const heard: string[] = [];
    const stopHear = switched.second.hearRetirement((accountId) => {
      heard.push(accountId);
    });
    await retireNamed(switched, "user-1", versionA);
    expect(localStorage.getItem(leftBehind)).toBeNull();
    expect(heard).toEqual(["user-1"]);
    expectWindows(switched, "signed-in", "user-2");
    expect(principal(switched.session)).toBe("user-2");
    expect(switched.second.auth.useAuthStore.getState().profile?.userId).toBe(
      "user-2",
    );
    await expectAccount(switched.main, "user-1", false);
    await expectAccount(switched.main, "user-2", true);
    stopHear();
  });
});
