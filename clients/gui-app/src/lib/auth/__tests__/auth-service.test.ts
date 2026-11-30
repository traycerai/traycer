import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { putConfigurationMcpServer } from "@traycer-clients/shared/environment/configuration-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
import type {
  BotDeleteResult,
  BotSetupWriteResult,
} from "@traycer-clients/shared/host-client/bot-setup";
import type { SlackAppWriteResult } from "@traycer-clients/shared/host-client/slack-app";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import type {
  SignInSaveResult,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
} from "@traycer-clients/shared/platform/runner-host";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { EnvironmentConfigurationMcpServerPutRequestV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  BotDeleteRequest,
  BotUpdateReplyModeRequest,
  BotUpdateRunSettingsRequest,
} from "@traycer/protocol/host/bot/schemas";
import type { SlackAppRegisterRequest } from "@traycer/protocol/host/slack-app";
import {
  DEFAULT_SKEW_ENTER_MS,
  DEFAULT_SKEW_EXIT_MS,
  ServerTimeOffsetTracker,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import { appServerClock } from "@/lib/clock/app-server-clock";
import { sandboxMutationKeys } from "@/lib/query-keys";
import {
  AuthService,
  type AuthSessionSnapshot,
  type ExternalSession,
  AUTH_ERROR_DEVICE_DENIED,
  AUTH_ERROR_DEVICE_EXPIRED,
  AUTH_ERROR_LAUNCH_FAILED,
  AUTH_ERROR_ACCOUNT_UNAVAILABLE,
  AUTH_ERROR_SESSION_EXPIRED,
  AUTH_ERROR_SIGNED_OUT_EVERYWHERE,
  AUTH_ERROR_SIGN_IN_FAILED,
  AUTH_ERROR_STORE_UNAVAILABLE,
} from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
  freshAccountRecords,
  seedAllAccountRoutes,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  DIALABLE,
  PERSONAL_NEW,
  ScriptedDirectory,
  created,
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
const NEGOTIATED_VALIDATION_URL =
  "http://localhost:5005/api/v3/user/negotiated";
const FROZEN_VALIDATION_URL = "http://localhost:5005/api/v3/user";
const REFRESH_URL = "http://localhost:5005/api/v3/auth/refresh";
const SESSIONS_URL = "http://localhost:5005/api/v3/user/sessions";

// The default `/device/authorize` user code the `MockDeviceFlowHost` hands back,
// and the pre-filled verification URL the controller asks the shell to open.
const MOCK_DEVICE_USER_CODE = "ABCDE-FGHIJ";
const MOCK_DEVICE_VERIFICATION_URI_COMPLETE =
  "https://app.traycer.ai/device?user_code=ABCDE-FGHIJ";

// Collapse consecutive identical entries so an ordered validate -> refresh
// assertion tolerates the auth boundary's bounded retry (a transient 5xx /
// transport error is re-driven a few times before the flow advances) without
// coupling the test to the exact attempt count.
function collapseConsecutiveCalls(calls: readonly string[]): string[] {
  return calls.filter(
    (call, index) => index === 0 || call !== calls[index - 1],
  );
}

const trackedServices: AuthService[] = [];
const trackedDesktopMains: DesktopStateTestMain[] = [];
const trackedProjectionDisposers: Array<() => void> = [];

function makeService(): { service: AuthService; host: MockRunnerHost } {
  const host = new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const service = trackService(new AuthService({ runnerHost: host }));
  return { service, host };
}

interface ProjectedTestWindow {
  readonly service: AuthService;
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly storage: typeof import("@/lib/persist/preference-storage");
}

async function createProjectedTestWindow(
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

function projectedSignedIn(userId: string, token: string): AuthSessionSnapshot {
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

function desktopSnapshot(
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

async function createAccountAWindowFixture(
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
  window.service.noteDesktopCredentialVersion(
    mainSession.get().credentialVersion,
  );
  return { main, mainSession, window };
}

function startKnownSandboxCreate(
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

async function waitForReleaseStopSettled(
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

function trackService(service: AuthService): AuthService {
  trackedServices.push(service);
  return service;
}

function installFetch(handler: FetchHandler): () => void {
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
function installCacheStorage(): {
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

function createDeferredResponse(): DeferredResponse {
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
function liveQuerySignal(): AbortSignal {
  return new AbortController().signal;
}

function ok(): Promise<Response> {
  return Promise.resolve(new Response("{}", { status: 200 }));
}

function okWithProfile(): Promise<Response> {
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

function okWithProfileForUser(userId: string): Promise<Response> {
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

function okWithRefreshToken(token: string): Promise<Response> {
  // The `/api/v3/auth/refresh` response rotates BOTH tokens; the helper reads both.
  return Promise.resolve(
    new Response(JSON.stringify({ token, refreshToken: `${token}-refresh` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function okWithSessions(
  sessions: readonly UserSessionListItem[],
): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify({ sessions }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function externalSessionForUser(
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

function status(code: number): Promise<Response> {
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

function repairedRaceFetch(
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
async function deviceSignIn(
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

function base64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A JWS-shaped access token whose payload carries a decodable `exp`, so the
 * proactive refresh scheduler arms off it (the arbitrary opaque strings the
 * other tests use carry no `exp` and leave the scheduler disabled).
 */
function jwtExpiringInMs(fromNowMs: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      id: "user-1",
      exp: Math.trunc((Date.now() + fromNowMs) / 1000),
    }),
  );
  return `${header}.${payload}.signature`;
}

const DEFAULT_IDENTITY = {
  id: "user-1",
  email: "test@example.com",
  name: "Test User",
} as const;

function expectedStored(token: string, refreshToken: string) {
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
async function startWithRetriesElapsed(service: AuthService): Promise<void> {
  const start = service.start();
  for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
    await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
  }
  await start;
}

async function mountAccountPreferencesGate(
  service: AuthService,
  main: DesktopStateTestMain,
): Promise<{
  readonly preferences: typeof import("@/lib/persist/preference-storage");
  readonly stopProjection: () => void;
}> {
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(main.bridge);
  const { AccountPreferencesGate } =
    await import("@/providers/account-preferences-gate");
  const projection = service.onSessionSnapshotChange((snapshot) => {
    if (
      (snapshot.status === "signed-in" || snapshot.status === "unverified") &&
      snapshot.profile !== null
    ) {
      main.setSignedIn(snapshot.profile.userId, snapshot.profile.email);
    } else if (snapshot.status === "signing-in") {
      main.setSigningIn();
    } else {
      main.setSignedOut();
    }
  });
  render(
    createElement(AccountPreferencesGate, {
      children: "account-preference-app",
    }),
  );
  const stopProjection = (): void => projection.dispose();
  trackedProjectionDisposers.push(stopProjection);
  return { preferences, stopProjection };
}

async function waitForInstalledAccount(
  preferences: typeof import("@/lib/persist/preference-storage"),
  accountId: string,
): Promise<void> {
  if (preferences.installedAccountPreferences() === accountId) return;
  await new Promise<void>((resolve) => {
    const stop = preferences.subscribeAccountPreferences(() => {
      if (preferences.installedAccountPreferences() !== accountId) return;
      stop();
      resolve();
    });
  });
}

async function expectFreshAccountAbsent(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<void> {
  const reopened = await freshAccountRecords(main, accountId);
  if (reopened === null)
    throw new Error("fresh service refused the account load");
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    expect(reopened.records[key]?.value ?? null).toBeNull();
  }
}

function expectStoreDataInitial(store: {
  getState(): object;
  getInitialState(): object;
}): void {
  const data = (state: object): string | undefined =>
    JSON.stringify(state, (_key, value: unknown) =>
      typeof value === "function" ? undefined : value,
    );
  expect(data(store.getState())).toBe(data(store.getInitialState()));
}

async function expectAccountStoresDefault(): Promise<void> {
  const [
    runSettings,
    harnessMemory,
    worktreeIntent,
    surfaceSelection,
    mentionFilters,
  ] = await Promise.all([
    import("@/stores/composer/composer-run-settings-store"),
    import("@/stores/composer/composer-harness-memory-store"),
    import("@/stores/worktree/worktree-intent-memory-store"),
    import("@/stores/host/surface-host-selection-store"),
    import("@/stores/composer/github-mention-filter-store"),
  ]);
  expectStoreDataInitial(runSettings.useComposerRunSettingsStore);
  expectStoreDataInitial(harnessMemory.useComposerHarnessMemoryStore);
  expectStoreDataInitial(worktreeIntent.useWorktreeIntentMemoryStore);
  expectStoreDataInitial(surfaceSelection.useSurfaceHostSelectionStore);
  expectStoreDataInitial(mentionFilters.useGithubMentionFilterStore);
}

describe("AuthService", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    useAuthStore.getState().setSignInStorageLow(false);
    // `setSignedOut()` does not touch `cloudVerdictLoss` (E10) - it is a
    // separate latch a real `signed-out` never clears in production either -
    // so a test that latches it (a credential/account rejection) leaks it
    // into the next one unless the suite resets it itself.
    useAuthStore.getState().setCloudVerdictLoss("unreachable");
    restoreFetch = installFetch(() => okWithProfile());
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
    restoreFetch();
    for (const main of trackedDesktopMains.splice(0)) await main.close();
  });

  it("distinguishes direct A to B projection from retirement after a tombstoned rotate", async () => {
    const { service, host } = makeService();
    const main = await DesktopStateTestMain.create();
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    await seedAllAccountRoutes(main, "user-2", "saved-b");
    await service.start();
    const mounted = await mountAccountPreferencesGate(service, main);
    await deviceSignIn(service, host, "account-a-token");
    await waitForInstalledAccount(mounted.preferences, "user-1");

    service.applyExternalSession(
      externalSessionForUser("user-2", "account-b-token"),
    );
    await waitForInstalledAccount(mounted.preferences, "user-2");
    expect(mounted.preferences.installedAccountPreferences()).toBe("user-2");
    expect(main.bridge.retireCalls).toEqual([]);
    const directSwitchA = await freshAccountRecords(main, "user-1");
    expect(
      directSwitchA?.records["traycer-gui-app:composer-run-settings"]?.value,
    ).toEqual({ version: 1, state: {} });

    service.applyExternalSession(
      externalSessionForUser("user-1", "account-a-token"),
    );
    await waitForInstalledAccount(mounted.preferences, "user-1");
    host.tokenStore.rotate = (): Promise<TokenRotateResult> =>
      Promise.resolve({
        outcome: "tombstoned",
        pair: null,
        rejection: null,
        diskPressure: null,
      });
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      return url === NEGOTIATED_VALIDATION_URL ? status(401) : status(500);
    });

    await service.revalidateCurrentContext();
    await main.flush();

    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(screen.getByText("account-preference-app")).toBeTruthy();
    expect(mounted.preferences.installedAccountPreferences()).toBeNull();
    await expectAccountStoresDefault();
    expect(main.bridge.retireCalls).toEqual(["user-1"]);
    await expectFreshAccountAbsent(main, "user-1");
    const bAfterTombstone = await freshAccountRecords(main, "user-2");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(bAfterTombstone?.records[key]?.value).not.toBeNull();
    }
    mounted.stopProjection();
  });

  it("retires A after a user-mismatch rotate while preserving B's records", async () => {
    const { service, host } = makeService();
    const main = await DesktopStateTestMain.create();
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    await seedAllAccountRoutes(main, "user-2", "saved-b");
    await service.start();
    const mounted = await mountAccountPreferencesGate(service, main);
    await deviceSignIn(service, host, "account-a-token");
    await waitForInstalledAccount(mounted.preferences, "user-1");
    host.tokenStore.rotate = (): Promise<TokenRotateResult> =>
      Promise.resolve({
        outcome: "user-mismatch",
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
      });
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      return url === NEGOTIATED_VALIDATION_URL ? status(401) : status(500);
    });

    await service.revalidateCurrentContext();
    await main.flush();

    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(mounted.preferences.installedAccountPreferences()).toBeNull();
    await expectAccountStoresDefault();
    expect(main.bridge.retireCalls).toEqual(["user-1"]);
    await expectFreshAccountAbsent(main, "user-1");
    const bAfterMismatch = await freshAccountRecords(main, "user-2");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(bAfterMismatch?.records[key]?.value).not.toBeNull();
    }
    mounted.stopProjection();
  });

  it("forwards all bot setup writes on the verified bearer and makes no signed-out call", async () => {
    const { service, host } = makeService();
    const runSettings: BotUpdateRunSettingsRequest = {
      botId: "bot_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      harness: "claude",
      model: "model-a",
      effort: null,
      profile: null,
    };
    const replyMode: BotUpdateReplyModeRequest = {
      botId: runSettings.botId,
      replyMode: "direct",
    };
    const deleteRequest: BotDeleteRequest = { botId: runSettings.botId };
    const slackRequest: SlackAppRegisterRequest = {
      botId: runSettings.botId,
      appId: "A07K2M9QX4T",
      clientId: "123.456",
      clientSecret: "client-secret",
      signingSecret: "signing-secret",
    };
    const run = vi.spyOn(host, "updateBotRunSettings").mockResolvedValue({
      kind: "no_response",
    } satisfies BotSetupWriteResult);
    const reply = vi.spyOn(host, "updateBotReplyMode").mockResolvedValue({
      kind: "no_response",
    } satisfies BotSetupWriteResult);
    const deletion = vi.spyOn(host, "deleteBot").mockResolvedValue({
      kind: "no_response",
    } satisfies BotDeleteResult);
    const slack = vi.spyOn(host, "registerSlackApp").mockResolvedValue({
      kind: "network-error",
      detail: "test",
    } satisfies SlackAppWriteResult);

    await expect(service.updateBotRunSettings(runSettings)).resolves.toEqual({
      kind: "no_response",
    });
    await expect(service.updateBotReplyMode(replyMode)).resolves.toEqual({
      kind: "no_response",
    });
    await expect(service.deleteBot(deleteRequest)).resolves.toEqual({
      kind: "no_response",
    });
    await expect(service.registerSlackApp(slackRequest)).resolves.toEqual({
      kind: "unauthorized",
    });
    expect(run).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect(deletion).not.toHaveBeenCalled();
    expect(slack).not.toHaveBeenCalled();

    await host.tokenStore.signIn(
      { token: "verified-bearer", refreshToken: "refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();

    await service.updateBotRunSettings(runSettings);
    await service.updateBotReplyMode(replyMode);
    await service.deleteBot(deleteRequest);
    await service.registerSlackApp(slackRequest);

    expect(run).toHaveBeenCalledWith("verified-bearer", runSettings);
    expect(reply).toHaveBeenCalledWith("verified-bearer", replyMode);
    expect(deletion).toHaveBeenCalledWith("verified-bearer", deleteRequest);
    expect(slack).toHaveBeenCalledWith("verified-bearer", slackRequest);
  });

  it("rehydrates a persisted token after AuthnV3 validation succeeds", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    const seenAuthHeaders: string[] = [];
    restoreFetch = installFetch((_input, init) => {
      const headers = init === undefined ? undefined : init.headers;
      if (headers !== undefined && typeof headers.Authorization === "string") {
        seenAuthHeaders.push(headers.Authorization);
      }
      return okWithProfile();
    });

    await service.start();

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("persisted-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-1");
    expect(seenAuthHeaders).toContain("Bearer persisted-token");
  });

  it("loads the initial sign-in storage flag and does not overwrite a newer event", async () => {
    const { service, host } = makeService();
    const initialRead = Promise.withResolvers<boolean>();
    host.tokenStore.getSignInStorageLow = () => initialRead.promise;
    const events: { publish: ((low: boolean) => void) | null } = {
      publish: null,
    };
    const subscribe = host.tokenStore.subscribeSignInStorageLow.bind(
      host.tokenStore,
    );
    host.tokenStore.subscribeSignInStorageLow = (listener) => {
      events.publish = listener;
      return subscribe(listener);
    };

    const starting = service.start();
    expect(events.publish).not.toBeNull();
    events.publish?.(true);
    expect(useAuthStore.getState().signInStorageLow).toBe(true);
    initialRead.resolve(false);
    await starting;

    expect(useAuthStore.getState().signInStorageLow).toBe(true);
  });

  it("loads a pre-existing low-storage flag during service startup", async () => {
    const { service, host } = makeService();
    host.tokenStore.getSignInStorageLow = () => Promise.resolve(true);

    await service.start();

    expect(useAuthStore.getState().signInStorageLow).toBe(true);
  });

  it("fans a fake main-process pressure event to independent renderer stores", async () => {
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const listeners: Array<(low: boolean) => void> = [];
    host.tokenStore.getSignInStorageLow = () => Promise.resolve(false);
    host.tokenStore.subscribeSignInStorageLow = (listener) => {
      listeners.push(listener);
      return {
        dispose: () => listeners.splice(listeners.indexOf(listener), 1),
      };
    };

    vi.resetModules();
    const { AuthService: FirstAuthService } =
      await import("@/lib/auth/auth-service");
    const { useAuthStore: firstStore } =
      await import("@/stores/auth/auth-store");
    const first = new FirstAuthService({ runnerHost: host });
    await first.start();

    vi.resetModules();
    const { AuthService: SecondAuthService } =
      await import("@/lib/auth/auth-service");
    const { useAuthStore: secondStore } =
      await import("@/stores/auth/auth-store");
    const second = new SecondAuthService({ runnerHost: host });
    await second.start();

    expect(firstStore).not.toBe(secondStore);
    expect(listeners).toHaveLength(2);
    for (const listener of listeners) listener(true);

    expect(firstStore.getState().signInStorageLow).toBe(true);
    expect(secondStore.getState().signInStorageLow).toBe(true);
    first.dispose();
    second.dispose();
  });

  it("drops an older held account projection after a sibling switches to B", async () => {
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const mainSession = new DesktopAuthSession();
    const main = await DesktopStateTestMain.createWithSession(mainSession);
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    await seedAllAccountRoutes(main, "user-2", "saved-b");

    const first = await createProjectedTestWindow(host, main.bridge);
    const second = await createProjectedTestWindow(
      host,
      main.openWindow("window-2"),
    );
    await first.service.ingestProjectedSessionSnapshot(
      projectedSignedIn("user-1", "account-a-token"),
    );
    await vi.waitFor(() => {
      expect(first.auth.useAuthStore.getState().profile?.userId).toBe("user-1");
    });

    const holdA = Promise.withResolvers<Response>();
    const holdB = Promise.withResolvers<Response>();
    const aStarted = Promise.withResolvers<void>();
    const bStarted = Promise.withResolvers<void>();
    let bValidationCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url !== NEGOTIATED_VALIDATION_URL)
        return Promise.resolve(status(500));
      const bearer = init?.headers?.Authorization;
      if (bearer === "Bearer account-a-token") {
        aStarted.resolve();
        return holdA.promise;
      }
      if (bearer === "Bearer account-b-token") {
        bValidationCalls += 1;
        if (bValidationCalls === 1) return okWithProfileForUser("user-2");
        bStarted.resolve();
        return holdB.promise;
      }
      return okWithProfile();
    });

    const inbound: Array<Promise<void>> = [];
    const onMainChange = (snapshot: DesktopAuthSessionSnapshot): void => {
      inbound.push(
        second.service.ingestProjectedSessionSnapshot({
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
          contextMetadata: null,
          signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
        }),
      );
    };
    mainSession.on("change", onMainChange);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", onMainChange),
    );
    const stopFirstProjection = first.service.onSessionSnapshotChange(
      (snapshot) => {
        mainSession.set(desktopSnapshot(snapshot));
      },
    );
    trackedProjectionDisposers.push(() => stopFirstProjection.dispose());
    await aStarted.promise;

    await first.service.ingestProjectedSessionSnapshot(
      projectedSignedIn("user-2", "account-b-token"),
    );
    await bStarted.promise;
    holdA.resolve(await okWithProfileForUser("user-1"));
    await inbound[0];
    holdB.resolve(await okWithProfileForUser("user-2"));
    await inbound[1];

    await vi.waitFor(() => {
      expect(first.auth.useAuthStore.getState().profile?.userId).toBe("user-2");
      expect(second.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-2",
      );
      expect(first.storage.boundAccountPreferences()?.accountId).toBe("user-2");
      expect(second.storage.boundAccountPreferences()?.accountId).toBe(
        "user-2",
      );
      expect(
        first.surface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-b" });
      expect(
        second.surface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-b" });
    });
    await main.flush();
    const reopenedA = await freshAccountRecords(main, "user-1");
    const reopenedB = await freshAccountRecords(main, "user-2");
    expect(
      reopenedA?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({ version: 1, state: { selections: { surface: "saved-a" } } });
    expect(
      reopenedB?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({ version: 1, state: { selections: { surface: "saved-b" } } });
  });

  it("does not resurrect a held A projection after a sibling retires A", async () => {
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const mainSession = new DesktopAuthSession();
    mainSession.set({
      status: "signed-in",
      token: "account-a-token",
      profile: {
        userId: "user-1",
        userName: "user-1 display",
        email: "user-1@example.com",
      },
      credentialVersion: 0,
    });
    const main = await DesktopStateTestMain.createWithSession(mainSession);
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");

    const first = await createProjectedTestWindow(host, main.bridge);
    const secondBridge = main.openWindow("window-2");
    const second = await createProjectedTestWindow(host, secondBridge);

    await first.service.ingestProjectedSessionSnapshot(
      projectedSignedIn("user-1", "account-a-token"),
    );
    await vi.waitFor(() => {
      expect(first.storage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(
        first.surface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
    });

    const holdA = Promise.withResolvers<Response>();
    const aStarted = Promise.withResolvers<void>();
    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer account-a-token"
      ) {
        aStarted.resolve();
        return holdA.promise;
      }
      return okWithProfile();
    });

    const inbound: Array<Promise<void>> = [];
    const onMainChange = (snapshot: DesktopAuthSessionSnapshot): void => {
      inbound.push(
        second.service.ingestProjectedSessionSnapshot({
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
          contextMetadata: null,
          signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
        }),
      );
    };
    mainSession.on("change", onMainChange);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", onMainChange),
    );
    trackedProjectionDisposers.push(
      main.onAccountRetired((accountId) => {
        second.service.ingestAccountRetired(accountId);
      }),
    );
    const stopFirstProjection = first.service.onSessionSnapshotChange(
      (snapshot) => {
        // A signed-out snapshot is display. Retirement is the named command,
        // and only a signed-in set is a credential main can hold.
        if (snapshot.status !== "signed-in") return;
        if (snapshot.token === null || snapshot.profile === null) return;
        mainSession.set(desktopSnapshot(snapshot));
        first.service.noteDesktopCredentialVersion(
          mainSession.get().credentialVersion,
        );
      },
    );
    trackedProjectionDisposers.push(() => stopFirstProjection.dispose());
    onMainChange(mainSession.get());
    await aStarted.promise;

    await first.service.signOut();
    await inbound[1];
    await vi.waitFor(() => {
      expect(main.bridge.retireCalls).toContain("user-1");
      expect(first.storage.boundAccountPreferences()).toBeNull();
      expect(second.storage.boundAccountPreferences()).toBeNull();
    });
    holdA.resolve(await okWithProfileForUser("user-1"));
    await inbound[0];

    expect(first.auth.useAuthStore.getState().status).toBe("signed-out");
    expect(second.auth.useAuthStore.getState().status).toBe("signed-out");
    expect(first.auth.useAuthStore.getState().profile).toBeNull();
    expect(second.auth.useAuthStore.getState().profile).toBeNull();
    expect(second.storage.boundAccountPreferences()).toBeNull();
    await main.flush();
    const reopenedA = await freshAccountRecords(main, "user-1");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(reopenedA?.records[key]?.value ?? null).toBeNull();
    }
  });

  it("does not sign out an unverified sibling for a failed-attempt snapshot, and does not retire A", async () => {
    vi.useFakeTimers();
    const { host } = makeService();
    const { main, window } = await createAccountAWindowFixture(host);
    const current = window.auth.useAuthStore.getState();
    if (current.profile === null || current.contextMetadata === null) {
      throw new Error("the restored A session has no local identity");
    }
    current.setUnverifiedSession(current.profile, current.contextMetadata);

    await window.service.ingestProjectedSessionSnapshot({
      status: "signed-out",
      token: null,
      profile: null,
      contextMetadata: null,
      signedOutCause: null,
    });
    expect(window.auth.useAuthStore.getState().status).toBe("unverified");
    expect(
      window.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });

    // The unverified session is a live context. A failed attempt elsewhere
    // does not sign it out, and it does not retire the account.
    await window.service.ingestProjectedSessionSnapshot({
      status: "signed-out",
      token: null,
      profile: null,
      contextMetadata: null,
      signedOutCause: "attempt-failed",
    });
    expect(window.auth.useAuthStore.getState().status).toBe("unverified");
    expect(window.auth.useAuthStore.getState().signedOutCause).toBeNull();
    expect(window.storage.boundAccountPreferences()?.accountId).toBe("user-1");
    expect(
      window.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(main.bridge.retireCalls).toEqual([]);

    await main.flush();
    const reopened = await freshAccountRecords(main, "user-1");
    expect(
      reopened?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({ version: 1, state: { selections: { surface: "saved-a" } } });
  });

  it("retires a held failed attempt when a sibling raises the named retirement", async () => {
    vi.useFakeTimers();
    const { host } = makeService();
    const { main, mainSession, window } =
      await createAccountAWindowFixture(host);
    // A live window ignores an inbound failed-attempt snapshot. The hold is
    // this window's own failed attempt, which keeps the account bound.
    await window.service.signIn();
    host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(window.auth.useAuthStore.getState().signedOutCause).toBe(
        "attempt-failed",
      );
    });
    expect(window.storage.boundAccountPreferences()?.accountId).toBe("user-1");

    // A sibling's signed-out snapshot is display and deletes nothing. The
    // named command is what retires the held account.
    await main.bridge.retireAccount({
      requestId: "sibling-named-retirement",
      accountId: "user-1",
      credentialVersion: mainSession.get().credentialVersion,
    });
    window.service.ingestAccountRetired("user-1");
    await vi.waitFor(() => {
      expect(window.auth.useAuthStore.getState().signedOutCause).toBe(
        "retired",
      );
      expect(window.storage.boundAccountPreferences()).toBeNull();
      expect(main.bridge.retireCalls).toContain("user-1");
    });
    await main.flush();
    const reopened = await freshAccountRecords(main, "user-1");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(reopened?.records[key]?.value ?? null).toBeNull();
    }
  });

  it("retires a held failed attempt when the credentials file disappears", async () => {
    vi.useFakeTimers();
    const { host } = makeService();
    const { main, window } = await createAccountAWindowFixture(host);
    // A live window ignores an inbound failed-attempt snapshot. The hold is
    // this window's own failed attempt, which keeps the account bound.
    await window.service.signIn();
    host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(window.auth.useAuthStore.getState().signedOutCause).toBe(
        "attempt-failed",
      );
    });

    await host.tokenStore.delete();
    await vi.waitFor(() => {
      expect(window.auth.useAuthStore.getState().signedOutCause).toBe(
        "retired",
      );
      expect(window.storage.boundAccountPreferences()).toBeNull();
      expect(main.bridge.retireCalls).toContain("user-1");
    });
    await main.flush();
    const reopened = await freshAccountRecords(main, "user-1");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(reopened?.records[key]?.value ?? null).toBeNull();
    }
  });

  it("keeps two windows aligned through a failed attempt, sign-out, and account switch", async () => {
    vi.useFakeTimers();
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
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
        userName: "Test User",
        email: "test@example.com",
      },
      credentialVersion: 0,
    });
    const main = await DesktopStateTestMain.createWithSession(mainSession);
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    await seedAllAccountRoutes(main, "user-2", "saved-b");

    vi.resetModules();
    const firstAuth = await import("@/lib/auth/auth-service");
    const firstStore = await import("@/stores/auth/auth-store");
    const firstSurface =
      await import("@/stores/host/surface-host-selection-store");
    const firstStorage = await import("@/lib/persist/preference-storage");
    const firstEdge = await import("@/providers/account-preference-edge");
    const firstStaging =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const firstStagingBridge =
      await import("@/providers/worktree-intent-staging-persist-lifecycle-bridge");
    const first = trackService(new firstAuth.AuthService({ runnerHost: host }));
    await first.start();
    await firstStorage.openDesktopPreferences(main.bridge);
    trackedProjectionDisposers.push(
      firstEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );

    vi.resetModules();
    const secondAuth = await import("@/lib/auth/auth-service");
    const secondStore = await import("@/stores/auth/auth-store");
    const secondSurface =
      await import("@/stores/host/surface-host-selection-store");
    const secondStorage = await import("@/lib/persist/preference-storage");
    const secondEdge = await import("@/providers/account-preference-edge");
    const secondStaging =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const secondStagingBridge =
      await import("@/providers/worktree-intent-staging-persist-lifecycle-bridge");
    const second = trackService(
      new secondAuth.AuthService({ runnerHost: host }),
    );
    await second.start();
    await secondStorage.openDesktopPreferences(main.openWindow("window-2"));
    trackedProjectionDisposers.push(
      secondEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );

    mainSession.on("change", (snapshot) => {
      const projected: AuthSessionSnapshot = {
        status: snapshot.status,
        token: snapshot.token,
        profile:
          snapshot.profile === null
            ? null
            : {
                ...snapshot.profile,
                avatarUrl: null,
              },
        contextMetadata: null,
        signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
      };
      void second.ingestProjectedSessionSnapshot(projected);
    });
    trackedProjectionDisposers.push(
      main.onAccountRetired((accountId) => {
        second.ingestAccountRetired(accountId);
      }),
    );
    first.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "signing-in") {
        second.ingestPresentation({ kind: "signing-in" });
        return;
      }
      if (
        snapshot.status === "signed-out" &&
        snapshot.signedOutCause === "attempt-failed"
      ) {
        second.ingestPresentation({ kind: "attempt-failed" });
        return;
      }
      // Signed-out is not a credential write. The named retirement ends main.
      if (snapshot.status !== "signed-in") return;
      if (snapshot.token === null || snapshot.profile === null) return;
      mainSession.set({
        status: "signed-in",
        token: snapshot.token,
        profile: {
          userId: snapshot.profile.userId,
          userName: snapshot.profile.userName,
          email: snapshot.profile.email,
        },
        credentialVersion: 0,
      });
      first.noteDesktopCredentialVersion(mainSession.get().credentialVersion);
    });

    const assertWindowsMatch = (expected: {
      readonly status: string;
      readonly signedOutCause: string | null;
      readonly userId: string | null;
      readonly boundAccount: string | null;
    }): void => {
      const firstSnapshot = first.getCurrentSessionSnapshot();
      const secondSnapshot = second.getCurrentSessionSnapshot();
      const firstState = {
        status: firstStore.useAuthStore.getState().status,
        signedOutCause: firstStore.useAuthStore.getState().signedOutCause,
        userId: firstStore.useAuthStore.getState().profile?.userId ?? null,
        boundAccount: firstStorage.boundAccountPreferences()?.accountId ?? null,
      };
      const secondState = {
        status: secondStore.useAuthStore.getState().status,
        signedOutCause: secondStore.useAuthStore.getState().signedOutCause,
        userId: secondStore.useAuthStore.getState().profile?.userId ?? null,
        boundAccount:
          secondStorage.boundAccountPreferences()?.accountId ?? null,
      };
      expect(firstSnapshot.status).toBe(expected.status);
      expect(secondSnapshot.status).toBe(expected.status);
      expect(firstState).toEqual(expected);
      expect(secondState).toEqual(expected);
    };

    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().status).toBe("signed-in");
      expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
      expect(firstStorage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(
        firstSurface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
      expect(
        secondSurface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
    });

    render(
      createElement(
        firstStagingBridge.WorktreeIntentStagingPersistLifecycleBridge,
        {
          children: createElement("div"),
        },
      ),
    );
    render(
      createElement(
        secondStagingBridge.WorktreeIntentStagingPersistLifecycleBridge,
        {
          children: createElement("div"),
        },
      ),
    );
    const stagingKey: WorktreeStagingKey = {
      surface: "landing",
      hostId: null,
      draftId: "auth-window-signout",
    };
    const stagingIntent: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo-auth-window-signout",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    act(() =>
      firstStaging.useWorktreeIntentStagingStore
        .getState()
        .setIntent(stagingKey, stagingIntent),
    );
    act(() =>
      secondStaging.useWorktreeIntentStagingStore
        .getState()
        .setIntent(stagingKey, stagingIntent),
    );
    const stagingBucket = await import("@/lib/persist/keys");
    const persistedStagingKey =
      stagingBucket.worktreeIntentStagingKey("user-1");
    expect(localStorage.getItem(persistedStagingKey)).not.toBeNull();
    expect(firstStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
    const admissionA = main.admissions.current();
    expect(admissionA.accountId).toBe("user-1");

    await first.signIn();
    expect(main.admissions.current()).toEqual(admissionA);
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().signedOutCause).toBe(
        "attempt-failed",
      );
      // The sibling kept a live session. The failed attempt clears its pending
      // signing-in and does not sign that session out.
      expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
    });
    expect(main.admissions.current()).toEqual(admissionA);
    const preservedA = await freshAccountRecords(main, "user-1");
    expect(main.bridge.retireCalls).toEqual([]);
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      preservedA?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({
      version: 1,
      state: { selections: { surface: "saved-a" } },
    });
    expect(firstStore.useAuthStore.getState().status).toBe("signed-out");
    expect(firstStorage.boundAccountPreferences()?.accountId).toBe("user-1");
    expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().status).toBe("signed-in");
      expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
    });
    const recoveredA = await freshAccountRecords(main, "user-1");
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      recoveredA?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({
      version: 1,
      state: { selections: { surface: "saved-a" } },
    });
    assertWindowsMatch({
      status: "signed-in",
      signedOutCause: null,
      userId: "user-1",
      boundAccount: "user-1",
    });
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });

    await act(async () => {
      await first.signOut();
    });
    await vi.waitFor(() => {
      expect(secondStore.useAuthStore.getState().status).toBe("signed-out");
      expect(secondStore.useAuthStore.getState().signedOutCause).toBe(
        "retired",
      );
      expect(firstStorage.boundAccountPreferences()).toBeNull();
      expect(secondStorage.boundAccountPreferences()).toBeNull();
    });
    assertWindowsMatch({
      status: "signed-out",
      signedOutCause: "retired",
      userId: null,
      boundAccount: null,
    });
    await vi.waitFor(() => {
      expect(localStorage.getItem(persistedStagingKey)).toBeNull();
      expect(firstStaging.readStagedWorktreeIntent(stagingKey)).toBeNull();
      expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toBeNull();
    });
    await main.flush();
    const retiredA = await freshAccountRecords(main, "user-1");
    expect(main.bridge.retireCalls).toContain("user-1");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(retiredA?.records[key]?.value ?? null).toBeNull();
    }

    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await first.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "account-a-retry-token",
      refreshToken: "account-a-retry-refresh",
    });
    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().status).toBe("signed-in");
      expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
    });

    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer account-b-token"
      ) {
        return okWithProfileForUser("user-2");
      }
      return okWithProfile();
    });
    await first.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "account-b-token",
      refreshToken: "account-b-refresh",
    });
    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().profile?.userId).toBe("user-2");
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-2",
      );
      expect(firstStorage.boundAccountPreferences()?.accountId).toBe("user-2");
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-2");
    });
    assertWindowsMatch({
      status: "signed-in",
      signedOutCause: null,
      userId: "user-2",
      boundAccount: "user-2",
    });
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-b" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-b" });
  });

  it("keeps A admitted when W2 cannot read the shared credentials file at startup", async () => {
    vi.useFakeTimers();
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    restoreFetch = installFetch(() =>
      Promise.reject(new Error("authn is unavailable")),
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
    vi.resetModules();
    const firstAuth = await import("@/lib/auth/auth-service");
    const firstStore = await import("@/stores/auth/auth-store");
    const firstSurface =
      await import("@/stores/host/surface-host-selection-store");
    const firstStorage = await import("@/lib/persist/preference-storage");
    const firstEdge = await import("@/providers/account-preference-edge");
    const first = trackService(new firstAuth.AuthService({ runnerHost: host }));
    const firstStarting = first.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await firstStarting;
    await firstStorage.openDesktopPreferences(main.bridge);
    trackedProjectionDisposers.push(
      firstEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );
    const firstWindow: ProjectedTestWindow = {
      service: first,
      auth: firstStore,
      surface: firstSurface,
      storage: firstStorage,
    };
    expect(firstWindow.auth.useAuthStore.getState().status).toBe("unverified");

    const firstToMain = first.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => firstToMain.dispose());

    vi.resetModules();
    const secondAuth = await import("@/lib/auth/auth-service");
    const secondStore = await import("@/stores/auth/auth-store");
    const secondSurface =
      await import("@/stores/host/surface-host-selection-store");
    const secondStorage = await import("@/lib/persist/preference-storage");
    const secondEdge = await import("@/providers/account-preference-edge");
    const second = trackService(
      new secondAuth.AuthService({ runnerHost: host }),
    );
    await secondStorage.openDesktopPreferences(main.openWindow("window-2-eio"));
    trackedProjectionDisposers.push(
      secondEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );

    const mainToWindows = (snapshot: DesktopAuthSessionSnapshot): void => {
      const projected: AuthSessionSnapshot = {
        status: snapshot.status,
        token: snapshot.token,
        profile:
          snapshot.profile === null
            ? null
            : { ...snapshot.profile, avatarUrl: null },
        contextMetadata: null,
        signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
      };
      void first.ingestProjectedSessionSnapshot(projected);
      void second.ingestProjectedSessionSnapshot(projected);
    };
    mainSession.on("change", mainToWindows);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", mainToWindows),
    );
    const secondToMain = second.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => secondToMain.dispose());

    const get = host.tokenStore.get.bind(host.tokenStore);
    let failFirstRead = true;
    vi.spyOn(host.tokenStore, "get").mockImplementation(async () => {
      if (failFirstRead) {
        failFirstRead = false;
        throw Object.assign(new Error("credentials read failed"), {
          code: "EIO",
        });
      }
      return get();
    });
    const admissionA = main.admissions.current();
    await second.start();

    expect(secondStore.useAuthStore.getState().status).toBe("signed-out");
    expect(secondStore.useAuthStore.getState().signedOutCause).toBe(
      "unclassified",
    );
    expect(second.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
    expect(firstWindow.auth.useAuthStore.getState().status).toBe("unverified");
    expect(firstWindow.auth.useAuthStore.getState().profile?.userId).toBe(
      "user-1",
    );
    expect(firstWindow.storage.boundAccountPreferences()?.accountId).toBe(
      "user-1",
    );
    expect(
      firstWindow.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(main.admissions.current()).toEqual(admissionA);
    expect(main.bridge.retireCalls).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await vi.waitFor(() => {
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(
        secondSurface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
      expect(
        secondStore.useAuthStore.getState().status === "unverified" ||
          secondStore.useAuthStore.getState().status === "signed-in",
      ).toBe(true);
    });
    expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
    const reopened = await freshAccountRecords(main, "user-1");
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(reopened?.records[key]?.value).not.toBeNull();
    }
    expect(main.admissions.current()).toEqual(admissionA);
    expect(main.bridge.retireCalls).toEqual([]);

    expect(firstWindow.auth.useAuthStore.getState().status).toBe("unverified");
  });

  it("publishes the unclassified default when a window subscribes before reading credentials", async () => {
    vi.resetModules();
    const authModule = await import("@/lib/auth/auth-service");
    const authStore = await import("@/stores/auth/auth-store");
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const service = new authModule.AuthService({ runnerHost: host });
    const snapshots: Array<AuthSessionSnapshot> = [];
    const subscription = service.onSessionSnapshotChange((snapshot) =>
      snapshots.push(snapshot),
    );

    expect(authStore.useAuthStore.getState().signedOutCause).toBe(
      "unclassified",
    );
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.signedOutCause).toBe("unclassified");

    subscription.dispose();
    service.dispose();
  });

  it("keeps a mounted sibling's staging bucket through a batched failed-attempt projection", async () => {
    vi.useFakeTimers();
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const {
      main,
      mainSession,
      window: first,
    } = await createAccountAWindowFixture(host);

    const firstToMain = first.service.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => firstToMain.dispose());

    vi.resetModules();
    const secondAuth = await import("@/lib/auth/auth-service");
    const secondStore = await import("@/stores/auth/auth-store");
    const secondStorage = await import("@/lib/persist/preference-storage");
    const secondEdge = await import("@/providers/account-preference-edge");
    const secondStaging =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const secondBridge =
      await import("@/providers/worktree-intent-staging-persist-lifecycle-bridge");
    const second = trackService(
      new secondAuth.AuthService({ runnerHost: host }),
    );
    await secondStorage.openDesktopPreferences(
      main.openWindow("window-2-staging"),
    );
    trackedProjectionDisposers.push(
      secondEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );
    const mainToWindows = (snapshot: DesktopAuthSessionSnapshot): void => {
      const projected: AuthSessionSnapshot = {
        status: snapshot.status,
        token: snapshot.token,
        profile:
          snapshot.profile === null
            ? null
            : { ...snapshot.profile, avatarUrl: null },
        contextMetadata: null,
        signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
      };
      void first.service.ingestProjectedSessionSnapshot(projected);
      void second.ingestProjectedSessionSnapshot(projected);
    };
    mainSession.on("change", mainToWindows);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", mainToWindows),
    );
    const secondToMain = second.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => secondToMain.dispose());
    await second.start();

    const renderedStatuses: string[] = [];
    function StatusProbe(): null {
      renderedStatuses.push(secondStore.useAuthStore((state) => state.status));
      return null;
    }
    render(
      createElement(secondBridge.WorktreeIntentStagingPersistLifecycleBridge, {
        children: createElement(StatusProbe),
      }),
    );
    const stagingKey: WorktreeStagingKey = {
      surface: "landing",
      hostId: null,
      draftId: "failed-attempt-projection",
    };
    const stagingIntent: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo-failed-attempt-projection",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    act(() =>
      secondStaging.useWorktreeIntentStagingStore
        .getState()
        .setIntent(stagingKey, stagingIntent),
    );
    const keyBuilder = await import("@/lib/persist/keys");
    const bucketKey = keyBuilder.worktreeIntentStagingKey("user-1");
    const savedBucket = localStorage.getItem(bucketKey);
    expect(savedBucket).not.toBeNull();

    await act(async () => {
      await first.service.signIn();
      host.deviceFlow.emitResult({ kind: "error" });
    });

    // The sibling never rendered the attempt, so a failed attempt must not
    // sign it out or touch the staging bucket it is showing.
    expect(first.auth.useAuthStore.getState().signedOutCause).toBe(
      "attempt-failed",
    );
    expect(renderedStatuses).not.toContain("signing-in");
    expect(renderedStatuses).not.toContain("signed-out");
    expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
    expect(localStorage.getItem(bucketKey)).toBe(savedBucket);
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );

    await vi.advanceTimersByTimeAsync(1_000);
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await vi.waitFor(() => {
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
    });
    expect(localStorage.getItem(bucketKey)).toBe(savedBucket);
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
  });

  it("applies and clears a reserve-pressure event while keeping the live session", async () => {
    const { service, host } = makeService();
    const events: { publish: ((low: boolean) => void) | null } = {
      publish: null,
    };
    const subscribe = host.tokenStore.subscribeSignInStorageLow.bind(
      host.tokenStore,
    );
    host.tokenStore.subscribeSignInStorageLow = (listener) => {
      events.publish = listener;
      return subscribe(listener);
    };
    await service.start();
    await deviceSignIn(service, host, "storage-flag-token");

    events.publish?.(true);
    expect(useAuthStore.getState().signInStorageLow).toBe(true);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe(
      "storage-flag-token",
    );

    events.publish?.(false);
    expect(useAuthStore.getState().signInStorageLow).toBe(false);
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("refreshes and refetches when a running desktop session predates tracking", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "legacy-token", refreshToken: "legacy-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    restoreFetch();
    const seenSessionBearers: string[] = [];
    const seenRefreshBodies: unknown[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        const bearer = init?.headers?.Authorization ?? "";
        seenSessionBearers.push(bearer);
        if (bearer === "Bearer legacy-token") {
          return okWithSessions([]);
        }
        return okWithSessions([
          {
            familyId: "family-desktop",
            clientKind: "desktop",
            displayLabel: "Desktop app",
            platform: "macOS",
            appVersion: null,
            location: null,
            createdAt: "2026-07-30T10:00:00.000Z",
            lastSeenAt: "2026-07-30T10:00:00.000Z",
            revoked: false,
            revokedAt: null,
            revokedBy: null,
            current: true,
          },
        ]);
      }
      if (url === REFRESH_URL) {
        const body: unknown =
          typeof init?.body === "string" ? JSON.parse(init.body) : null;
        seenRefreshBodies.push(body);
        return okWithRefreshToken("tracked-token");
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    const response = await service.fetchUserSessions(liveQuerySignal());

    expect(response?.sessions).toEqual([
      expect.objectContaining({
        familyId: "family-desktop",
        clientKind: "desktop",
        current: true,
      }),
    ]);
    expect(seenSessionBearers).toEqual([
      "Bearer legacy-token",
      "Bearer tracked-token",
    ]);
    expect(seenRefreshBodies).toEqual([
      { refreshToken: "legacy-refresh", clientKind: "desktop" },
    ]);
  });

  it("does not repeat the repair refresh on a later poll when the session still cannot be identified", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "legacy-token", refreshToken: "legacy-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    restoreFetch();
    const seenSessionBearers: string[] = [];
    const refreshCalls: string[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        seenSessionBearers.push(init?.headers?.Authorization ?? "");
        // Simulates a session that never becomes identifiable: every list,
        // including one right after a repair refresh, comes back empty.
        return okWithSessions([]);
      }
      if (url === REFRESH_URL) {
        refreshCalls.push(String(init?.headers?.Authorization));
        return okWithRefreshToken(`repaired-${refreshCalls.length}`);
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    // First poll: repair is attempted once, then the unrepaired listing
    // still surfaces the error so the caller/UI can report the problem.
    await expect(service.fetchUserSessions(liveQuerySignal())).rejects.toThrow(
      "Couldn't register this signed-in session yet.",
    );
    expect(refreshCalls).toHaveLength(1);

    // A later poll (every 30s, or on window focus) with the SAME
    // now-current bearer must not re-spend another refresh rotation or
    // throw indefinitely; it returns the unidentified listing instead.
    await expect(service.fetchUserSessions(liveQuerySignal())).resolves.toEqual(
      {
        sessions: [],
      },
    );
    expect(refreshCalls).toHaveLength(1);
    expect(seenSessionBearers).toEqual([
      "Bearer legacy-token",
      "Bearer repaired-1",
      "Bearer repaired-1",
    ]);
  });

  it("does not spend the repair refresh rotation for a read cancelled while the list is in flight", async () => {
    // Identity fencing cannot cover this on its own: a revoke invalidating the
    // panel query, an unmount, or a focus refetch superseding the 30s poll all
    // leave the SAME account signed in, so every authority check still passes.
    // Only the query's signal says nobody is waiting - and the repair below
    // spends a single-use, cross-process refresh rotation.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "legacy-token", refreshToken: "legacy-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    restoreFetch();
    const listRequest = createDeferredResponse();
    const refreshCalls: string[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        return listRequest.promise;
      }
      if (url === REFRESH_URL) {
        refreshCalls.push(String(init?.headers?.Authorization));
        return okWithRefreshToken("repaired-1");
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    const controller = new AbortController();
    const pending = service.fetchUserSessions(controller.signal);
    controller.abort();

    // The listing lands needing repair - an empty list for a pre-tracking
    // credential is exactly the shape that would otherwise rotate.
    listRequest.resolve(await okWithSessions([]));

    await expect(pending).rejects.toThrow();
    expect(refreshCalls).toEqual([]);
  });

  it("refuses all three link-login calls from an unverified session WITHOUT reaching the runner host", async () => {
    vi.useFakeTimers();
    // These three arrived with OSS `main`, where `this.currentBearer !== null`
    // WAS a correct verdict check: on main a present bearer is a confirmed one,
    // because no state existed in which a bearer is present and unconfirmed.
    // `unverified` is precisely that state, so this branch's own change
    // falsified main's gate rather than main failing to meet a new policy.
    //
    // Two of the three are the APPROVAL side of linking another device to the
    // account. An unconfirmed bearer here does not leak a read - it admits a
    // new device. A token revoked an hour ago satisfies a non-null check.
    //
    // Asserted on the MECHANISM: the runner-host method must never be called.
    // Asserting only the returned `kind` would still pass if a future refactor
    // called the host and discarded its answer, which is the egress this exists
    // to prevent.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stored-token", refreshToken: "stored-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    restoreFetch = installFetch(() =>
      Promise.reject(new Error("authn unreachable")),
    );

    await startWithRetriesElapsed(service);
    expect(useAuthStore.getState().status).toBe("unverified");
    // Non-vacuity: the session really does hold a bearer, so a non-null check
    // would have passed and these refusals are not "there was nothing to send".
    expect(service.getCurrentSessionSnapshot().token).toBe("stored-token");

    const mintSpy = vi.spyOn(host, "mintLinkLoginCode");
    const statusSpy = vi.spyOn(host, "linkLoginStatus");
    const respondSpy = vi.spyOn(host, "respondLinkLogin");

    const mint = await service.mintLinkLoginCode(liveQuerySignal());
    const linkStatus = await service.fetchLinkLoginStatus(
      "code-1",
      liveQuerySignal(),
    );
    const respond = await service.respondLinkLogin("code-1", true);

    // THE MECHANISM FIRST, so a red names it. Ablating the gate makes these
    // calls reach the host, and the returned kind changes too - if the kind
    // assertions came first the red would say "network-error, expected
    // unauthorized", which is a true statement about a downstream effect and
    // not the sentence this test is named after.
    expect(mintSpy).not.toHaveBeenCalled();
    expect(statusSpy).not.toHaveBeenCalled();
    expect(respondSpy).not.toHaveBeenCalled();
    // ...and the refusal is the documented one, so a future refactor that
    // reaches the host and discards its answer fails on the spies above rather
    // than passing on these.
    expect(mint).toEqual({ kind: "unauthorized" });
    expect(linkStatus).toEqual({ kind: "unauthorized" });
    expect(respond).toEqual({ kind: "unauthorized" });
    // Reading from an unverified session must not itself change it.
    expect(useAuthStore.getState().status).toBe("unverified");
  });

  it("does not spend the repair refresh rotation when fetchUserSessions is read from an unverified (no-verdict) session", async () => {
    vi.useFakeTimers();
    // `unverified` holds a REAL bearer read off disk - the whole point of
    // the local-admission ticket - so `captureLiveSessionAuthority()` (and
    // `isLiveSessionAuthority`) return non-null/true here exactly as they do
    // once signed in: nothing downstream of `cloudBearer()`'s gate can tell
    // the difference on its own. `fetchUserSessions` begins with
    // `this.cloudBearer() === null` for exactly this reason - without it, a
    // Devices & Sessions panel poll (every 30s) reached while `unverified`
    // would fall through to the SAME repair path a signed-in reader hits
    // (see "refreshes and refetches when a running desktop session predates
    // tracking" above), spending a single-use `/api/v3/auth/refresh`
    // rotation that belongs to the recovery loop's own backoff.
    //
    // Asserted on the SPEND itself (a spy on the mock's own `rotate`, the
    // exact seam `AuthTokenStore.rotate` / `forceRefreshExpectedSession`
    // call through) rather than on an absence of some downstream effect -
    // a fetch count can read zero for an unrelated reason, but this spy
    // is wired to the one function a locked rotate can possibly reach.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stored-token", refreshToken: "stored-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    restoreFetch = installFetch(() =>
      Promise.reject(new Error("authn unreachable")),
    );

    await startWithRetriesElapsed(service);
    expect(useAuthStore.getState().status).toBe("unverified");

    restoreFetch();
    const rotateSpy = vi.spyOn(host.tokenStore, "rotate");
    const sessionsRequests: string[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        sessionsRequests.push(String(init?.headers?.Authorization));
        // The exact response shape that - from a SIGNED-IN reader - drives
        // the repair path straight into a rotate (see the sibling tests
        // above): no identified current session in the list.
        return okWithSessions([]);
      }
      if (url === REFRESH_URL) {
        // Reachable ONLY through a spent rotation. Answering it at all
        // would let a broken gate pass by accident (a bearer-less caller
        // could never reach this URL either way) - the `rotateSpy`
        // assertion below is what actually pins the gate.
        return okWithRefreshToken("must-not-be-minted");
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    // Settle the promise WITHOUT asserting on how it settled, so the spy
    // assertion below is the first thing that can fail. Ablate the gate and
    // production reaches the repair path, spends the rotate, and then throws
    // ("Couldn't register this signed-in session yet.") - so an
    // `await expect(...).rejects` here would report the THROW as the red, one
    // step downstream of the sentence this test is named after. Worse, it
    // would be a false red on correct code: the green path never reaches that
    // throw, so asserting a rejection would fail on a tree with no defect.
    let threw = false;
    const result = await service
      .fetchUserSessions(liveQuerySignal())
      .catch(() => {
        threw = true;
        return null;
      });

    // THE MECHANISM: the single-use refresh rotation was never spent. First,
    // so the ablation's red names this and not the throw behind it.
    expect(rotateSpy).not.toHaveBeenCalled();
    // ...and the green path really does return rather than throwing, so the
    // `catch` above can never hide a regression into that repair path.
    expect(threw).toBe(false);
    expect(result).toBeNull();
    // The list read itself never went out either - `unverified` holds no
    // verdict to read a session list FOR.
    expect(sessionsRequests).toEqual([]);
    // Reading from an unverified session must not itself change it.
    expect(useAuthStore.getState().status).toBe("unverified");
  });

  it("rotates the live lease in place when a snapshot re-signs-in the SAME user", async () => {
    // "Same user => same context object" is load-bearing beyond this file:
    // the remote-session cache keys its auth epoch on the lease SOURCE, and
    // stream owners do not rebuild transports on a same-user event. Minting a
    // fresh context here would retire the epoch under every live remote
    // session while its holders keep using it, then duplicate the physical
    // connection on the next acquire. The cross-window snapshot projection is
    // one of the two paths that used to sidestep the same-user rotate.
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "user-1-token");

    const provider = service.getRequestContextProvider();
    const contextBefore = provider.current();
    expect(contextBefore).not.toBeNull();

    // The desktop windows-bridge projection: a sibling window signed in and
    // pushed its persisted snapshot. Same user, newer token.
    await service.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: "user-1-newer-token",
      profile: {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      contextMetadata: null,
      signedOutCause: null,
    });
    expect(service.getCurrentSessionSnapshot().token).toBe(
      "user-1-newer-token",
    );

    // The SAME context object carries on with the rotated bearer - not an
    // aborted predecessor plus a freshly-minted successor.
    expect(provider.current()).toBe(contextBefore);
  });

  it("drops an account A session-list response that resolves after account B replaces it", async () => {
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "account-a-token");

    const initialList = createDeferredResponse();
    let initialListCalls = 0;
    const seenSessionBearers: string[] = [];
    const refreshCalls: string[] = [];
    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        initialListCalls += 1;
        seenSessionBearers.push(init?.headers?.Authorization ?? "");
        return initialList.promise;
      }
      if (url === REFRESH_URL) {
        refreshCalls.push(String(init?.headers?.Authorization));
        return okWithRefreshToken("unexpected-account-a-rotation");
      }
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer account-b-token"
      ) {
        return okWithProfileForUser("user-2");
      }
      return status(500);
    });

    const staleList = service.fetchUserSessions(liveQuerySignal());
    await vi.waitFor(() => {
      expect(initialListCalls).toBe(1);
    });

    const generationBeforeProjection = service.getIdentityGeneration();
    service.applyExternalSession(
      externalSessionForUser("user-2", "account-b-token"),
    );
    expect(service.getIdentityGeneration()).toBe(generationBeforeProjection);
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");

    initialList.resolve(await okWithSessions([]));

    await expect(staleList).resolves.toBeNull();
    expect(seenSessionBearers).toEqual(["Bearer account-a-token"]);
    expect(refreshCalls).toEqual([]);
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    const stored = await host.tokenStore.get();
    expect(stored?.token).toBe("account-a-token");
    expect(stored?.user.id).toBe("user-1");
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("drops a repaired account A session-list response after account B replaces it", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const repairedList = createDeferredResponse();
    const refreshResponse = createDeferredResponse();
    const seenSessionBearers: string[] = [];
    const seenRefreshTokens: string[] = [];
    restoreFetch();
    restoreFetch = installFetch(
      repairedRaceFetch(
        repairedList,
        refreshResponse,
        seenSessionBearers,
        seenRefreshTokens,
      ),
    );

    const staleList = service.fetchUserSessions(liveQuerySignal());
    await vi.waitFor(() => {
      expect(seenRefreshTokens).toEqual(["account-a-refresh"]);
    });

    refreshResponse.resolve(
      await okWithRefreshToken("account-a-rotated-token"),
    );
    await vi.waitFor(() => {
      expect(seenSessionBearers).toEqual([
        "Bearer account-a-token",
        "Bearer account-a-rotated-token",
      ]);
    });

    await service.signOut();
    await deviceSignIn(service, host, "account-b-token");
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");

    repairedList.resolve(
      await okWithSessions([
        {
          familyId: "account-a-family",
          clientKind: "desktop",
          displayLabel: "Account A desktop",
          platform: "macOS",
          appVersion: null,
          location: null,
          createdAt: "2026-07-30T10:00:00.000Z",
          lastSeenAt: "2026-07-30T10:00:00.000Z",
          revoked: false,
          revokedAt: null,
          revokedBy: null,
          current: true,
        },
      ]),
    );

    await expect(staleList).resolves.toBeNull();
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    const stored = await host.tokenStore.get();
    expect(stored?.token).toBe("account-b-token");
    expect(stored?.user.id).toBe("user-2");
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("does not drive auth transitions when disposed during startup validation", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    const deferred = createDeferredResponse();
    restoreFetch = installFetch(() => deferred.promise);

    const startPromise = service.start();
    service.dispose();
    deferred.resolve(new Response(null, { status: 401 }));

    await expect(startPromise).resolves.toBeUndefined();
    expect(useAuthStore.getState().status).toBe("signed-out");
  });

  it("publishes a live RequestContext through getRequestContextProvider() after sign-in", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const provider = service.getRequestContextProvider();
    const ctx = provider.current();
    expect(ctx).not.toBeNull();
    expect(ctx?.identity.userId).toBe("user-1");
    expect(ctx?.credentials.getBearerToken()).toBe("persisted-token");
    expect(ctx?.origin).toBe("renderer");
  });

  it("emits null on the provider when the user signs out", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const events: Array<string | null> = [];
    service
      .getRequestContextProvider()
      .onChange((ctx) => events.push(ctx?.identity.userId ?? null));

    await service.signOut();

    expect(service.getRequestContextProvider().current()).toBeNull();
    expect(events).toContain(null);
  });

  it("rotates the active context's credential lease in place on same-user refresh (no provider re-emit)", async () => {
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "old-token");

    const provider = service.getRequestContextProvider();
    const ctxBefore = provider.current();
    expect(ctxBefore).not.toBeNull();

    const reemits: Array<string | null> = [];
    provider.onChange((ctx) => reemits.push(ctx?.identity.userId ?? null));

    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer old-token"
      ) {
        return status(401);
      }
      if (
        url === REFRESH_URL &&
        init?.headers?.Authorization === "Bearer old-token"
      ) {
        return okWithRefreshToken("rotated-token");
      }
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer rotated-token"
      ) {
        return okWithProfile();
      }
      return status(500);
    });

    const outcome = await service.revalidateCurrentContext();
    expect(outcome?.kind).toBe("valid");

    const ctxAfter = provider.current();
    expect(ctxAfter).toBe(ctxBefore);
    expect(ctxAfter?.credentials.getBearerToken()).toBe("rotated-token");
    expect(reemits).toEqual([]);
    expect(service.getCurrentSessionSnapshot().token).toBe("rotated-token");
  });

  it("proactively refreshes the bearer on OS resume when the token is inside the lead window", async () => {
    const { service, host } = makeService();
    // 5m of life left → inside the ~10m proactive lead window. During a sleep
    // the scheduler's monotonic timer is frozen, so without a wake hook this
    // bearer would rot; the OS resume signal must drive an immediate refresh.
    const nearExpiry = jwtExpiringInMs(5 * 60_000);
    await host.tokenStore.signIn(
      { token: nearExpiry, refreshToken: `${nearExpiry}-refresh` },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe(nearExpiry);

    const provider = service.getRequestContextProvider();
    const ctxBefore = provider.current();
    const rotated = jwtExpiringInMs(4 * 60 * 60_000);
    const refreshAuth: string[] = [];
    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshAuth.push(String(init?.headers?.Authorization));
        return okWithRefreshToken(rotated);
      }
      return okWithProfile();
    });

    // Electron powerMonitor resume bridged through the runner host.
    host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });

    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe(rotated);
    });
    expect(refreshAuth).toEqual([`Bearer ${nearExpiry}`]);
    // Same-user rotation mutates the existing context's lease in place.
    expect(provider.current()).toBe(ctxBefore);
    expect(provider.current()?.credentials.getBearerToken()).toBe(rotated);
  });

  it("does not refresh on OS resume when the bearer is still well within its TTL", async () => {
    const { service, host } = makeService();
    const farExpiry = jwtExpiringInMs(4 * 60 * 60_000);
    await host.tokenStore.signIn(
      { token: farExpiry, refreshToken: `${farExpiry}-refresh` },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    expect(service.getCurrentSessionSnapshot().token).toBe(farExpiry);

    let refreshed = false;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshed = true;
        return okWithRefreshToken(jwtExpiringInMs(4 * 60 * 60_000));
      }
      return okWithProfile();
    });

    host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
    }
    expect(refreshed).toBe(false);
    expect(service.getCurrentSessionSnapshot().token).toBe(farExpiry);
  });

  it("aborts the current context and emits null on cross-user revalidation", async () => {
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "user-1-token");

    const provider = service.getRequestContextProvider();
    const ctxA = provider.current();
    expect(ctxA?.identity.userId).toBe("user-1");

    restoreFetch();
    restoreFetch = installFetch(() => okWithProfileForUser("user-2"));

    await service.revalidateCurrentContext();

    expect(ctxA?.isAborted).toBe(true);
    expect(provider.current()?.identity.userId).toBe("user-2");
  });

  it("refreshes a persisted token when startup validation rejects before signing out", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "expired-token", refreshToken: "expired-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    const calls: string[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer expired-token"
      ) {
        return status(401);
      }
      if (
        url === REFRESH_URL &&
        init?.headers?.Authorization === "Bearer expired-token"
      ) {
        return okWithRefreshToken("refreshed-token");
      }
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer refreshed-token"
      ) {
        return okWithProfile();
      }
      return status(500);
    });

    await service.start();

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("refreshed-token");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("refreshed-token", "refreshed-token-refresh"),
    );
    expect(service.getLastError()).toBeNull();
    // collapseConsecutiveCalls: rotate's self-write may schedule a reconcile
    // validate (same URL as the post-rotate revalidate) that is a no-op adopt.
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
      `POST ${REFRESH_URL}`,
      `GET ${NEGOTIATED_VALIDATION_URL}`,
    ]);
  });

  it("surfaces session-expired on refresh-rejected but keeps the credentials file", async () => {
    // Startup validation gets a transient 5xx: NO verdict, so nothing is
    // spent and no terminal error is claimed - the recovery loop waits for a
    // real answer. Once validation actually REJECTS, the tick runs the locked
    // rotate; its refresh 401 is the genuine session-expired.
    // Virtualize so the auth-boundary retry budget is not real wall-clock.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stale-token", refreshToken: "stale-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    const calls: string[] = [];
    let validationAnswers = false;
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === NEGOTIATED_VALIDATION_URL) {
        return validationAnswers ? status(401) : status(500);
      }
      if (url === REFRESH_URL) {
        return status(401);
      }
      return status(500);
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;

    // No verdict yet: the local plane is admitted but NOT expired, and zero
    // refresh spends.
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getLastError()).toBeNull();
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
    ]);
    expect(
      calls.filter((call) => call === `GET ${NEGOTIATED_VALIDATION_URL}`),
    ).toHaveLength(AUTH_FETCH_MAX_ATTEMPTS);

    // Validation comes back with a definitive 401: the recovery tick rotates,
    // the refresh is rejected outright, and THAT is session-expired.
    validationAnswers = true;
    await vi.advanceTimersByTimeAsync(1_000);

    // The CLOUD session is over - hence the session-expired copy - but the
    // credentials file is kept, so the identity that names this machine's
    // local epics survives and the local plane is held rather than torn down.
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("stale-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    // Automatic failures never destroy the shared file.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("stale-token", "stale-token-refresh"),
    );
    expect(calls.filter((call) => call === `POST ${REFRESH_URL}`)).toHaveLength(
      1,
    );
  });

  it("says signed-out-everywhere, not expired, when the refresh reject is the user's own epoch revoke", async () => {
    // Same hold, same recovery, same kept file as the expiry case above: a
    // "sign out everywhere" is a verdict about tokens. What differs is the
    // copy, and the copy needs the `revocation_scope` authn stamps on that
    // 401 to travel from the refresh spend, through the mutation and rotate
    // results, to here - where it used to be collapsed into the outcome
    // string and lost.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stale-token", refreshToken: "stale-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === NEGOTIATED_VALIDATION_URL) return status(401);
      if (url === REFRESH_URL) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: "needs_reauth",
              revocation_scope: "user_epoch",
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return status(500);
    });

    await service.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getLastError()).toBe(AUTH_ERROR_SIGNED_OUT_EVERYWHERE);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("stale-token", "stale-token-refresh"),
    );
  });

  it("holds the local plane with session-expired when validation rejects with 401 on start()", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "revoked-token", refreshToken: "revoked-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    restoreFetch = installFetch(() => status(401));

    await service.start();

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("revoked-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("revoked-token", "revoked-token-refresh"),
    );
    // E10: authn REJECTED this credential (a token rejection, not silence),
    // so the share-refusal toast must say "sign in again" rather than "check
    // your connection".
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("session-rejected");
  });

  it("HOLDS the local plane when validation rejects with 404 on start() - the account is gone, the epics on this disk are not", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      {
        token: "missing-user-token",
        refreshToken: "missing-user-token-refresh",
      },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    // authn's own answer for a missing user row: `UserNotFoundError` through
    // its error handler, `{ statusCode, error }` on the body. The refresh's
    // account verdict requires that envelope; a bare 404 is what anything
    // other than authn answers on the URL and classifies as an outage.
    restoreFetch = installFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ statusCode: 404, error: "User not found" }),
          { status: 404, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    await service.start();

    // authn answers 404 when `getUser()` throws `UserNotFoundError` - the
    // account row is gone - so this is a verdict about the ACCOUNT, and it is
    // classified `refresh-rejected-account` rather than collapsed in with the
    // token rejections. What that classification DOES is a product ruling, and
    // the ruling is to hold: gating the renderer here is unenforceable, because
    // the host serves local-homed epics with zero `/api/v3/user` calls and the
    // CLI reads the same files, so refusing to render them deletes nothing and
    // inconveniences only the legitimate owner.
    expect(useAuthStore.getState().status).toBe("unverified");
    // TERMINAL, not an expiry - re-authenticating as the same account cannot
    // succeed, so the copy must not say "sign in again". This error is what
    // `SignInErrorMessage` and the toast bridge render under `unverified`; both
    // were keyed on `signed-out` until this arm started holding.
    expect(service.getLastError()).toBe(AUTH_ERROR_ACCOUNT_UNAVAILABLE);
    // The FILE survives regardless: only an explicit user sign-out destroys
    // credentials, and a status code is not corroboration enough
    // to delete machine-shared state on the server's behalf.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("missing-user-token", "missing-user-token-refresh"),
    );
    // E10: this is the ACCOUNT rejection, not a token rejection - the
    // share-refusal toast reads `lastError` (via this latch) to say "this
    // account is no longer available" rather than "sign in again", which
    // would invite a retry that cannot ever succeed.
    expect(useAuthStore.getState().cloudVerdictLoss).toBe(
      "account-unavailable",
    );
  });

  it("holds the local plane when a 200 response has no usable profile on start()", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "profileless-token", refreshToken: "profileless-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    // Access validate rejects (unparseable profile); rotate's refresh also
    // gets `{}` → rejected → refresh-rejected → session-expired, file kept.
    restoreFetch = installFetch(() => ok());

    await service.start();

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("profileless-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("profileless-token", "profileless-token-refresh"),
    );
  });

  it("treats a 200 response with no usable profile as sign-in-failed on the device-poll path", async () => {
    const { service, host } = makeService();
    await service.start();
    restoreFetch();
    restoreFetch = installFetch(() => ok());

    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "callback-token",
      refreshToken: "callback-token-refresh",
    });

    await vi.waitFor(() => {
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    });
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("admits the local plane (file kept, no session-expired) when startup stays offline", async () => {
    // Transient refresh-network does not destroy the file and does not claim
    // a dead credential (H1).
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "offline-token", refreshToken: "offline-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    const calls: string[] = [];
    restoreFetch = installFetch((input, init) => {
      calls.push(
        `${init?.method ?? "GET"} ${typeof input === "string" ? input : String(input)}`,
      );
      return Promise.reject(new Error("offline"));
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("offline-token");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("offline-token", "offline-token-refresh"),
    );
    expect(service.getLastError()).toBeNull();
    // E10: authn was never REACHED (as opposed to the 401/404 rejections
    // above), so the share-refusal toast keeps the "check your connection"
    // advice.
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("unreachable");
    // Offline startup never reaches the refresh: a validation with NO verdict
    // does not authorize a spend (only a REJECTED one does), so the whole
    // offline window costs zero refresh generations.
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
    ]);

    // The anti-latch: a transient startup failure arms the recovery loop
    // rather than parking signed-out until an app restart. The next tick
    // re-runs the validate cycle.
    const callsBefore = calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    expect(calls.length).toBeGreaterThan(callsBefore);
  });

  it("reconcile hands an expired-but-present file to the recovery loop, which rotates it in", async () => {
    // A sibling wrote (or left) a file whose access token has expired past its
    // 4h TTL while its 30d refresh token is perfectly good. The watcher-driven
    // reconcile must not latch signed-out over it: it hands off to the
    // recovery loop, whose locked rotate mints a fresh pair and signs in.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-out");

    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      const bearer = init?.headers?.Authorization ?? "";
      if (url === NEGOTIATED_VALIDATION_URL) {
        return bearer === "Bearer rotated-fresh-token"
          ? okWithProfile()
          : status(401);
      }
      if (url === REFRESH_URL) {
        return okWithRefreshToken("rotated-fresh-token");
      }
      return status(500);
    });

    // The sibling's write lands: file present, access token expired.
    await host.tokenStore.signIn(
      { token: "expired-file-token", refreshToken: "good-refresh-token" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    // Let the reconcile settle: validate 401 -> recovery scheduled.
    await vi.advanceTimersByTimeAsync(0);
    // HOLDS rather than clearing. The rejection is a verdict about the FILE's
    // token; the identity it names is still on disk, so the plane is held while
    // the recovery loop owns the rotate. Clearing here used to sign out a window
    // that was working offline on a different bearer entirely.
    expect(useAuthStore.getState().status).toBe("unverified");

    // First recovery tick: validate 401 -> locked rotate -> fresh pair -> in.
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe(
      "rotated-fresh-token",
    );
    expect((await host.tokenStore.get())?.token).toBe("rotated-fresh-token");
  });

  it("recovers the stored session once authn becomes reachable again", async () => {
    // The RCA headline case: the app boots while its authn is still coming up
    // (or a sibling dev slot owns the file and this slot's backend lags). The
    // transient failure must not latch - when authn answers, the recovery
    // loop re-validates and signs back in with no user action.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "late-authn-token", refreshToken: "late-authn-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    let reachable = false;
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (!reachable) {
        return Promise.reject(new Error("connection refused"));
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;
    expect(useAuthStore.getState().status).toBe("unverified");

    reachable = true;
    // First recovery tick fires after the initial 1s backoff.
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("late-authn-token");
    expect(service.getLastError()).toBeNull();
    // E10: `applySignedIn` clears the latch through the same setter that
    // mirrors it into the store, and the setter's "not rejected" branch
    // always writes `unreachable` - not because authn was necessarily
    // unreachable a moment ago, but because a live verdict retires whatever
    // caused the LAST loss, and `unreachable` is what the mirror falls back
    // to once the latch is open. Its value stops mattering the moment the
    // status leaves `unverified`; it is asserted here for exactly that
    // reason - a future regression could leave a stale `session-rejected`
    // sitting under a `signed-in` status with nothing else to catch it.
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("unreachable");
  });

  it("E10: a credential rejection's cloudVerdictLoss survives clearLastError and clears only on a later sign-in", async () => {
    // The toast bridge clears the transient `lastError` right after showing
    // it (`auth-session-expired-toast-bridge.tsx`) - if `cloudVerdictLoss`
    // rode along with that clear, a share attempt minutes later would have
    // lost the one fact the unverified-share toast needs.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "revoked-token", refreshToken: "revoked-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    restoreFetch = installFetch(() => status(401));

    await service.start();
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("session-rejected");

    service.clearLastError();
    expect(service.getLastError()).toBeNull();
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("session-rejected");

    restoreFetch();
    restoreFetch = installFetch(() => okWithProfile());
    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "fresh-token",
      refreshToken: "fresh-token-refresh",
    });
    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-token");
    });

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("unreachable");
  });

  it("never resurrects a session deleted while the recovery tick's identity probe was in flight", async () => {
    // Another dev slot signs out. That deletes the SHARED file for the whole
    // machine (by design), and it reaches this process through the watcher -
    // which deliberately does not touch `identityGeneration`, and installs no
    // bearer. So every fence a recovery tick holds is still "current" when its
    // `/user` call returns valid (the token stays valid server-side for hours
    // after the local file is gone). Without a file re-check the tick would
    // sign the UI back in with no later event to correct it.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "doomed-token", refreshToken: "doomed-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    restoreFetch();
    let reachable = false;
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (!reachable) {
        return Promise.reject(new Error("connection refused"));
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        // The delete lands while this very probe is in flight.
        void host.tokenStore.delete();
        return okWithProfile();
      }
      return status(500);
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;
    // Authn was unreachable, so the local plane is admitted against the
    // identity still on disk at this point.
    expect(useAuthStore.getState().status).toBe("unverified");

    reachable = true;
    await vi.advanceTimersByTimeAsync(1_000);
    // The probe came back VALID, but the file was deleted while it was in
    // flight, so the tick must not promote this to a real session. It is
    // `signed-out` rather than still-`unverified` because the delete also
    // reached the watcher, and a reconcile that reads an absent file RETIRES
    // the local plane: that plane is held on behalf of an identity ON DISK,
    // and there is no longer one.
    expect(useAuthStore.getState().status).toBe("signed-out");

    // And it settles instead of spinning: the next tick reads an absent file.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useAuthStore.getState().status).toBe("signed-out");
  });

  it("does not burn refresh generations while identity validation is unreachable but refresh works", async () => {
    // A half-reachable authn: /user unreachable, /auth/refresh alive. A
    // validation with no verdict must NEVER authorize a spend - otherwise
    // every recovery tick would rotate a fresh pair it can never validate,
    // burning one refresh generation per backoff step.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "half-reach-token", refreshToken: "half-reach-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    restoreFetch();
    let refreshCalls = 0;
    let userReachable = false;
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okWithRefreshToken(`minted-${refreshCalls}`);
      }
      if (url === NEGOTIATED_VALIDATION_URL && userReachable) {
        return okWithProfile();
      }
      return Promise.reject(new Error("user probe down"));
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;
    expect(useAuthStore.getState().status).toBe("unverified");

    // Several recovery ticks with /user still down: zero refresh spends.
    for (let tick = 0; tick < 4; tick += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
    }
    expect(refreshCalls).toBe(0);
    expect(useAuthStore.getState().status).toBe("unverified");

    // The probe recovers: the next tick adopts the stored pair AS-IS.
    userReachable = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("half-reach-token");
    expect(refreshCalls).toBe(0);
  });

  it("an in-flight recovery rotate stands down when the watcher adopts a newer session", async () => {
    // While a recovery tick's locked rotate is in flight, another slot can
    // sign a DIFFERENT user in; the watcher adopts that session without
    // bumping the identity generation. The stale tick must stand down for the
    // live bearer - never project its own outcome (here: session-expired)
    // over user B's freshly-adopted session.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();

    restoreFetch();
    const deferredRefresh = createDeferredResponse();
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      const bearer = init?.headers?.Authorization ?? "";
      if (url === REFRESH_URL) {
        return deferredRefresh.promise;
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return bearer === "Bearer user-b-token"
          ? okWithProfileForUser("user-b")
          : status(401);
      }
      return status(500);
    });

    // A sibling leaves an expired user-a file; reconcile hands it to recovery.
    await host.tokenStore.signIn(
      { token: "expired-a-token", refreshToken: "user-a-refresh" },
      { id: "user-a", email: "a@example.com", name: "A" },
    );
    await vi.advanceTimersByTimeAsync(0);
    // Held, not cleared - same reason as the sibling reconcile test above.
    expect(useAuthStore.getState().status).toBe("unverified");

    // Recovery tick: validate 401 -> locked rotate -> refresh HANGS in flight.
    await vi.advanceTimersByTimeAsync(1_000);

    // While it hangs, another slot signs user B in; the watcher adopts it.
    await host.tokenStore.signIn(
      { token: "user-b-token", refreshToken: "user-b-refresh" },
      { id: "user-b", email: "b@example.com", name: "B" },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("user-b-token");

    // The stale tick's refresh finally answers - REJECTED. It must stand
    // down for the live session, not surface session-expired over it.
    deferredRefresh.resolve(new Response(null, { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("user-b-token");
    expect(service.getLastError()).toBeNull();
  });

  it("a store fault during a live rotate arms recovery and a later tick restores the session", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "live-token", refreshToken: "live-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-in");

    // Virtualize after the signed-in subject exists (deviceless here, but the
    // suite convention keeps real-timer setup out of fake time).
    vi.useFakeTimers();
    restoreFetch();
    let healthy = false;
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === NEGOTIATED_VALIDATION_URL && healthy) {
        return okWithProfile();
      }
      return status(401);
    });
    const rotateSpy = vi
      .spyOn(host.tokenStore, "rotate")
      .mockRejectedValue(new Error("EIO: credentials store unreadable"));

    // Reactive revalidation: 401 -> locked rotate -> the STORE faults.
    const outcome = await service.revalidateCurrentContext();
    expect(outcome?.kind).toBe("rejected");
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);

    // The fault heals; the armed recovery tick re-reads the intact file and
    // restores the session - clearing the stale store-unavailable error.
    rotateSpy.mockRestore();
    healthy = true;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("live-token");
    expect(service.getLastError()).toBeNull();
  });

  it("a failed interactive attempt hands back to recovery when a stored session exists", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "recover-me-token", refreshToken: "recover-me-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-in");

    vi.useFakeTimers();
    const startSpy = vi
      .spyOn(host.deviceFlow, "start")
      .mockRejectedValue(new Error("device backend gone"));

    // The attempt fails at launch: UI projects the failure (signed out), but
    // the shared file still holds a perfectly valid session.
    await service.signIn();
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);

    // The re-armed recovery loop adopts the stored session right back.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("recover-me-token");
    expect(service.getLastError()).toBeNull();
    startSpy.mockRestore();
  });

  it("a file event that cannot be validated while signed out still arms recovery", async () => {
    // The watcher fires for an externally-written session exactly while authn
    // is briefly unreachable. Authn recovering writes no new file event, so
    // dropping this one would leave the app signed out forever - reconcile
    // must hand the adoption to the recovery loop instead.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-out");

    restoreFetch();
    let reachable = false;
    restoreFetch = installFetch(() =>
      reachable ? okWithProfile() : Promise.reject(new Error("authn down")),
    );

    await host.tokenStore.signIn(
      { token: "appearing-token", refreshToken: "appearing-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    expect(useAuthStore.getState().status).toBe("unverified");

    reachable = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("appearing-token");
  });

  it("keeps stored credentials when startup user lookup fails closed and refresh is transient", async () => {
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      {
        token: "fail-closed-token",
        refreshToken: "fail-closed-token-refresh",
      },
      { ...DEFAULT_IDENTITY },
    );
    restoreFetch();
    const calls: string[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === NEGOTIATED_VALIDATION_URL) {
        return status(401);
      }
      if (url === REFRESH_URL) {
        return status(503);
      }
      return status(500);
    });

    const start = service.start();
    await start;

    // The refresh was TRANSIENT (503), so no verdict is held and no dead
    // credential is claimed - the local plane is admitted meanwhile.
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("fail-closed-token");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("fail-closed-token", "fail-closed-token-refresh"),
    );
    expect(service.getLastError()).toBeNull();
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
      `POST ${REFRESH_URL}`,
    ]);

    // Transient refresh (503) arms the recovery loop - the next tick retries
    // the validate+rotate cycle instead of latching signed-out.
    const callsBefore = calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.length).toBeGreaterThan(callsBefore);
  });

  it("surfaces session-expired (file kept) when startup user lookup and refresh are genuinely rejected", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "rejected-token", refreshToken: "rejected-token-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    restoreFetch();
    const calls: string[] = [];
    restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === NEGOTIATED_VALIDATION_URL) {
        return status(401);
      }
      if (url === REFRESH_URL) {
        return status(401);
      }
      return status(500);
    });

    await service.start();

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("rejected-token");
    // `refresh-rejected` is terminal for the CLOUD session (session-expired
    // copy), but only an explicit sign-out destroys the credentials file - so
    // the pair survives for a later re-auth (H1), and with it the
    // identity the local plane is held against.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("rejected-token", "rejected-token-refresh"),
    );
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
      `POST ${REFRESH_URL}`,
    ]);
  });

  it("opens the device verification page and flips to signing-in on signIn()", async () => {
    const { service, host } = makeService();
    await service.start();

    await service.signIn();

    // signIn() now runs the device flow directly: it starts the main-process
    // authorize+poll and opens the pre-filled verification page (not a redirect
    // sign-in URL).
    expect(host.deviceFlow.startCalls).toBe(1);
    expect(host.openedExternalLinks).toEqual([
      MOCK_DEVICE_VERIFICATION_URI_COMPLETE,
    ]);
    expect(useAuthStore.getState().status).toBe("signing-in");
    // Progress is surfaced (no silent spinner).
    expect(service.getDeviceProgress()?.userCode).toBe(MOCK_DEVICE_USER_CODE);
  });

  it("calls runnerHost.beginAuthAttempt() exactly once before openExternalLink(...) on signIn()", async () => {
    const { service, host } = makeService();
    await service.start();

    const calls: Array<"begin" | "open"> = [];
    const originalBegin = host.beginAuthAttempt.bind(host);
    host.beginAuthAttempt = (): void => {
      calls.push("begin");
      originalBegin();
    };
    const originalOpen = host.openExternalLink.bind(host);
    host.openExternalLink = async (url: string): Promise<void> => {
      calls.push("open");
      await originalOpen(url);
    };

    await service.signIn();

    expect(host.beginAuthAttemptCalls).toBe(1);
    expect(calls).toEqual(["begin", "open"]);
  });

  it("flips device progress to finalizing the moment the poll authorizes", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn();
    expect(service.getDeviceProgress()?.phase).toBe("waiting-approval");

    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "new-token",
      refreshToken: "new-token-refresh",
    });

    // Synchronously after the authorized result - before validation/persist
    // settle - the surface must stop claiming the approval hasn't arrived.
    expect(service.getDeviceProgress()?.phase).toBe("finalizing");

    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
    expect(service.getDeviceProgress()).toBeNull();
  });

  it("hits /api/v3/user/negotiated (NOT the legacy /api/user, and not the frozen /api/v3/user) when validating a token", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    restoreFetch();
    const seenUrls: string[] = [];
    restoreFetch = installFetch((input) => {
      seenUrls.push(typeof input === "string" ? input : String(input));
      return okWithProfile();
    });

    await service.start();

    expect(seenUrls).toContain(NEGOTIATED_VALIDATION_URL);
    expect(seenUrls).not.toContain("http://localhost:5005/api/user");
    // A 200 with a usable version header off the negotiated route settles the
    // validation in one hop - the frozen recovery is never reached.
    expect(seenUrls).not.toContain(FROZEN_VALIDATION_URL);
  });

  it("validates and persists a token delivered by the device poll", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn();
    restoreFetch();
    const validationCalls: string[] = [];
    restoreFetch = installFetch((input) => {
      validationCalls.push(typeof input === "string" ? input : String(input));
      return okWithProfile();
    });

    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "new-token",
      refreshToken: "new-token-refresh",
    });

    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("new-token");
    });
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("new-token", "new-token-refresh"),
    );
    expect(validationCalls).toContain(NEGOTIATED_VALIDATION_URL);
  });

  it("surfaces sign-in-failed (NOT session-expired) when a device-poll token is rejected by AuthnV3", async () => {
    const { service, host } = makeService();
    await service.start();
    restoreFetch();
    restoreFetch = installFetch(() => status(401));

    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "rejected-token",
      refreshToken: "rejected-token-refresh",
    });

    await vi.waitFor(() => {
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    });
    expect(service.getLastError()).not.toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("surfaces sign-in-failed when a device-poll token validation hits a network error", async () => {
    // Auth-boundary validation retries transient failures on a bounded
    // exponential backoff. Drive those
    // windows with fake timers so the suite does not sleep real wall-clock.
    // Install before constructing the subject so any timer the service arms
    // is already virtualized (suite afterEach restores real timers).
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();
    restoreFetch();
    const validationCalls: string[] = [];
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === NEGOTIATED_VALIDATION_URL) {
        validationCalls.push(url);
      }
      return Promise.reject(new Error("offline"));
    });

    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "net-fail-token",
      refreshToken: "net-fail-token-refresh",
    });

    // Advance only the retry delays — not the device_code TTL (~600s) that
    // signIn arms as a backstop (runAllTimersAsync would fire that too).
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }

    expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    // Exhausted the auth-boundary retry budget before the terminal failure.
    expect(validationCalls).toHaveLength(AUTH_FETCH_MAX_ATTEMPTS);
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("clears tokenStore and resets state on signOut()", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "token", refreshToken: "token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    await service.signOut();

    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("does not Stop a create whose id arrives after signOut completes", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    const createAnswer = Promise.withResolvers<typeof created>();
    const createDispatched = Promise.withResolvers<void>();
    const create = vi.spyOn(host, "createSandbox").mockImplementation(() => {
      createDispatched.resolve();
      return createAnswer.promise;
    });
    const stop = vi.spyOn(host, "runSandboxVerb");
    const surfaceKey = composerSurfaceKey("auth-sign-out-late-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, undefined);
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
    });
    await createDispatched.promise;

    expect(
      useStagedSandboxStore.getState().bySurface[surfaceKey]?.createdSandboxId,
    ).toBeNull();
    await expect(service.signOut()).resolves.toBe(true);
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(stop).not.toHaveBeenCalled();

    createAnswer.resolve(created);
    useStagedSandboxStore.getState().clear(surfaceKey);
    run.release();
    await run.running;

    expect(create).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
  });

  it("signOut sends one Stop for a known awake create on the outgoing bearer", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const surfaceKey = composerSurfaceKey("auth-sign-out-known-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    await settingsRequested.promise;

    expect(
      useStagedSandboxStore.getState().bySurface[surfaceKey]?.createdSandboxId,
    ).toBe(created.accepted.sandboxId);
    expect(useStagedSandboxStore.getState().bySurface[surfaceKey]?.phase).toBe(
      "creating",
    );
    await expect(service.signOut()).resolves.toBe(true);
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );
    useStagedSandboxStore.getState().clear(surfaceKey);
    settingsAnswer.resolve("unsupported");
    await run.running;

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "outgoing-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
  });

  it("does not Stop a known booting create during signOut", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const stop = vi.spyOn(host, "runSandboxVerb");
    const surfaceKey = composerSurfaceKey("auth-sign-out-booting-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, undefined);
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
    });
    await run.waiting;

    await expect(service.signOut()).resolves.toBe(true);
    expect(stop).not.toHaveBeenCalled();
    useStagedSandboxStore.getState().clear(surfaceKey);
    run.release();
    await run.running;
  });

  it("keeps a failed signOut create available for a later picker Stop", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "sticky-token", refreshToken: "sticky-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    vi.spyOn(host.tokenStore, "delete").mockRejectedValue(
      new Error("EACCES: credentials locked"),
    );
    const surfaceKey = composerSurfaceKey("auth-sign-out-failed-known-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    await settingsRequested.promise;

    await expect(service.signOut()).resolves.toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(service.getCurrentSessionSnapshot().token).toBe("sticky-token");
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(await host.tokenStore.get()).toMatchObject({
      token: "sticky-token",
    });

    const replacement: StagedSandboxTarget = {
      kind: "existing",
      hostId: "host-picker",
      sandboxId: "sbx_picker",
      name: "picker-box",
      configuration: { kind: "personal" },
      verb: "resume",
    };
    await useStagedSandboxStore
      .getState()
      .pick(surfaceKey, replacement, replacement.hostId);
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );
    expect(service.getCurrentSessionSnapshot().token).toBe("sticky-token");
    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "sticky-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );

    settingsAnswer.resolve("unsupported");
    await run.running;
  });

  it("stops a known create on the old bearer before an external account switch", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const surfaceKey = composerSurfaceKey("auth-switch-known-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    await settingsRequested.promise;

    service.applyExternalSession(
      externalSessionForUser("user-2", "account-b-token"),
    );
    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalledOnce();
    });
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );
    useStagedSandboxStore.getState().clear(surfaceKey);
    settingsAnswer.resolve("unsupported");
    await run.running;

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "account-a-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
  });

  it("notifies status listeners on sign-in, sign-out, and token application", async () => {
    const { service, host } = makeService();
    const events: string[] = [];
    service.onChange((status) => {
      events.push(status);
    });

    await service.start();
    await deviceSignIn(service, host, "tok");
    await service.signOut();

    expect(events).toEqual(["signing-in", "signed-in", "signed-out"]);
  });

  it("publishes session snapshots through onSessionSnapshotChange (persistence-boundary surface)", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | null> = [];
    service.onSessionSnapshotChange((snapshot) => {
      tokens.push(snapshot.token);
    });

    await service.start();
    await deviceSignIn(service, host, "tok-a");

    await service.signOut();
    expect(tokens[tokens.length - 1]).toBeNull();
  });

  it("installs the onAuthCallback subscription before awaiting tokenStore.load()", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.ai/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    let authSubscribed = false;
    let resolveLoad: (value: StoredCredentials | null) => void = () =>
      undefined;
    const pendingLoad = new Promise<StoredCredentials | null>((resolve) => {
      resolveLoad = resolve;
    });

    const originalOnAuthCallback = host.onAuthCallback.bind(host);
    host.onAuthCallback = (handler) => {
      authSubscribed = true;
      return originalOnAuthCallback(handler);
    };
    host.tokenStore.get = (): Promise<StoredCredentials | null> => pendingLoad;

    const service = trackService(new AuthService({ runnerHost: host }));
    const startPromise = service.start();

    await Promise.resolve();

    expect(authSubscribed).toBe(true);

    resolveLoad(null);
    await startPromise;
  });

  it("allows a successful retry after a failed sign-in attempt", async () => {
    const { service, host } = makeService();
    await service.start();

    await service.signIn();
    host.deviceFlow.emitResult({ kind: "denied" });
    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-out");
    });
    expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_DENIED);

    await service.signIn();
    expect(service.getLastError()).toBeNull();
    expect(useAuthStore.getState().status).toBe("signing-in");

    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "retry-token",
      refreshToken: "retry-token-refresh",
    });
    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("retry-token");
    });
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getLastError()).toBeNull();
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("retry-token", "retry-token-refresh"),
    );
  });

  it("fails like a launch failure without destroying a pre-existing credentials file", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stale", refreshToken: "stale-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    // A null authorization models a network/5xx authorize failure.
    host.deviceFlow.nextAuthorization = null;

    await service.signIn();

    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);
    // Only explicit sign-out deletes the file.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("stale", "stale-refresh"),
    );
  });

  it("drops a device result whose epoch a newer signIn() superseded", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn(); // epoch 1, session A
    const sessionA = host.deviceFlow.lastSession;

    await service.signIn(); // epoch 2 supersedes; session A is cancelled
    expect(sessionA?.cancelled).toBe(true);

    // A late authorized result for the superseded session A is dropped by epoch.
    sessionA?.emit({
      kind: "authorized",
      token: "superseded-token",
      refreshToken: "superseded-token-refresh",
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(useAuthStore.getState().status).toBe("signing-in");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
  });

  it("ignores a replayed device result after the attempt has already signed in", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn();
    const session = host.deviceFlow.lastSession;

    session?.emit({
      kind: "authorized",
      token: "device-token-1",
      refreshToken: "device-token-1-refresh",
    });
    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
    expect(service.getCurrentSessionSnapshot().token).toBe("device-token-1");

    // A replayed terminal for the now-consumed attempt must not re-apply.
    session?.emit({
      kind: "authorized",
      token: "device-token-2",
      refreshToken: "device-token-2-refresh",
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(service.getCurrentSessionSnapshot().token).toBe("device-token-1");
  });

  it("emits onErrorChange when lastError transitions null → non-null and back", async () => {
    const { service, host } = makeService();
    const errors: Array<string | null> = [];
    service.onErrorChange((error) => {
      errors.push(error);
    });

    await service.start();
    await service.signIn();
    host.deviceFlow.emitResult({ kind: "denied" });
    await vi.waitFor(() => {
      expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_DENIED);
    });
    expect(errors).toContain(AUTH_ERROR_DEVICE_DENIED);

    await service.signIn();
    expect(errors[errors.length - 1]).toBeNull();
  });

  describe("device flow (RFC 8628) is the primary interactive login", () => {
    it("signs in when the device poll resolves authorized (converges on the shared tail)", async () => {
      const { service, host } = makeService();
      await service.start();

      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(host.deviceFlow.startCalls).toBe(1);
      expect(service.getDeviceProgress()?.userCode).toBe(MOCK_DEVICE_USER_CODE);

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "device-token",
        refreshToken: "device-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("device-token");
      expect(service.getDeviceProgress()).toBeNull();
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("device-token", "device-token-refresh"),
      );
    });

    it("completes sign-in from the poll alone when the browser-return signal never fires", async () => {
      const { service, host } = makeService();
      await service.start();

      // No `emitAuthCallback()` at all - login must still complete poll-only.
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "poll-only-token",
        refreshToken: "poll-only-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("poll-only-token");
    });

    it("the browser-return signal nudges the in-flight poll but never delivers a token", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();
      const session = host.deviceFlow.lastSession;
      expect(session?.pollNowCalls).toBe(0);

      // The shell delivers the payload-free return signal.
      host.emitAuthCallback();

      // It only nudged the poll; no token landed and we are still signing-in.
      expect(session?.pollNowCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();

      // The poll still carries the token to completion.
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "nudged-token",
        refreshToken: "nudged-token-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("nudged-token");
    });

    it("is a no-op when the browser-return signal arrives with no active attempt", async () => {
      const { service, host } = makeService();
      await service.start();

      host.emitAuthCallback();

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
    });

    it("surfaces device-denied when the user denies the request", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      host.deviceFlow.emitResult({ kind: "denied" });

      await vi.waitFor(() => {
        expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_DENIED);
      });
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getDeviceProgress()).toBeNull();
    });

    it("surfaces device-expired when the controller reports the code expired", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      host.deviceFlow.emitResult({ kind: "expired" });

      await vi.waitFor(() => {
        expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_EXPIRED);
      });
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("surfaces device-expired and cancels the poll when the attempt times out at the device_code TTL", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await service.start();
      await service.signIn();
      const session = host.deviceFlow.lastSession;

      // The mock authorization's `expiresInSeconds` is 600s; the epoch-scoped
      // backstop timer fires at the TTL even if the controller never reports it.
      await vi.advanceTimersByTimeAsync(600_000 + 1);

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_EXPIRED);
      expect(session?.cancelled).toBe(true);
    });

    it("cancels the expiry backstop on a successful sign-in so no spurious expiry fires", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "good-token",
        refreshToken: "good-token-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });

      await vi.advanceTimersByTimeAsync(600_000 + 1);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("good-token");
      expect(service.getLastError()).toBeNull();
    });
  });

  describe("revalidateCurrentContext", () => {
    it("returns null and does nothing when no context is live", async () => {
      const { service } = makeService();
      const outcome = await service.revalidateCurrentContext();
      expect(outcome).toBeNull();
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("leaves the user signed-in when AuthnV3 still accepts the token", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "good-token");

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("good-token");
      expect(service.getLastError()).toBeNull();
    });

    it("HOLDS the local plane and surfaces SESSION_EXPIRED on rejected", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "to-be-revoked");

      restoreFetch();
      restoreFetch = installFetch(() => status(401));

      const outcome = await service.revalidateCurrentContext();
      // The REQUEST is still rejected - a dead credential cannot authorize it.
      expect(outcome?.kind).toBe("rejected");
      // ...but the SESSION is demoted, not cleared. A mid-
      // session expiry is a verdict about the token; the person is still at the
      // keyboard and their epics are still on this disk.
      expect(useAuthStore.getState().status).toBe("unverified");
      // The bearer is RETAINED, deliberately: its access token keeps its own
      // TTL (the refresh token is what died) and it is the credential the host
      // serves the local plane on.
      expect(service.getCurrentSessionSnapshot().token).toBe("to-be-revoked");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    });

    it("preserves signed-in state on transient network-error", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "still-valid");

      // Revalidation's access-only `/user` lookup retries transient 5xx on the
      // same bounded schedule as sign-in validation. Virtualize
      // after the signed-in subject exists so deviceSignIn's real-timer
      // waitFor is unaffected; suite afterEach restores real timers.
      vi.useFakeTimers();
      restoreFetch();
      const validationCalls: string[] = [];
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          validationCalls.push(url);
        }
        return status(503);
      });

      const pending = service.revalidateCurrentContext();
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      const outcome = await pending;

      expect(outcome?.kind).toBe("network-error");
      expect(validationCalls).toHaveLength(AUTH_FETCH_MAX_ATTEMPTS);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("still-valid");
    });

    it("preserves signed-in state when user lookup fails closed and refresh is transient", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "fail-closed-token");

      vi.useFakeTimers();
      restoreFetch();
      const calls: string[] = [];
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer fail-closed-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer fail-closed-token"
        ) {
          return status(503);
        }
        return status(500);
      });

      const pending = service.revalidateCurrentContext();
      await vi.runAllTimersAsync();
      const outcome = await pending;

      expect(outcome?.kind).toBe("network-error");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(
        "fail-closed-token",
      );
      expect(service.getLastError()).toBeNull();
      expect(collapseConsecutiveCalls(calls)).toEqual([
        `GET ${NEGOTIATED_VALIDATION_URL}`,
        `POST ${REFRESH_URL}`,
      ]);
    });

    it("coalesces concurrent refresh revalidations so a spent sibling refresh token does not sign out", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "old-token");

      const refreshResponse = createDeferredResponse();
      let refreshCalls = 0;

      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          refreshCalls += 1;
          if (refreshCalls === 1) {
            return refreshResponse.promise;
          }
          return status(401);
        }
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer rotated-token"
        ) {
          return okWithProfile();
        }
        return status(500);
      });

      const first = service.revalidateCurrentContext();
      const second = service.revalidateCurrentContext();

      await vi.waitFor(() => {
        expect(refreshCalls).toBeGreaterThan(0);
      });
      refreshResponse.resolve(
        new Response(
          JSON.stringify({
            token: "rotated-token",
            refreshToken: "rotated-token-refresh",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );

      const outcomes = await Promise.all([first, second]);

      expect(outcomes.map((outcome) => outcome?.kind)).toEqual([
        "valid",
        "valid",
      ]);
      expect(refreshCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("rotated-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("rotated-token", "rotated-token-refresh"),
      );
      expect(service.getLastError()).toBeNull();
    });

    it("returns superseded when the expected lease is replaced during validation", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "old-token");

      const provider = service.getRequestContextProvider();
      const oldContext = provider.current();
      if (oldContext === null) {
        throw new Error("expected the old session to be signed in");
      }

      const oldValidation = createDeferredResponse();
      let oldValidationStarted = false;
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          oldValidationStarted = true;
          return oldValidation.promise;
        }
        return okWithProfile();
      });

      const pending = service.revalidateExpectedBearer(oldContext.credentials);
      await vi.waitFor(() => {
        expect(oldValidationStarted).toBe(true);
      });

      let tokenStoreDeletes = 0;
      const originalDelete = host.tokenStore.delete.bind(host.tokenStore);
      host.tokenStore.delete = async (): Promise<void> => {
        tokenStoreDeletes += 1;
        await originalDelete();
      };

      // Replace the whole context/lease while the old AuthnV3 validation is
      // still pending. The stale validation must not clear or mutate this new
      // session when it eventually resolves.
      await service.signOut();
      await deviceSignIn(service, host, "replacement-token");

      const replacementContext = provider.current();
      if (replacementContext === null) {
        throw new Error("expected the replacement session to be signed in");
      }
      const replacementBearer = replacementContext.credentials.getBearerToken();
      const replacementSnapshot = service.getCurrentSessionSnapshot();
      const deletesAfterReplacement = tokenStoreDeletes;

      oldValidation.resolve(await okWithProfile());

      await expect(pending).resolves.toBe("superseded");
      expect(tokenStoreDeletes).toBe(deletesAfterReplacement);
      expect(provider.current()).toBe(replacementContext);
      expect(replacementContext.isAborted).toBe(false);
      expect(replacementContext.credentials.getBearerToken()).toBe(
        replacementBearer,
      );
      expect(service.getCurrentSessionSnapshot()).toEqual(replacementSnapshot);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("replacement-token", "replacement-token-refresh"),
      );
    });
  });

  describe("credentials file write before signed-in (owner gate)", () => {
    it("writes tokenStore.signIn BEFORE flipping to signed-in on the device happy path", async () => {
      // Device happy-path characterization:
      //   signIn → device poll authorized → applyTokenInternal →
      //   tokenStore.signIn (file write) → applySignedIn.
      // Pins that the credentials file is written while the store is still
      // "signing-in" (BEFORE the signed-in projection enables host RPCs).
      const { service, host } = makeService();
      const statusAtWrite: string[] = [];
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        statusAtWrite.push(useAuthStore.getState().status);
        return originalSignIn(tokens, identity);
      };

      await service.start();
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "happy-token",
        refreshToken: "happy-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("happy-token", "happy-token-refresh"),
      );
      expect(statusAtWrite).toEqual(["signing-in"]);
      expect(service.getCurrentSessionSnapshot().token).toBe("happy-token");
    });
  });

  describe("multi-window session projection on sign-in", () => {
    it("emits a complete signed-in snapshot (token + profile + contextMetadata) for sibling windows", async () => {
      const { service, host } = makeService();
      await service.start();

      const snapshots: AuthSessionSnapshot[] = [];
      service.onSessionSnapshotChange((snapshot) => {
        snapshots.push(snapshot);
      });

      await deviceSignIn(service, host, "win-token");

      const signedIn = snapshots.find((s) => s.status === "signed-in");
      expect(signedIn?.token).toBe("win-token");
      expect(signedIn?.profile?.userId).toBe("user-1");
      expect(signedIn?.contextMetadata?.userId).toBe("user-1");
    });

    it("resumes the same identity in a sibling window via ingestProjectedSessionSnapshot (no device re-run)", async () => {
      const { service: windowA, host: hostA } = makeService();
      await windowA.start();
      await deviceSignIn(windowA, hostA, "shared-token");
      const projected = windowA.getCurrentSessionSnapshot();

      const { service: windowB, host: hostB } = makeService();
      await windowB.ingestProjectedSessionSnapshot(projected);

      // Window B resumes the identity from the projected snapshot alone - it
      // never ran signIn() / beginAuthAttempt nor opened a browser.
      expect(windowB.getCurrentSessionSnapshot().token).toBe("shared-token");
      expect(
        windowB.getRequestContextProvider().current()?.identity.userId,
      ).toBe("user-1");
      expect(hostB.beginAuthAttemptCalls).toBe(0);
      expect(hostB.openedExternalLinks).toHaveLength(0);
      expect(hostB.deviceFlow.startCalls).toBe(0);
    });

    it("persists the rotated pair via tokenStore.rotate on a reactive refresh", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "old-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("old-token", "old-token-refresh"),
      );

      // A reactive revalidation 401s on the current bearer, refreshes once, and
      // rotates the live lease in place via the locked rotate op.
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          return okWithRefreshToken("rotated-token");
        }
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer rotated-token"
        ) {
          return okWithProfile();
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();

      expect(outcome?.kind).toBe("valid");
      expect(service.getCurrentSessionSnapshot().token).toBe("rotated-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("rotated-token", "rotated-token-refresh"),
      );
    });

    it("persists the rotated pair via tokenStore.rotate on a proactive refresh", async () => {
      const { service, host } = makeService();
      // 5m of life left → inside the proactive lead window, so an OS resume
      // drives an immediate force-refresh against `/api/v3/auth/refresh`.
      const nearExpiry = jwtExpiringInMs(5 * 60_000);
      await host.tokenStore.signIn(
        { token: nearExpiry, refreshToken: `${nearExpiry}-refresh` },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      const rotated = jwtExpiringInMs(4 * 60 * 60_000);
      restoreFetch();
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === REFRESH_URL) {
          return okWithRefreshToken(rotated);
        }
        return okWithProfile();
      });

      host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(rotated);
      });
      expect(await host.tokenStore.get()).toEqual(
        expectedStored(rotated, `${rotated}-refresh`),
      );
    });
  });

  describe("identity-transition generation fencing", () => {
    // The attempt epoch is consumed before the finalization's token-save and
    // provisioning awaits, so these races are exactly the window only the
    // identity generation can fence.

    it("a sign-out during the token save wins over the in-flight finalization", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      let releaseSave: () => void = () => undefined;
      const savePending = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      let signalSaveStarted: () => void = () => undefined;
      const saveStarted = new Promise<void>((resolve) => {
        signalSaveStarted = resolve;
      });
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        signalSaveStarted();
        await savePending;
        return originalSignIn(tokens, identity);
      };

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "raced-token",
        refreshToken: "raced-token-refresh",
      });
      // The finalization validated the token and is now awaiting the save.
      await saveStarted;

      // Sign out while the save is in flight. Its generation bump lands
      // synchronously; the storage clear is SERIALIZED behind the hanging
      // save (last-dispatched op owns the final on-disk state), so the
      // sign-out settles only after the save is released.
      const signOutSettled = service.signOut();
      releaseSave();
      await signOutSettled;
      expect(useAuthStore.getState().status).toBe("signed-out");

      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      // The stale finalization must not resurrect the signed-in projection.
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("a newer sign-in wins over a finalization awaiting the credentials signIn write", async () => {
      const { service, host } = makeService();
      await service.start();

      let releaseSave: () => void = () => undefined;
      const savePending = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      let signalSaveStarted: () => void = () => undefined;
      const saveStarted = new Promise<void>((resolve) => {
        signalSaveStarted = resolve;
      });
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      let hangNext = true;
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        if (hangNext) {
          hangNext = false;
          signalSaveStarted();
          await savePending;
        }
        return originalSignIn(tokens, identity);
      };

      await service.signIn();
      const sessionA = host.deviceFlow.lastSession;
      sessionA?.emit({
        kind: "authorized",
        token: "token-a",
        refreshToken: "token-a-refresh",
      });
      // Attempt A validated and is now awaiting the credentials write.
      await saveStarted;

      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");

      releaseSave();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      // A's finalization must not project its identity over attempt B.
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();

      // Attempt B still completes normally.
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "token-b",
        refreshToken: "token-b-refresh",
      });
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe("token-b");
      });
      expect(useAuthStore.getState().status).toBe("signed-in");
    });

    it("an overlapping start() sharing the live generation cannot clobber an authorized sign-in", async () => {
      const { service, host } = makeService();
      // A stale, independently-valid stored session: if a straggling start()
      // rehydration is not stopped, it has a real (different) identity to
      // wrongly adopt.
      await host.tokenStore.signIn(
        { token: "stale-token", refreshToken: "stale-token-refresh" },
        { id: "stale-user", email: "stale@example.com", name: "Stale User" },
      );

      let releaseStaleValidate: () => void = () => undefined;
      const staleValidatePending = new Promise<void>((resolve) => {
        releaseStaleValidate = resolve;
      });
      let signalStaleValidateStarted: () => void = () => undefined;
      const staleValidateStarted = new Promise<void>((resolve) => {
        signalStaleValidateStarted = resolve;
      });
      restoreFetch();
      restoreFetch = installFetch(async (_input, init) => {
        if (init?.headers?.Authorization === "Bearer stale-token") {
          signalStaleValidateStarted();
          await staleValidatePending;
          return okWithProfileForUser("stale-user");
        }
        return okWithProfile();
      });

      await service.signIn();

      // start() invoked AFTER signIn() has already bumped identityGeneration,
      // with nothing bumping it again before the race below - it captures the
      // SAME generation the live attempt is using, so only
      // `authResolvedDuringStart` (not the generation fence) can stop it.
      const overlappingStart = service.start();
      await staleValidateStarted;

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "fresh-token",
        refreshToken: "fresh-token-refresh",
      });
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe("fresh-token");
      });

      // Let the stale rehydration resolve now that the fresh identity is live.
      releaseStaleValidate();
      await overlappingStart;

      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-token");
      expect(service.getCurrentSessionSnapshot().profile?.email).toBe(
        "test@example.com",
      );
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("fresh-token", "fresh-token-refresh"),
      );
    });

    it("treats a rejected token save as a product sign-in failure and stays retryable", async () => {
      const { service, host } = makeService();
      await service.start();

      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = (): Promise<SignInSaveResult> =>
        Promise.reject(new Error("disk full"));

      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "unsaved-token",
        refreshToken: "unsaved-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-out");
      });
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
      expect(service.getCurrentSessionSnapshot().token).toBeNull();

      // Terminal failure, not a wedge: a retry with a healthy store succeeds.
      host.tokenStore.signIn = originalSignIn;
      await deviceSignIn(service, host, "retry-after-save-failure");
      expect(useAuthStore.getState().status).toBe("signed-in");
    });

    it("a sign-out during a proactive token refresh is not resurrected by the refresh tail", async () => {
      const { service, host } = makeService();
      // 5m of life left → inside the proactive lead window, so an OS resume
      // drives an immediate force-refresh against `/api/v3/auth/refresh`.
      const nearExpiry = jwtExpiringInMs(5 * 60_000);
      await host.tokenStore.signIn(
        { token: nearExpiry, refreshToken: `${nearExpiry}-refresh` },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      restoreFetch();
      const deferredRefresh = createDeferredResponse();
      let signalRefreshStarted: () => void = () => undefined;
      const refreshStarted = new Promise<void>((resolve) => {
        signalRefreshStarted = resolve;
      });
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === REFRESH_URL) {
          signalRefreshStarted();
          return deferredRefresh.promise;
        }
        return okWithProfile();
      });
      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      // The wake-driven proactive refresh dispatches and hangs on /refresh
      // inside `tokenStore.rotate`. `delete` is serialized behind that rotate
      // (AuthTokenStore op chain), so signOut must be started while the rotate
      // is in flight and the hang must be released before signOut can finish.
      host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });
      await refreshStarted;

      const signOutPromise = service.signOut();

      const rotated = jwtExpiringInMs(4 * 60 * 60_000);
      deferredRefresh.resolve(
        new Response(
          JSON.stringify({
            token: rotated,
            refreshToken: `${rotated}-refresh`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await signOutPromise;

      // Identity-generation fence: the rotate tail must not re-project signed-in
      // after an explicit sign-out won. The file is gone because delete ran after
      // the in-flight rotate finished (op-chain serialization).
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("start()'s rehydration defers to an interactive sign-in that began mid-validation", async () => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "persisted-token", refreshToken: "persisted-token-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      restoreFetch();
      const deferredValidate = createDeferredResponse();
      restoreFetch = installFetch(() => deferredValidate.promise);

      const startPromise = service.start();
      // Let start() get past the token load and dispatch its validation.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");

      deferredValidate.resolve(await okWithProfile());
      await startPromise;

      // The stored-token rehydration must not project the old identity over
      // the interactive attempt the user just started.
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
    });
  });

  describe("credentials file authority (tech plan §5)", () => {
    it("device-flow sign-in writes the file BEFORE the signed-in projection", async () => {
      const { service, host } = makeService();
      await service.start();

      const statusAtWrite: string[] = [];
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        statusAtWrite.push(useAuthStore.getState().status);
        return originalSignIn(tokens, identity);
      };

      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "gate-token",
        refreshToken: "gate-token-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(statusAtWrite).toEqual(["signing-in"]);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("gate-token", "gate-token-refresh"),
      );
    });

    it("explicit signOut deletes the credentials file", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");
      expect(await host.tokenStore.get()).not.toBeNull();

      const signOutCompleted = await service.signOut();

      expect(signOutCompleted).toBe(true);
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("explicit signOut drops the cached chat parts", async () => {
      const { service, host } = makeService();
      const deleted = installCacheStorage();
      try {
        await service.start();
        await deviceSignIn(service, host, "live-token");
        // The injected observation point, checked BEFORE the act: nothing has
        // dropped a cache yet, so the assertion after cannot be satisfied by a
        // recorder that was already non-empty.
        expect(deleted.names).toEqual([]);

        await service.signOut();

        // Leaving the account means leaving the content. The part store is
        // shared across every viewer on the installation, which is sound while
        // they are signed in and is not sound as a residue.
        await vi.waitFor(() =>
          expect(deleted.names).toEqual(["traycer-chat-parts-v1"]),
        );
      } finally {
        deleted.restore();
      }
    });

    it("keeps the cached chat parts when signOut's delete fails", async () => {
      const { service, host } = makeService();
      const deleted = installCacheStorage();
      try {
        await service.start();
        await deviceSignIn(service, host, "sticky-token");
        host.tokenStore.delete = (): Promise<void> =>
          Promise.reject(new Error("EACCES: credentials locked"));

        await service.signOut();

        // Still signed in, so the content is still theirs. The clear rides the
        // path AFTER the delete lands, not the attempt - a failed sign-out that
        // wiped the cache would cost a cold read for a session that never ended.
        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(deleted.names).toEqual([]);
      } finally {
        deleted.restore();
      }
    });

    it("stays signed in when signOut's delete rejects", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "sticky-token");

      host.tokenStore.delete = (): Promise<void> =>
        Promise.reject(new Error("EACCES: credentials locked"));

      const signOutCompleted = await service.signOut();

      expect(signOutCompleted).toBe(false);
      // Failed sign-out must never claim signed-out without the delete landing.
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("sticky-token");
      // The rejecting stub never removed the entry.
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("sticky-token", "sticky-token-refresh"),
      );
    });

    it("reactive 401 rotates the live session and updates the file", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer live-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer live-token"
        ) {
          return okWithRefreshToken("post-401-token");
        }
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer post-401-token"
        ) {
          return okWithProfile();
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");
      expect(service.getCurrentSessionSnapshot().token).toBe("post-401-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("post-401-token", "post-401-token-refresh"),
      );
    });

    it("reactive refresh-rejected demotes to unverified (file kept, session-expired)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "dead-token");

      restoreFetch();
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          return status(401);
        }
        if (url === REFRESH_URL) {
          return status(401);
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("rejected");
      // Demoted rather than signed out - see the sibling test above.
      // The file was already kept before this change; what is new is that the
      // UI no longer throws the user out of local work while it happens.
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("dead-token", "dead-token-refresh"),
      );
    });

    it("reactive refresh-rejected says signed-out-everywhere, not expired, for the user's own epoch revoke", async () => {
      // The LIVE twin of the stored-session case: a signed-in user whose next
      // refresh lands on their own "sign out everywhere". Same hold as the
      // expiry case above (unverified, file kept); the copy is the difference,
      // and it travels on `rotated.rejection` - the outcome string alone
      // cannot tell the two apart, which is how the live arm used to say
      // "expired" for a revoke the stored arm already named.
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "dead-token");

      restoreFetch();
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) return status(401);
        if (url === REFRESH_URL) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: "needs_reauth",
                revocation_scope: "user_epoch",
              }),
              { status: 401, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("rejected");
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGNED_OUT_EVERYWHERE);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("dead-token", "dead-token-refresh"),
      );
    });

    it("start() maps get() faults to store-unavailable (resolves, no runtime teardown)", async () => {
      const { service, host } = makeService();
      host.tokenStore.get = (): Promise<StoredCredentials | null> =>
        Promise.reject(new Error("EACCES: credentials unreadable"));

      // Must resolve (not reject) so HostRuntimeProvider keeps the runtime.
      await expect(service.start()).resolves.toBeUndefined();
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
    });

    it("start() leaves a newer pending sign-in intact when its held get() faults", async () => {
      const { service, host } = makeService();
      let markReadEntered: () => void = () => undefined;
      const readEntered = new Promise<void>((resolve) => {
        markReadEntered = resolve;
      });
      let rejectRead: (error: Error) => void = () => undefined;
      const pendingRead = new Promise<StoredCredentials | null>(
        (_resolve, reject) => {
          rejectRead = (error) => {
            reject(error);
          };
        },
      );
      host.tokenStore.get = (): Promise<StoredCredentials | null> => {
        markReadEntered();
        return pendingRead;
      };

      const starting = service.start();
      await readEntered;
      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");

      rejectRead(
        Object.assign(new Error("EACCES: credentials unreadable"), {
          code: "EACCES",
        }),
      );

      await expect(starting).resolves.toBeUndefined();
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getLastError()).toBeNull();
    });

    it("start() maps rotate() faults to store-unavailable UI signed-out", async () => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "stale-token", refreshToken: "stale-token-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      restoreFetch();
      restoreFetch = installFetch(() => status(401));
      host.tokenStore.rotate = (): Promise<TokenRotateResult> =>
        Promise.reject(new Error("EIO: credentials store fault"));

      await expect(service.start()).resolves.toBeUndefined();
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
      // File kept — automatic failure never deletes.
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("stale-token", "stale-token-refresh"),
      );
    });

    it("start() keeps the stored session available when rotation reports disk-full", async () => {
      const { service, host } = makeService();
      const events: { publish: ((low: boolean) => void) | null } = {
        publish: null,
      };
      const subscribe = host.tokenStore.subscribeSignInStorageLow.bind(
        host.tokenStore,
      );
      host.tokenStore.subscribeSignInStorageLow = (listener) => {
        events.publish = listener;
        return subscribe(listener);
      };
      await host.tokenStore.signIn(
        { token: "stale-token", refreshToken: "stale-token-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      restoreFetch();
      restoreFetch = installFetch(() => status(401));
      host.tokenStore.rotate = (): Promise<TokenRotateResult> => {
        events.publish?.(true);
        return Promise.resolve({
          outcome: "disk-full",
          pair: null,
          rejection: null,
          diskPressure: null,
        });
      };

      await expect(service.start()).resolves.toBeUndefined();

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getCurrentSessionSnapshot().token).toBe("stale-token");
      expect(service.getLastError()).toBeNull();
      expect(useAuthStore.getState().signInStorageLow).toBe(true);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("stale-token", "stale-token-refresh"),
      );
    });

    it("reactive rotate() faults map to store-unavailable (file kept)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      restoreFetch();
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          return status(401);
        }
        return status(500);
      });
      host.tokenStore.rotate = (): Promise<TokenRotateResult> =>
        Promise.reject(new Error("EACCES: rotate blocked"));

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("rejected");
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("live-token", "live-token-refresh"),
      );
    });

    it("reactive disk-full keeps the live session", async () => {
      const { service, host } = makeService();
      const events: { publish: ((low: boolean) => void) | null } = {
        publish: null,
      };
      const subscribe = host.tokenStore.subscribeSignInStorageLow.bind(
        host.tokenStore,
      );
      host.tokenStore.subscribeSignInStorageLow = (listener) => {
        events.publish = listener;
        return subscribe(listener);
      };
      await service.start();
      await deviceSignIn(service, host, "live-token");

      restoreFetch();
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        return url === NEGOTIATED_VALIDATION_URL ? status(401) : status(500);
      });
      host.tokenStore.rotate = (): Promise<TokenRotateResult> => {
        events.publish?.(true);
        return Promise.resolve({
          outcome: "disk-full",
          pair: null,
          rejection: null,
          diskPressure: null,
        });
      };

      const outcome = await service.revalidateCurrentContext();

      expect(outcome?.kind).toBe("network-error");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().signInStorageLow).toBe(true);
      expect(service.getCurrentSessionSnapshot().token).toBe("live-token");
      expect(service.getLastError()).toBeNull();
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("live-token", "live-token-refresh"),
      );
    });

    it("commit-failed with a foreign pair does not bind the foreign bearer", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      restoreFetch();
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          return status(401);
        }
        return status(500);
      });
      host.tokenStore.rotate = () =>
        Promise.resolve({
          outcome: "commit-failed" as const,
          diskPressure: null,
          rejection: null,
          pair: {
            token: "foreign-token",
            refreshToken: "foreign-refresh",
            savedAt: new Date().toISOString(),
            user: {
              id: "other-user",
              email: "other@example.com",
              name: "Other User",
            },
          },
        });

      const outcome = await service.revalidateCurrentContext();
      // Foreign commit-failed is treated as transient (network-error to the
      // reactive path): session stays signed in on the original bearer.
      expect(outcome?.kind).toBe("network-error");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("live-token");
      expect(service.getLastError()).toBeNull();
    });
  });

  describe("credentials-file reconcile worker (tech plan §4)", () => {
    it("signed-in + external delete → UI signed-out (no file write)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");
      expect(useAuthStore.getState().status).toBe("signed-in");

      // External delete: mutate the map and fire the watcher event without
      // going through AuthService.signOut (which would also clear the UI).
      host.tokenStoreEntries.clear();
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-out");
      });
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
      // Reconcile never writes — file stays absent.
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("signed-in + external same-user rotation → adopts the new bearer (no write)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      // External rotation: put a new valid token for the same user and notify.
      host.tokenStoreEntries.set("traycer.token", {
        token: "external-rotated",
        refreshToken: "external-rotated-refresh",
        savedAt: new Date().toISOString(),
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer external-rotated"
        ) {
          return okWithProfile();
        }
        return status(500);
      });
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(
          "external-rotated",
        );
      });
      expect(useAuthStore.getState().status).toBe("signed-in");
      // Still the external write — reconcile did not re-signIn.
      expect(await host.tokenStore.get()).toEqual(
        expect.objectContaining({ token: "external-rotated" }),
      );
    });

    it("stale reconcile does not clobber a concurrent signIn", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await service.start();

      // Hang the first validate so a reconcile from a pre-signIn notify stays
      // mid-flight while the interactive sign-in completes.
      restoreFetch();
      const deferredValidate = createDeferredResponse();
      let validateCalls = 0;
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          validateCalls += 1;
          if (validateCalls === 1) {
            return deferredValidate.promise;
          }
          return okWithProfile();
        }
        return status(500);
      });

      // Pre-seed a foreign/stale file and fire reconcile (validate hangs).
      host.tokenStoreEntries.set("traycer.token", {
        token: "stale-external",
        refreshToken: "stale-external-refresh",
        savedAt: new Date().toISOString(),
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });
      host.notifyTokenStoreChanged();
      // Let the reconcile start its validate await.
      await vi.advanceTimersByTimeAsync(0);

      // Interactive sign-in wins (bumps identityGeneration).
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "fresh-sign-in",
        refreshToken: "fresh-sign-in-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-sign-in");

      // Release the stale reconcile's validation — it must drop on generation.
      deferredValidate.resolve(await okWithProfile());
      await vi.advanceTimersByTimeAsync(20);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-sign-in");
    });

    it("ingestProjectedSessionSnapshot drops a projection when generation moved", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      restoreFetch();
      const deferredValidate = createDeferredResponse();
      restoreFetch = installFetch(() => deferredValidate.promise);

      const generationBefore = service.getIdentityGeneration();
      const ingestPromise = service.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token: "projected-token",
        profile: {
          userId: "user-1",
          userName: "Test User",
          email: "test@example.com",
          avatarUrl: null,
        },
        contextMetadata: null,
        signedOutCause: null,
      });

      // Supersede the projection: local sign-out bumps identityGeneration.
      await service.signOut();
      expect(service.getIdentityGeneration()).toBeGreaterThan(generationBefore);
      expect(useAuthStore.getState().status).toBe("signed-out");

      deferredValidate.resolve(await okWithProfile());
      await ingestPromise;

      // Stale projection must not resurrect signed-in.
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
    });

    it("ingestProjectedSessionSnapshot defers to a reconcile that adopts a newer bearer mid-validate", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      // Hang only the projection's validate; the reconcile's validate of the
      // newer file token must still resolve so adopt can land mid-flight.
      restoreFetch();
      const deferredProjectionValidate = createDeferredResponse();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          const auth = init?.headers?.Authorization ?? "";
          if (auth === "Bearer projected-token") {
            return deferredProjectionValidate.promise;
          }
          if (auth === "Bearer file-newer-token") {
            return okWithProfile();
          }
        }
        return status(500);
      });

      const ingestPromise = service.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token: "projected-token",
        profile: {
          userId: "user-1",
          userName: "Test User",
          email: "test@example.com",
          avatarUrl: null,
        },
        contextMetadata: null,
        signedOutCause: null,
      });
      // Let the ingest reach its hung validate await.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      // Concurrent file-watcher reconcile adopts a different valid token.
      // This changes currentBearer without bumping identityGeneration.
      host.tokenStoreEntries.set("traycer.token", {
        token: "file-newer-token",
        refreshToken: "file-newer-token-refresh",
        savedAt: new Date().toISOString(),
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(
          "file-newer-token",
        );
      });

      deferredProjectionValidate.resolve(await okWithProfile());
      await ingestPromise;

      // Projection must not clobber the file-authoritative newer bearer.
      expect(service.getCurrentSessionSnapshot().token).toBe(
        "file-newer-token",
      );
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
  });

  describe("legacy credentials migration (tech plan §6 start pre-step)", () => {
    const LEGACY_ACCESS_KEY = "traycer.token";
    const LEGACY_REFRESH_KEY = "traycer.refresh-token";

    function seedLegacy(host: MockRunnerHost): void {
      host.secureStorageEntries.set(LEGACY_ACCESS_KEY, "legacy-access");
      host.secureStorageEntries.set(LEGACY_REFRESH_KEY, "legacy-refresh");
    }

    // `/api/v3/user` answers the identity probe + startup validate; the refresh
    // endpoint mints the migrated pair (or rejects with a transport failure).
    function installUserAndRefresh(refresh: "ok" | "network"): () => void {
      return installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.endsWith("/api/v3/auth/refresh")) {
          return refresh === "network"
            ? Promise.reject(new Error("refresh network"))
            : Promise.resolve(
                new Response(
                  JSON.stringify({
                    token: "migrated-token",
                    refreshToken: "migrated-refresh",
                  }),
                  {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                  },
                ),
              );
        }
        return okWithProfile();
      });
    }

    it("F absent + legacy present → migrates, wipes the legacy slots, and signs in", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      restoreFetch = installUserAndRefresh("ok");

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(host.secureStorageEntries.has(LEGACY_REFRESH_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(
        service.getRequestContextProvider().current()?.identity.userId,
      ).toBe("user-1");
      // The file now holds the pair rotated from the legacy refresh token.
      expect((await host.tokenStore.get())?.token).toBe("migrated-token");
    });

    it("F present + legacy present → file-wins, legacy wiped, existing session kept", async () => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "file-token", refreshToken: "file-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      seedLegacy(host);
      restoreFetch = installUserAndRefresh("ok");

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-in");
      // The pre-existing file session is not overwritten by the legacy remnant.
      expect((await host.tokenStore.get())?.token).toBe("file-token");
    });

    it("probe network error → retryable, keeps the legacy slots for a later launch", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        // The identity probe itself fails: nothing is spent, migration defers.
        return url.endsWith("/api/v3/user")
          ? Promise.reject(new Error("user probe network"))
          : Promise.reject(new Error("unexpected call"));
      });

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(true);
      expect(host.secureStorageEntries.has(LEGACY_REFRESH_KEY)).toBe(true);
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("terminal-dead (legacy refresh rejected, F absent) → wipes the legacy slots and lands signed out", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        // Identity probe valid, but the legacy refresh is explicitly rejected.
        return url.endsWith("/api/v3/auth/refresh")
          ? status(400)
          : okWithProfile();
      });

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(host.secureStorageEntries.has(LEGACY_REFRESH_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("identity-unknown (legacy access expired, F absent) → wipes the legacy slots and lands signed out", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      restoreFetch = installFetch(() => status(401)); // /user rejects → unknowable

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("no legacy slots → migration is a no-op and wipes nothing", async () => {
      const { service, host } = makeService();
      host.secureStorageEntries.set("unrelated.key", "keep-me");
      restoreFetch = installFetch(() => okWithProfile());

      await service.start();

      expect(host.secureStorageEntries.get("unrelated.key")).toBe("keep-me");
      expect(useAuthStore.getState().status).toBe("signed-out");
    });
  });

  /**
   * Which bearers may be read as a SERVER-TIME sample (clock-skew tracker,
   * `iat` input).
   *
   * An `iat` is a reading of authn's clock only while the token's age is
   * bounded by the round trip that just minted it. For anything else it is the
   * token's AGE, and feeding that to the tracker reports a skew that does not
   * exist - an app-wide false banner, plus every transport made eligible to
   * park on the next unrelated auth failure.
   */
  describe("server-time sampling from adopted bearers", () => {
    /** A JWT issued `agoMs` in the past and still valid for an hour. */
    function jwtIssuedAgo(agoMs: number): string {
      const nowSeconds = Math.trunc(Date.now() / 1000);
      const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
      const payload = base64url(
        JSON.stringify({
          id: "user-1",
          iat: nowSeconds - Math.trunc(agoMs / 1000),
          exp: nowSeconds + 3_600,
        }),
      );
      return `${header}.${payload}.signature`;
    }

    /** Parks the app-wide tracker on a known-good verdict. */
    function resetAppClockToOk(): void {
      const now = Date.now();
      appServerClock.recordServerTimeMs(now, now);
      expect(appServerClock.currentState().verdict).toBe("ok");
    }

    it("does NOT sample a stale-but-valid bearer adopted from the credentials file", async () => {
      // The scenario, and it is an ordinary one on a CORRECT clock: window B
      // mints a token; window A sits backgrounded past the 5-minute threshold,
      // reconciles, and adopts it. The adopted token's `iat` is legitimately
      // that old.
      resetAppClockToOk();
      const staleButValid = jwtIssuedAgo(30 * 60_000);

      // POSITIVE CONTROL, on a throwaway tracker so the singleton stays clean:
      // this token IS old enough to move a verdict if anything samples it, so
      // the assertion below cannot pass merely because the fixture was too
      // fresh to matter.
      const control = new ServerTimeOffsetTracker({
        nowMs: () => Date.now(),
        monotonicNowMs: () => performance.now(),
        enterSkewMs: DEFAULT_SKEW_ENTER_MS,
        exitSkewMs: DEFAULT_SKEW_EXIT_MS,
      });
      control.recordFreshlyIssuedToken(staleButValid);
      expect(control.currentState().verdict).toBe("skewed");

      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      // External same-user rotation: a sibling window's committed pair, which
      // reconcile adopts through `rotateLiveBearer`.
      host.tokenStoreEntries.set("traycer.token", {
        token: staleButValid,
        refreshToken: "external-rotated-refresh",
        savedAt: new Date().toISOString(),
        user: DEFAULT_IDENTITY,
      });
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === `Bearer ${staleButValid}`
        ) {
          return okWithProfile();
        }
        return status(500);
      });
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(staleButValid);
      });
      // The adoption happened; the verdict did not move.
      expect(appServerClock.currentState().verdict).toBe("ok");

      resetAppClockToOk();
    });
  });

  describe("environment calls stop at the sign-in an operation began on", () => {
    const ITEMS_URL =
      "http://localhost:5005/api/v3/environments/env-1/items?kind=mcp_server";
    const SERVER_URL =
      "http://localhost:5005/api/v3/environments/env-1/mcp-servers/srv-1";

    const SAVE: EnvironmentConfigurationMcpServerPutRequestV11 = {
      environmentId: "env-1",
      serverId: "srv-1",
      name: "github",
      transport: "http",
      url: "https://mcp.example.com",
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      offFor: [],
      credential: { kind: "unchanged" },
    };

    interface Sent {
      readonly url: string;
      readonly method: string;
      readonly authorization: string;
    }

    function installEnvironmentFetch(
      beforeAnswer: () => Promise<void>,
    ): Sent[] {
      const sent: Sent[] = [];
      restoreFetch();
      restoreFetch = installFetch(async (input, init) => {
        const url = String(input);
        if (!url.includes("/api/v3/environments/")) {
          return init?.headers?.Authorization === "Bearer account-b-token"
            ? okWithProfileForUser("user-2")
            : okWithProfile();
        }
        sent.push({
          url,
          method: init?.method ?? "GET",
          authorization: init?.headers?.Authorization ?? "",
        });
        if (url !== ITEMS_URL) {
          return Response.json({ code: "item_refused" }, { status: 400 });
        }
        await beforeAnswer();
        return Response.json({
          items: [
            {
              kind: "mcp_server",
              key: "github",
              os: null,
              value: { mcpServerId: "srv-1", toolToggles: {} },
              revision: 3,
              updatedAt: 1,
              writtenBy: { source: "dashboard", hostId: null, hostName: null },
            },
          ],
        });
      });
      return sent;
    }

    async function signedIn(): Promise<{
      service: AuthService;
      host: MockRunnerHost;
    }> {
      const made = makeService();
      await made.service.start();
      await deviceSignIn(made.service, made.host, "account-a-token");
      return made;
    }

    it("sends both of a save's requests while its sign-in holds", async () => {
      const { service } = await signedIn();
      const sent = installEnvironmentFetch(() => Promise.resolve());

      await expect(
        putConfigurationMcpServer(service.environmentCloud(), SAVE, 3),
      ).resolves.toEqual({
        outcome: "refused",
        reason: "item_refused",
        serverId: null,
      });

      expect(sent).toEqual([
        {
          url: ITEMS_URL,
          method: "GET",
          authorization: "Bearer account-a-token",
        },
        {
          url: SERVER_URL,
          method: "PATCH",
          authorization: "Bearer account-a-token",
        },
      ]);
    });

    it("never sends a save's write once another person's session replaces it", async () => {
      const { service } = await signedIn();
      const cloud = service.environmentCloud();
      const sent = installEnvironmentFetch(() => {
        service.applyExternalSession(
          externalSessionForUser("user-2", "account-b-token"),
        );
        return Promise.resolve();
      });

      await expect(putConfigurationMcpServer(cloud, SAVE, 3)).rejects.toThrow(
        "Connect to manage settings.",
      );

      expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
      expect(sent.map((request) => request.url)).toEqual([ITEMS_URL]);
    });

    it("never sends a save's write once the same person signs in again", async () => {
      const { service, host } = await signedIn();
      const cloud = service.environmentCloud();
      const sent = installEnvironmentFetch(() =>
        deviceSignIn(service, host, "account-a-token-2"),
      );

      await expect(putConfigurationMcpServer(cloud, SAVE, 3)).rejects.toThrow(
        "Connect to manage settings.",
      );

      expect(sent.map((request) => request.url)).toEqual([ITEMS_URL]);
    });
  });
});
