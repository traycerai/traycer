import { afterEach, beforeEach, expect, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { cleanup } from "@testing-library/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  AuthService,
  type AuthSessionSnapshot,
  type ExternalSession,
} from "@/lib/auth/auth-service";
import { createAuthServiceTestFixture } from "@/lib/auth/__tests__/auth-service-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
  seedAllAccountRoutes,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  DIALABLE,
  PERSONAL_NEW,
  ScriptedDirectory,
  listOf,
  row,
  scriptFor,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

type FetchHandler = (
  input: unknown,
  init:
    | {
        readonly method?: string;
        readonly headers?: Record<string, string>;
        readonly body?: BodyInit | null;
      }
    | undefined,
) => Promise<Response>;

interface DeferredResponse {
  readonly promise: Promise<Response>;
  resolve(response: Response): void;
}

// The identity route `validateAuthTokenIdentity*` calls FIRST (see
// `auth-validation.ts`). Every fixture in this file answers this one - the
// frozen route (`FROZEN_VALIDATION_URL`) is reached only by the one test
// dedicated to it below.
export const NEGOTIATED_VALIDATION_URL =
  "http://localhost:5005/api/v3/user/negotiated";
export const FROZEN_VALIDATION_URL = "http://localhost:5005/api/v3/user";
export const REFRESH_URL = "http://localhost:5005/api/v3/auth/refresh";
export const SESSIONS_URL = "http://localhost:5005/api/v3/user/sessions";

// The default `/device/authorize` user code the `MockDeviceFlowHost` hands back,
// and the pre-filled verification URL the controller asks the shell to open.
export const MOCK_DEVICE_USER_CODE = "ABCDE-FGHIJ";
export const MOCK_DEVICE_VERIFICATION_URI_COMPLETE =
  "https://app.traycer.ai/device?user_code=ABCDE-FGHIJ";

// Collapse consecutive identical entries so an ordered validate -> refresh
// assertion tolerates the auth boundary's bounded retry (a transient 5xx /
// transport error is re-driven a few times before the flow advances) without
// coupling the test to the exact attempt count.
export function collapseConsecutiveCalls(calls: readonly string[]): string[] {
  return calls.filter(
    (call, index) => index === 0 || call !== calls[index - 1],
  );
}

const trackedServices: AuthService[] = [];
export const trackedDesktopMains: DesktopStateTestMain[] = [];
export const trackedProjectionDisposers: Array<() => void> = [];

export function makeService(): { service: AuthService; host: MockRunnerHost } {
  const { service: fixtureService, host } = createAuthServiceTestFixture();
  const service = trackService(fixtureService);
  return { service, host };
}

export interface ProjectedTestWindow {
  readonly service: AuthService;
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly storage: typeof import("@/lib/persist/preference-storage");
}

export async function createProjectedTestWindow(
  host: MockRunnerHost,
  bridge: DesktopStateTestBridge,
): Promise<ProjectedTestWindow> {
  vi.resetModules();
  const authModule = await import("@/lib/auth/auth-service");
  const auth = await import("@/stores/auth/auth-store");
  const surface = await import("@/stores/host/surface-host-selection-store");
  const storage = await import("@/lib/persist/preference-storage");
  const edge = await import("@/providers/account-preference-edge");
  const service = trackService(
    new authModule.AuthService({ runnerHost: host }),
  );
  await service.start();
  await storage.openDesktopPreferences(bridge);
  trackedProjectionDisposers.push(
    edge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
  );
  return { service, auth, surface, storage };
}

export function projectedSignedIn(
  userId: string,
  token: string,
): AuthSessionSnapshot {
  return {
    status: "signed-in",
    token,
    profile: {
      userId,
      userName: `${userId} display`,
      email: `${userId}@example.com`,
      avatarUrl: null,
    },
    contextMetadata: { userId, username: userId },
    signedOutCause: null,
  };
}

export function desktopSnapshot(
  snapshot: AuthSessionSnapshot,
): DesktopAuthSessionSnapshot {
  return {
    status: snapshot.status,
    token: snapshot.token,
    profile:
      snapshot.profile === null
        ? null
        : {
            userId: snapshot.profile.userId,
            userName: snapshot.profile.userName,
            email: snapshot.profile.email,
          },
    credentialVersion: 0,
  };
}

interface AccountAWindowFixture {
  readonly main: DesktopStateTestMain;
  readonly mainSession: DesktopAuthSession;
  readonly window: ProjectedTestWindow;
}

export async function createAccountAWindowFixture(
  host: MockRunnerHost,
): Promise<AccountAWindowFixture> {
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    { ...DEFAULT_IDENTITY },
  );
  const mainSession = new DesktopAuthSession();
  mainSession.set({
    status: "signed-in",
    token: "account-a-token",
    profile: {
      userId: "user-1",
      userName: DEFAULT_IDENTITY.name,
      email: DEFAULT_IDENTITY.email,
    },
    credentialVersion: 0,
  });
  const main = await DesktopStateTestMain.createWithSession(mainSession);
  trackedDesktopMains.push(main);
  await seedAllAccountRoutes(main, "user-1", "saved-a");
  const window = await createProjectedTestWindow(host, main.bridge);
  await vi.waitFor(() => {
    expect(window.auth.useAuthStore.getState().profile?.userId).toBe("user-1");
    expect(window.storage.boundAccountPreferences()?.accountId).toBe("user-1");
    expect(
      window.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
  });
  return { main, mainSession, window };
}

export function startKnownSandboxCreate(
  service: AuthService,
  host: MockRunnerHost,
  surfaceKey: string,
  options:
    | {
        readonly listState: "creating" | "awake";
        readonly readSettings: StagedSandboxRunDeps["readSettings"];
      }
    | undefined,
): {
  readonly running: Promise<void>;
  readonly waiting: Promise<void>;
  readonly release: () => void;
  readonly queryClient: QueryClient;
} {
  const waitingState = Promise.withResolvers<void>();
  const releaseState = Promise.withResolvers<void>();
  const directory = new ScriptedDirectory(
    scriptFor({
      lists: [listOf(row({ state: options?.listState ?? "creating" }))],
      entries: [DIALABLE],
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
  vi.spyOn(host, "listSandboxes").mockResolvedValue(
    listOf(row({ state: options?.listState ?? "creating" })),
  );
  let now = 1_000_000;
  let firstSleep = true;
  const deps: StagedSandboxRunDeps = {
    auth: service,
    directory,
    refreshFleet: vi.fn(),
    queryClient,
    userId: "user-1",
    wake: () => Promise.resolve(true),
    readSettings:
      options?.readSettings ?? (() => Promise.resolve("unsupported")),
    warmAgents: () => undefined,
    windowSurfaceKey: () => composerSurfaceKey("auth-test-window"),
    now: () => now,
    sleep: (ms) => {
      now += ms;
      if (firstSleep) {
        firstSleep = false;
        waitingState.resolve();
        return releaseState.promise;
      }
      return Promise.resolve();
    },
  };
  useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
  return {
    running: runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      deps,
    ),
    waiting: waitingState.promise,
    release: () => releaseState.resolve(),
    queryClient,
  };
}

export async function waitForReleaseStopSettled(
  queryClient: QueryClient,
  sandboxId: string,
): Promise<void> {
  await vi.waitFor(() => {
    const mutation = queryClient
      .getMutationCache()
      .find({ mutationKey: sandboxMutationKeys.releaseStop(sandboxId) });
    expect(mutation?.state.status).toBe("success");
  });
}

export function trackService(service: AuthService): AuthService {
  trackedServices.push(service);
  return service;
}

export function installFetch(handler: FetchHandler): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: handler,
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

/**
 * A `caches` global that records which stores were dropped.
 *
 * jsdom has no Cache API, so the sign-out's clear is a silent no-op here unless
 * one is installed - which would make an assertion about it pass for the wrong
 * reason. Installed the same way `installFetch` installs a fetch, and the
 * recorder is what the sign-out test observes.
 */
export function installCacheStorage(): {
  readonly names: string[];
  restore(): void;
} {
  const names: string[] = [];
  const original: unknown = (globalThis as { caches?: unknown }).caches;
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    writable: true,
    value: {
      open: () =>
        Promise.resolve({
          match: () => Promise.resolve(undefined),
          put: () => Promise.resolve(),
        }),
      delete: (name: string) => {
        names.push(name);
        return Promise.resolve(true);
      },
    },
  });
  return {
    names,
    restore: () => {
      Object.defineProperty(globalThis, "caches", {
        configurable: true,
        writable: true,
        value: original,
      });
    },
  };
}

export function createDeferredResponse(): DeferredResponse {
  const state: { resolve: (response: Response) => void } = {
    resolve: () => undefined,
  };
  const promise = new Promise<Response>((resolve) => {
    state.resolve = resolve;
  });
  return {
    promise,
    resolve: (response) => {
      state.resolve(response);
    },
  };
}

/**
 * The signal a live TanStack query hands `fetchUserSessions`: never aborted, so
 * these cases exercise the ordinary read rather than the cancellation path.
 */
export function liveQuerySignal(): AbortSignal {
  return new AbortController().signal;
}

export function ok(): Promise<Response> {
  return Promise.resolve(new Response("{}", { status: 200 }));
}

export function okWithProfile(): Promise<Response> {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        user: {
          id: "user-1",
          name: "Test User",
          providerId: "gh-1",
          providerHandle: "test-user",
          providerType: "GITHUB",
          email: "test@example.com",
          avatarUrl: null,
          activatedAt: null,
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-01T00:00:00.000Z",
          lastSeenAt: null,
          privacyMode: false,
          isLearningEnabled: true,
        },
        userSubscription: {
          id: "sub-1",
          userID: "user-1",
          orgID: null,
          teamID: null,
          customerId: "cus-1",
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
    ),
  );
}

export function okWithProfileForUser(userId: string): Promise<Response> {
  return Promise.resolve(
    new Response(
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
    ),
  );
}

export function okWithRefreshToken(token: string): Promise<Response> {
  // The `/api/v3/auth/refresh` response rotates BOTH tokens; the helper reads both.
  return Promise.resolve(
    new Response(JSON.stringify({ token, refreshToken: `${token}-refresh` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

export function okWithSessions(
  sessions: readonly UserSessionListItem[],
): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify({ sessions }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

export function externalSessionForUser(
  userId: string,
  token: string,
): ExternalSession {
  const now = new Date("2026-07-30T10:00:00.000Z");
  return {
    status: "signed-in",
    token,
    profile: {
      userId,
      userName: `${userId} display`,
      email: `${userId}@example.com`,
      avatarUrl: null,
    },
    user: {
      user: {
        id: userId,
        name: `${userId} display`,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: now,
        updatedAt: now,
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
        createdAt: now,
        updatedAt: now,
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
      environments: { personal: null, teams: [] },
      actingAs: null,
    },
  };
}

export function status(code: number): Promise<Response> {
  return Promise.resolve(new Response(null, { status: code }));
}

function refreshTokenFromRequest(
  init:
    | {
        readonly body?: BodyInit | null;
      }
    | undefined,
): string | null {
  const body = init?.body;
  if (typeof body !== "string") {
    return null;
  }
  const marker = '"refreshToken":"';
  const valueStart = body.indexOf(marker);
  if (valueStart < 0) {
    return null;
  }
  const start = valueStart + marker.length;
  const end = body.indexOf('"', start);
  return end < 0 ? null : body.slice(start, end);
}

function repairedSessionsFetch(
  input: unknown,
  init:
    | {
        readonly headers?: Record<string, string>;
      }
    | undefined,
  repairedList: DeferredResponse,
  seenSessionBearers: string[],
): Promise<Response> | null {
  const url = typeof input === "string" ? input : String(input);
  if (url !== SESSIONS_URL) {
    return null;
  }
  const bearer = init?.headers?.Authorization ?? "";
  seenSessionBearers.push(bearer);
  if (bearer === "Bearer account-a-token") {
    return okWithSessions([]);
  }
  if (bearer === "Bearer account-a-rotated-token") {
    return repairedList.promise;
  }
  throw new Error(`unexpected sessions bearer: ${bearer}`);
}

export function repairedRaceFetch(
  repairedList: DeferredResponse,
  refreshResponse: DeferredResponse,
  seenSessionBearers: string[],
  seenRefreshTokens: string[],
): FetchHandler {
  return (input, init) => {
    const url = typeof input === "string" ? input : String(input);
    const sessionsResponse = repairedSessionsFetch(
      input,
      init,
      repairedList,
      seenSessionBearers,
    );
    if (sessionsResponse !== null) {
      return sessionsResponse;
    }
    if (url === REFRESH_URL) {
      const refreshToken = refreshTokenFromRequest(init);
      if (refreshToken !== null) {
        seenRefreshTokens.push(refreshToken);
      }
      return refreshResponse.promise;
    }
    if (
      url === NEGOTIATED_VALIDATION_URL &&
      init?.headers?.Authorization === "Bearer account-b-token"
    ) {
      return okWithProfileForUser("user-2");
    }
    if (
      url === NEGOTIATED_VALIDATION_URL &&
      (init?.headers?.Authorization === "Bearer account-a-token" ||
        init?.headers?.Authorization === "Bearer account-a-rotated-token")
    ) {
      return okWithProfileForUser("user-1");
    }
    return status(500);
  };
}

/**
 * Drives a full device-flow sign-in: start the attempt, then settle its poll on
 * the `authorized` terminal and wait for the signed-in projection. The minted
 * `token` validates through the installed fetch mock (default `okWithProfile`).
 */
export async function deviceSignIn(
  service: AuthService,
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await service.signIn();
  host.deviceFlow.emitResult({
    kind: "authorized",
    token,
    refreshToken: `${token}-refresh`,
  });
  await vi.waitFor(() => {
    expect(service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

export function base64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A JWS-shaped access token whose payload carries a decodable `exp`, so the
 * proactive refresh scheduler arms off it (the arbitrary opaque strings the
 * other tests use carry no `exp` and leave the scheduler disabled).
 */
export function jwtExpiringInMs(
  fromNowMs: number,
  familyId: string | undefined,
): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      id: "user-1",
      familyId,
      exp: Math.trunc((Date.now() + fromNowMs) / 1000),
    }),
  );
  return `${header}.${payload}.signature`;
}

export const DEFAULT_IDENTITY = {
  id: "user-1",
  email: "test@example.com",
  name: "Test User",
} as const;

export function expectedStored(token: string, refreshToken: string) {
  return {
    token,
    refreshToken,
    // `expect.any(String)` is an `any`-typed matcher; type it as the field it
    // stands in for so the object literal stays free of unsafe `any` assignment.
    savedAt: expect.any(String) as string,
    user: { ...DEFAULT_IDENTITY },
  };
}

/**
 * Starts the service and lets its startup validation's whole retry budget
 * elapse on the fake clock, so an unreachable authn settles without real time.
 * Needs `vi.useFakeTimers()` first.
 */
export async function startWithRetriesElapsed(
  service: AuthService,
): Promise<void> {
  const start = service.start();
  for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
    await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
  }
  await start;
}

export function setupAuthServiceLifecycleFixture() {
  const fixture = { restoreFetch: (): void => undefined };

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    useAuthStore.getState().setSignInStorageLow(false);
    // `setSignedOut()` does not touch `cloudVerdictLoss` (E10) - it is a
    // separate latch a real `signed-out` never clears in production either -
    // so a test that latches it (a credential/account rejection) leaks it
    // into the next one unless the suite resets it itself.
    useAuthStore.getState().setCloudVerdictLoss("unreachable");
    fixture.restoreFetch = installFetch(() => okWithProfile());
  });

  afterEach(async () => {
    cleanup();
    for (const stopProjection of trackedProjectionDisposers.splice(0)) {
      stopProjection();
    }
    while (trackedServices.length > 0) {
      const service = trackedServices.pop();
      if (service !== undefined) {
        service.dispose();
      }
    }
    useAuthStore.getState().setSignedOut();
    useAuthStore.getState().setSignInStorageLow(false);
    useAuthStore.getState().setCloudVerdictLoss("unreachable");
    vi.useRealTimers();
    fixture.restoreFetch();
    for (const main of trackedDesktopMains.splice(0)) await main.close();
  });

  return fixture;
}
