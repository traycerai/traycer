import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import { authenticatedUserResponseRecordV100 } from "@traycer/protocol/auth/registry";
import type { SubscriptionStatus } from "@traycer/protocol/auth";
import { authenticatedUser31Schema } from "@traycer/protocol/environment/multi-environment";
import {
  directory,
  user31Bytes,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { authUserQueryOptions } from "@/hooks/auth/use-auth-user-query";
import {
  AuthService,
  AUTH_ERROR_LAUNCH_FAILED,
  AUTH_ERROR_SESSION_EXPIRED,
} from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";

// Mirrors `provisional-session-snapshot.ts`'s module-private key. Not exported
// there on purpose (nothing but `AuthService` should address the slot), so the
// literal is duplicated here rather than imported.
const SNAPSHOT_KEY = "traycer.auth.provisionalSession.v1";

type FetchHandler = (
  input: unknown,
  init:
    | {
        readonly method?: string;
        readonly headers?: Record<string, string>;
        readonly body?: BodyInit | null;
        readonly signal?: AbortSignal | null;
      }
    | undefined,
) => Promise<Response>;

interface DeferredResponse {
  readonly promise: Promise<Response>;
  resolve(response: Response): void;
}

const trackedServices: AuthService[] = [];

function makeService(): { service: AuthService; host: MockRunnerHost } {
  return makeShellService(undefined);
}

/** `hasLocalHost: false` is the phone; `undefined` is the desktop default. */
function makeShellService(hasLocalHost: boolean | undefined): {
  service: AuthService;
  host: MockRunnerHost;
} {
  const host = new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost,
    traycerCli: undefined,
  });
  const service = new AuthService({ runnerHost: host });
  trackedServices.push(service);
  return { service, host };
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

function status(code: number): Promise<Response> {
  return Promise.resolve(new Response(null, { status: code }));
}

/** A real macrotask flush - the only thing that can wait out a fire-and-forget background settle. */
function flush(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function signInStoredCredentials(
  host: MockRunnerHost,
  userId: string,
  token: string,
): Promise<void> {
  await host.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: userId, email: `${userId}@example.com`, name: "Test User" },
  );
}

function authenticatedUserRawPayload(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
): unknown {
  return {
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
      subscriptionStatus,
      hasPaymentMethod: false,
      isInTrial: false,
      rechargeRateSeconds: 0,
    },
    teamSubscriptions: [],
    payAsYouGoUsage: { allowPayAsYouGo: false },
  };
}

/** The major-1 value a snapshot persists - the record's frozen shape, not the latest. */
type MajorOneUser = z.infer<typeof authenticatedUserResponseRecordV100.schema>;

/** The protocol-parsed value, for seeding a snapshot with a genuine major-1 user. */
function authenticatedUser(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
): MajorOneUser {
  return authenticatedUserResponseRecordV100.schema.parse(
    authenticatedUserRawPayload(userId, subscriptionStatus),
  );
}

function okWithUser(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
): Promise<Response> {
  return Promise.resolve(
    new Response(
      JSON.stringify(authenticatedUserRawPayload(userId, subscriptionStatus)),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    ),
  );
}

interface SnapshotEnvelope {
  readonly schemaVersion: { readonly major: number; readonly minor: number };
  readonly userId: string;
  readonly user: unknown;
}

function seedSnapshot(host: MockRunnerHost, envelope: SnapshotEnvelope): void {
  host.secureStorageEntries.set(SNAPSHOT_KEY, JSON.stringify(envelope));
}

function validSnapshotEnvelope(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
): SnapshotEnvelope {
  return {
    schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
    userId,
    user: authenticatedUser(userId, subscriptionStatus),
  };
}

/** Vary the name for same-user profile updates. */
function authenticatedUserRawPayloadWithName(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  name: string,
): unknown {
  return {
    user: {
      id: userId,
      name,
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
      subscriptionStatus,
      hasPaymentMethod: false,
      isInTrial: false,
      rechargeRateSeconds: 0,
    },
    teamSubscriptions: [],
    payAsYouGoUsage: { allowPayAsYouGo: false },
  };
}

function authenticatedUserWithName(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  name: string,
): MajorOneUser {
  return authenticatedUserResponseRecordV100.schema.parse(
    authenticatedUserRawPayloadWithName(userId, subscriptionStatus, name),
  );
}

function okWithUserNamed(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  name: string,
): Promise<Response> {
  return Promise.resolve(
    new Response(
      JSON.stringify(
        authenticatedUserRawPayloadWithName(userId, subscriptionStatus, name),
      ),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    ),
  );
}

function validSnapshotEnvelopeWithName(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  name: string,
): SnapshotEnvelope {
  return {
    schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
    userId,
    user: authenticatedUserWithName(userId, subscriptionStatus, name),
  };
}

interface RawTeam {
  readonly id: string;
  readonly slug: string;
}

/** Vary team membership separately from team order. */
function authenticatedUserRawPayloadWithTeams(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  teams: readonly RawTeam[],
): unknown {
  return {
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
      subscriptionStatus,
      hasPaymentMethod: false,
      isInTrial: false,
      rechargeRateSeconds: 0,
    },
    teamSubscriptions: teams.map((team) => ({
      id: `sub-team-${team.id}`,
      userID: null,
      orgID: null,
      teamID: team.id,
      customerId: `cus-team-${team.id}`,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      subscriptionExpiry: null,
      trialEndsAt: null,
      subscriptionStatus,
      hasPaymentMethod: false,
      isInTrial: false,
      rechargeRateSeconds: 0,
      totalPlanCredits: 0,
      hasActiveBundle: false,
      bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
      team: {
        id: team.id,
        slug: team.slug,
        avatarUrl: null,
        privacyMode: false,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    })),
    payAsYouGoUsage: { allowPayAsYouGo: false },
  };
}

function authenticatedUserWithTeams(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  teams: readonly RawTeam[],
): MajorOneUser {
  return authenticatedUserResponseRecordV100.schema.parse(
    authenticatedUserRawPayloadWithTeams(userId, subscriptionStatus, teams),
  );
}

function okWithUserTeams(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  teams: readonly RawTeam[],
): Promise<Response> {
  return Promise.resolve(
    new Response(
      JSON.stringify(
        authenticatedUserRawPayloadWithTeams(userId, subscriptionStatus, teams),
      ),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "x-traycer-user-record-version": "1.0",
        },
      },
    ),
  );
}

function validSnapshotEnvelopeWithTeams(
  userId: string,
  subscriptionStatus: SubscriptionStatus,
  teams: readonly RawTeam[],
): SnapshotEnvelope {
  return {
    schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
    userId,
    user: authenticatedUserWithTeams(userId, subscriptionStatus, teams),
  };
}

function base64url(value: unknown): string {
  return btoa(JSON.stringify(value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** A real JWS-shaped token with a four-hour life whose `exp` is `seconds` from now. */
function expiringJwt(seconds: number): string {
  const exp = Math.trunc(Date.now() / 1000) + seconds;
  const claims = { iat: exp - 4 * 3600, exp };
  return `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url(claims)}.signature`;
}

/** A real JWS-shaped token whose payload decodes to an `exp` already in the past. */
function expiredJwt(): string {
  return expiringJwt(-3600);
}

interface AuthnRequest {
  readonly path: string;
  readonly authorization: string;
}

interface AuthnFake {
  readonly requests: AuthnRequest[];
  refresh: (signal: AbortSignal | null) => Promise<Response>;
  user: (bearer: string) => Promise<Response>;
}

const ROTATED_TOKEN = "rotated-token";

function rotatedPair(token: string): Promise<Response> {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        token,
        refreshToken: `${token}-refresh`,
        accessToken: token,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
}

/** A network that swallows the request: it fails only when the caller gives up. */
function stalledRequest(signal: AbortSignal | null): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(new Error("aborted"));
    });
  });
}

function refreshCount(authn: AuthnFake): number {
  return authn.requests.filter((request) =>
    request.path.includes("/auth/refresh"),
  ).length;
}

/**
 * The distinct bearers authn was asked to authenticate. The refresh request is
 * excluded: it names the pair being rotated, expired access token included.
 */
function presentedBearers(authn: AuthnFake): string[] {
  const bearers = authn.requests
    .filter((request) => !request.path.includes("/auth/refresh"))
    .map((request) => request.authorization.replace("Bearer ", ""));
  return [...new Set(bearers)];
}

const statusSubscriptions: Array<() => void> = [];

/**
 * Holds every `/user` read until the returned response is resolved, except the
 * expired bearer's, which authn refuses outright. Each held read gets its own
 * copy: the credentials watcher asks alongside startup.
 */
function holdUserReads(authn: AuthnFake): DeferredResponse {
  const held = createDeferredResponse();
  // `expiredJwt()` is the only bearer these cases sign that way.
  authn.user = (bearer) =>
    bearer.endsWith(".signature")
      ? status(401)
      : held.promise.then((response) => response.clone());
  return held;
}

function recordStatuses(): string[] {
  const statuses: string[] = [];
  const unsubscribe = useAuthStore.subscribe((state) => {
    statuses.push(state.status);
  });
  statusSubscriptions.push(unsubscribe);
  return statuses;
}

async function seedExpiredSession(host: MockRunnerHost): Promise<string> {
  const token = expiredJwt();
  await signInStoredCredentials(host, "user-1", token);
  seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
  return token;
}

const unverifiedMainSession = () =>
  Promise.resolve({
    status: "unverified" as const,
    token: null,
    profile: null,
    credentialVersion: 0,
    verified: false,
  });

const SHELLS = [
  {
    shell: "desktop",
    hasLocalHost: undefined,
    refusedStatus: "unverified",
    start: (service: AuthService) =>
      service.startWithMainSession(unverifiedMainSession),
  },
  {
    shell: "phone",
    hasLocalHost: false,
    refusedStatus: "signed-out",
    start: (service: AuthService) => service.start(),
  },
];

describe("AuthService provisional boot session", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    restoreFetch = installFetch(() => okWithUser("user-1", "FREE"));
  });

  afterEach(() => {
    statusSubscriptions.splice(0).forEach((unsubscribe) => unsubscribe());
    while (trackedServices.length > 0) {
      const service = trackedServices.pop();
      if (service !== undefined) {
        service.dispose();
      }
    }
    useAuthStore.getState().setSignedOut();
    vi.useRealTimers();
    restoreFetch();
  });

  function pagedIdentity(): Response {
    const parsed = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
    return Response.json(
      {
        ...parsed,
        actingAs: null,
        environments: {
          ...parsed.environments,
          directory: { ...directory, authorized: [], nextCursor: "next" },
        },
      },
      {
        headers: {
          "x-traycer-user-record-version": "3.1",
          "x-traycer-scoped-methods": "scoped.directory.list@1.0",
        },
      },
    );
  }

  it.each(SHELLS)(
    "$shell retains the rotated session when a cursor restart returns truncated JSON",
    async ({ hasLocalHost }) => {
      const { service, host } = makeShellService(hasLocalHost);
      await signInStoredCredentials(host, "person", "old-token");
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("person", "PRO"));
      await service.start();
      const rotate = vi.spyOn(host.tokenStore, "rotate").mockResolvedValue({
        outcome: "applied",
        diskPressure: null,
        rejection: null,
        pair: {
          token: "new-token",
          refreshToken: "new-refresh",
          savedAt: "2026-01-01T00:00:00.000Z",
          user: { id: "person", name: "Reader", email: "person@example.com" },
        },
      });
      restoreFetch();
      const requests: string[] = [];
      restoreFetch = installFetch(async (input, init) => {
        if (init?.headers?.Authorization === "Bearer old-token")
          return status(401);
        const url = new URL(String(input));
        requests.push(url.pathname);
        if (url.searchParams.has("cursor")) return status(409);
        if (requests.length === 1) return pagedIdentity();
        return new Response("{", {
          headers: { "x-traycer-user-record-version": "3.1" },
        });
      });
      const outcome = await service.revalidateCurrentContext();
      await flush();
      expect(requests).toEqual([
        "/api/v3/user/negotiated",
        "/api/v3/environments/directory",
        "/api/v3/user/negotiated",
      ]);
      expect(outcome).toMatchObject({
        kind: "valid",
        user: { environments: { teams: [{ teamId: "team" }] } },
      });
      expect(rotate).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(
        service.getRequestContextProvider().current()?.credentials.isReleased,
      ).toBe(false);
    },
  );

  it("publishes team names and scoped methods from the same restarted directory", async () => {
    const { service, host } = makeService();
    await signInStoredCredentials(host, "person", "persisted-token");
    const teams = authenticatedUserWithTeams("person", "FREE", [
      { id: "team", slug: "new-team" },
    ]);
    const user = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
    const completed = Promise.withResolvers<void>();
    statusSubscriptions.push(
      useAuthStore.subscribe((state) => {
        if (state.contextMetadata?.directory?.nextCursor === null)
          completed.resolve();
      }),
    );
    let first = true;
    restoreFetch();
    restoreFetch = installFetch(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.has("cursor")) return status(409);
      if (!url.pathname.endsWith("/user/negotiated")) return status(404);
      if (first) {
        first = false;
        return pagedIdentity();
      }
      return Response.json(
        { ...user, actingAs: null, teamSubscriptions: teams.teamSubscriptions },
        {
          headers: {
            "x-traycer-user-record-version": "3.1",
            "x-traycer-scoped-methods":
              "scoped.directory.list@1.0,scoped.directory.discovery@1.0",
          },
        },
      );
    });
    await service.start();
    await completed.promise;
    const state = useAuthStore.getState();
    expect(state.shareableTeams).toMatchObject([
      { teamId: "team", slug: "new-team" },
    ]);
    expect(
      state.contextMetadata?.scopedMethods?.has("scoped.directory.discovery"),
    ).toBe(true);
  });

  it("keeps a complete directory mounted while refreshing a later page for the same viewer", async () => {
    const { service, host } = makeService();
    await signInStoredCredentials(host, "person", "persisted-token");
    const viewer = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
    const page = createDeferredResponse();
    const requested = Promise.withResolvers<void>();
    restoreFetch();
    restoreFetch = installFetch(() =>
      Promise.resolve(
        Response.json(
          { ...viewer, actingAs: null },
          {
            headers: {
              "x-traycer-user-record-version": "3.1",
              "x-traycer-scoped-methods": "scoped.directory.list@1.0",
            },
          },
        ),
      ),
    );
    await service.start();
    const before = useAuthStore.getState().contextMetadata?.directory;
    expect(before).toEqual(directory);
    restoreFetch();
    restoreFetch = installFetch((input) => {
      if (new URL(String(input)).searchParams.has("cursor")) {
        requested.resolve();
        return page.promise;
      }
      return Promise.resolve(pagedIdentity());
    });
    const refresh = service.fetchAuthenticatedUser();
    await requested.promise;
    expect(useAuthStore.getState().contextMetadata?.directory).toBe(before);
    const sibling = {
      ...directory.authorized[0],
      isDefault: false,
      environmentId: "env_00000000000000000000000009",
      name: "Analytics",
      orderKey: "b",
    };
    page.resolve(
      Response.json({
        ...directory,
        authorized: [...directory.authorized, sibling],
      }),
    );
    await refresh;
    expect(
      useAuthStore.getState().contextMetadata?.directory?.authorized,
    ).toEqual([...directory.authorized, sibling]);
  });

  it.each(["current", "signed out"])(
    "publishes a late page only to its original session (%s)",
    async (session) => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "person", "persisted-token");
      const page = createDeferredResponse();
      let requested = false;
      restoreFetch();
      restoreFetch = installFetch(async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/user/negotiated")) return pagedIdentity();
        if (url.searchParams.has("cursor")) {
          requested = true;
          return page.promise;
        }
        return status(404);
      });
      await service.start();
      expect(requested).toBe(true);
      expect(
        useAuthStore.getState().contextMetadata?.directory,
      ).toBeUndefined();
      expect(useAuthStore.getState().contextMetadata?.directoryIncomplete).toBe(
        true,
      );
      if (session === "signed out") await service.signOut();
      page.resolve(Response.json(directory));
      await flush();
      const state = useAuthStore.getState();
      if (session === "current") {
        expect(state.contextMetadata?.directory).toEqual(directory);
        expect(state.contextMetadata?.directoryIncomplete).toBeUndefined();
        expect(host.secureStorageEntries.get(SNAPSHOT_KEY)).not.toContain(
          "directory",
        );
      } else {
        expect(state.status).toBe("signed-out");
        expect(state.contextMetadata).toBeNull();
      }
    },
  );

  it.each(SHELLS)(
    "$shell saves a link login before the directory responds and stays signed in after a 503",
    async ({ hasLocalHost }) => {
      vi.useFakeTimers();
      const { service, host } = makeShellService(hasLocalHost);
      const page = createDeferredResponse();
      const stored: string[] = [];
      restoreFetch();
      restoreFetch = installFetch(async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/link/claim"))
          return Response.json({
            status: "claimed",
            secret: "S".repeat(43),
            interval: 1,
          });
        if (url.pathname.endsWith("/link/token"))
          return Response.json({
            token: "good-token",
            refreshToken: "good-refresh",
            familyId: "f",
          });
        if (url.pathname.endsWith("/user/negotiated")) return pagedIdentity();
        if (url.searchParams.has("cursor")) {
          const saved = await host.tokenStore.get();
          if (saved) stored.push(saved.token);
          return page.promise;
        }
        return status(404);
      });
      const login = service.signInWithLinkCode("ABCDE-FGHJK");
      await vi.advanceTimersByTimeAsync(1100);
      expect(stored).toEqual(["good-token"]);
      expect(useAuthStore.getState().status).toBe("signed-in");
      await expect(login).resolves.toMatchObject({ kind: "signed-in" });
      page.resolve(new Response(null, { status: 503 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getLastError()).toBeNull();
      expect(await host.tokenStore.get()).toMatchObject({
        token: "good-token",
        refreshToken: "good-refresh",
      });
    },
  );

  it.each(SHELLS)(
    "$shell consumes an empty 3.1 directory without persisting it",
    async ({ hasLocalHost }) => {
      const { service, host } = makeShellService(hasLocalHost);
      await signInStoredCredentials(host, "person", "persisted-token");
      const parsed = authenticatedUser31Schema.parse(JSON.parse(user31Bytes));
      const user = authenticatedUser31Schema.parse({
        ...parsed,
        environments: {
          ...parsed.environments,
          directory: { ...directory, authorized: [] },
        },
      });
      vi.spyOn(host, "validateAuthTokenIdentity").mockResolvedValue({
        kind: "valid",
        user,
      });
      await service.start();
      const fetched = await service.fetchAuthenticatedUser();
      expect(fetched?.environments.teams).toEqual([]);
      const persisted = host.secureStorageEntries.get(SNAPSHOT_KEY);
      expect(persisted).toBeDefined();
      expect(persisted).not.toContain("directory");
    },
  );

  describe("A - the fast path exists", () => {
    it("A1: start() resolves signed-in from the snapshot before /api/v3/user ever answers", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      const startPromise = service.start();
      await flush();
      expect(useAuthStore.getState().status).toBe("signed-in");
      await expect(startPromise).resolves.toBeUndefined();

      deferred.resolve(await okWithUser("user-1", "FREE"));
    });

    it("A2: entitlement stays null through the provisional apply, then commits the verdict's tier", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      // Not "FREE" - the stale cached tier must never be read as the answer.
      expect(service.currentSubscriptionStatus()).toBeNull();

      deferred.resolve(await okWithUser("user-1", "PRO"));
      await flush();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("A3: the provisional apply announces once, and a same-user valid verdict adds no further announcement", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      let emissions = 0;
      service.onSessionSnapshotChange(() => {
        emissions += 1;
      });
      // Subscribing fires once synchronously.
      expect(emissions).toBe(1);

      await service.start();
      expect(emissions).toBe(2);

      deferred.resolve(await okWithUser("user-1", "PRO"));
      await flush();
      expect(emissions).toBe(2);
    });

    it("A4: a valid verdict naming a different user id re-signs-in as that identity, with a further announcement", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      let emissions = 0;
      service.onSessionSnapshotChange(() => {
        emissions += 1;
      });
      await service.start();
      expect(emissions).toBe(2);

      deferred.resolve(await okWithUser("user-2", "PRO"));
      await flush();

      expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(emissions).toBe(3);
    });

    it("A5: a same-user valid verdict re-projects a profile that changed since the cached snapshot", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Old Name"),
      );
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      expect(useAuthStore.getState().profile?.userName).toBe("Old Name");

      deferred.resolve(await okWithUserNamed("user-1", "FREE", "New Name"));
      await flush();

      expect(useAuthStore.getState().profile?.userName).toBe("New Name");
    });

    it("A6: an identical same-user verdict leaves the store object untouched", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Stable Name"),
      );
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      const before = useAuthStore.getState().profile;
      const teamsBefore = useAuthStore.getState().shareableTeams;

      deferred.resolve(await okWithUserNamed("user-1", "FREE", "Stable Name"));
      await flush();

      // `setSignedIn` always builds a fresh `safeProfile` object, so object
      // identity is the in-band observable for "the reducer did not run" -
      // no spy needed.
      expect(useAuthStore.getState().profile).toBe(before);
      expect(useAuthStore.getState().shareableTeams).toBe(teamsBefore);
    });

    // Comparing by index would re-project on a reorder and repeat analytics.
    it("A7: THE REDDENING ONE - same teams in a different order is treated as unchanged", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithTeams("user-1", "FREE", [
          { id: "team-a", slug: "alpha" },
          { id: "team-b", slug: "beta" },
        ]),
      );
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      const profileBefore = useAuthStore.getState().profile;
      const teamsBefore = useAuthStore.getState().shareableTeams;
      expect(teamsBefore.map((team) => team.teamId)).toEqual([
        "team-a",
        "team-b",
      ]);

      deferred.resolve(
        await okWithUserTeams("user-1", "FREE", [
          { id: "team-b", slug: "beta" },
          { id: "team-a", slug: "alpha" },
        ]),
      );
      await flush();

      expect(useAuthStore.getState().shareableTeams).toBe(teamsBefore);
      expect(useAuthStore.getState().profile).toBe(profileBefore);
    });

    it("A8: CONTROL - a genuinely different team set (one added) is still treated as changed", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithTeams("user-1", "FREE", [
          { id: "team-a", slug: "alpha" },
          { id: "team-b", slug: "beta" },
        ]),
      );
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      const teamsBefore = useAuthStore.getState().shareableTeams;

      deferred.resolve(
        await okWithUserTeams("user-1", "FREE", [
          { id: "team-a", slug: "alpha" },
          { id: "team-b", slug: "beta" },
          { id: "team-c", slug: "charlie" },
        ]),
      );
      await flush();

      // A7 alone would pass if the teams comparison were missing.
      expect(useAuthStore.getState().shareableTeams).not.toBe(teamsBefore);
      expect(
        useAuthStore.getState().shareableTeams.map((team) => team.teamId),
      ).toEqual(["team-a", "team-b", "team-c"]);
    });
  });

  describe("B - refusal classes fall through to the awaited path", () => {
    async function assertRefusesToTheAwaitedPath(
      service: AuthService,
    ): Promise<void> {
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      const startPromise = service.start();
      await flush();
      expect(useAuthStore.getState().status).toBe("signed-out");

      deferred.resolve(await okWithUser("user-1", "FREE"));
      await startPromise;
      expect(useAuthStore.getState().status).toBe("signed-in");
    }

    it("B5: no snapshot key at all", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B6: secureStorage.get rejects", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      host.secureStorage.get = () =>
        Promise.reject(new Error("secure storage unavailable"));
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B7: the stored value is not JSON", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      host.secureStorageEntries.set(SNAPSHOT_KEY, "not-json{");
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B8: the envelope is malformed", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      host.secureStorageEntries.set(SNAPSHOT_KEY, JSON.stringify({ nope: 1 }));
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B9: the schemaVersion does not match the current protocol record", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, {
        schemaVersion: { major: 0, minor: 9 },
        userId: "user-1",
        user: authenticatedUser("user-1", "FREE"),
      });
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B10: the envelope's userId names a different account than the credentials file", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, {
        schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
        userId: "someone-else",
        user: authenticatedUser("someone-else", "FREE"),
      });
      await assertRefusesToTheAwaitedPath(service);
    });

    // Mismatch one ID at a time. Either check alone can reject B10.

    it("B10a: only the envelope check can refuse - the envelope names another account while its payload agrees with the credentials file", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, {
        schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
        userId: "user-2",
        user: authenticatedUser("user-1", "FREE"),
      });
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B10b: only the post-parse payload check can refuse - the envelope agrees with the credentials file, its payload does not", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, {
        schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
        userId: "user-1",
        user: authenticatedUser("user-2", "FREE"),
      });
      await assertRefusesToTheAwaitedPath(service);
    });

    it("B11: the payload fails the protocol schema", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, {
        schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
        userId: "user-1",
        user: {},
      });
      await assertRefusesToTheAwaitedPath(service);
    });
  });

  describe("C - what happens after the verdict", () => {
    it.each([
      { session: "unverified", cached: false },
      { session: "provisional", cached: true },
    ])(
      "$session desktop session retries within 30 s after a long outage without a wake event",
      async ({ cached }) => {
        vi.useFakeTimers();
        const { service, host } = makeService();
        await signInStoredCredentials(host, "user-1", "persisted-token");
        if (cached) seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
        restoreFetch();
        restoreFetch = installFetch(() => status(503));

        const started = service.startWithMainSession(unverifiedMainSession);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await started;
        expect(useAuthStore.getState().status).toBe(
          cached ? "signed-in" : "unverified",
        );
        expect(service.currentSubscriptionStatus()).toBeNull();

        restoreFetch();
        restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(service.currentSubscriptionStatus()).toBe("PRO");
      },
    );

    it("C13: a network-error verdict leaves the provisional session live with entitlement unknown, and a later successful revalidation commits it without a second announcement", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      restoreFetch();
      restoreFetch = installFetch(() => status(500));

      let emissions = 0;
      service.onSessionSnapshotChange(() => {
        emissions += 1;
      });
      await service.start();
      expect(emissions).toBe(2);
      expect(useAuthStore.getState().status).toBe("signed-in");

      // Exhaust the bounded retry so the background settle actually reaches a
      // network-error verdict rather than stalling mid-backoff.
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.currentSubscriptionStatus()).toBeNull();
      expect(emissions).toBe(2);

      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      // Same-user valid revalidation commits entitlement only - no re-sign-in,
      // so no further announcement.
      expect(emissions).toBe(2);
    });

    it("C13b: desktop provisional network-error retries validation on backoff even after restoreLocal echoes an unverified avatar snapshot", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      restoreFetch();
      restoreFetch = installFetch(() => status(500));

      const snapshots: Array<boolean> = [];
      service.onSessionSnapshotChange((snapshot) => {
        snapshots.push(snapshot.profile?.displayCachedAvatar === true);
      });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Main echoes restoreLocal's unverified cached-avatar snapshot while the
      // initial validation is failing. That echo must not arm an ordinary
      // recovery tick whose already-signed-in settle cancels the provisional
      // validation retry.
      await vi.advanceTimersByTimeAsync(800);
      await service.ingestProjectedSessionSnapshot({
        status: "unverified",
        token: "persisted-token",
        profile: {
          userId: "user-1",
          userName: "user-1 display",
          email: "user-1@example.com",
          avatarUrl: null,
        },
        contextMetadata: null,
        signedOutCause: null,
        desktopAvatar: {
          userName: "user-1 display",
          avatarUrl: null,
        },
      });

      // Exhaust initial validation attempts -> network-error arms bounded retry.
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Once authn answers on the bounded retry, displayCachedAvatar clears
      // and a new session snapshot emits so the desktop bridge hands over the
      // verified bearer to main.
      const emissionsBeforeRecovery = snapshots.length;
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(snapshots.length).toBeGreaterThan(emissionsBeforeRecovery);
      expect(snapshots.at(-1)).toBe(false);
    });

    it("C13c: same-user proactive rotation while provisional validates the replacement bearer instead of stranding displayCachedAvatar", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      const validatedBearers: string[] = [];
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        validatedBearers.push(bearer);
        if (bearer === rotatedToken) {
          return okWithUser("user-1", "PRO");
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      const snapshots: Array<{
        readonly token: string | null;
        readonly provisional: boolean;
      }> = [];
      service.onSessionSnapshotChange((snapshot) => {
        snapshots.push({
          token: snapshot.token,
          provisional: snapshot.profile?.displayCachedAvatar === true,
        });
      });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      expect(useAuthStore.getState().status).toBe("signed-in");

      // Exhaust initial validation attempts -> network-error arms provisional retry.
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Wake fires: refreshScheduler.notifyResumed() rotates the near-expiry
      // bearer first while the old provisional retry is pending.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);

      expect(rotateCalls).toBe(1);
      expect(validatedBearers).toContain(rotatedToken);
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(snapshots.at(-1)).toEqual({
        token: rotatedToken,
        provisional: false,
      });
    });

    it("C13c2: proactive rotation while provisional demotes the live session and keeps local context without a second rotate when validation rejects the replacement", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      const validatedBearers: string[] = [];
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        validatedBearers.push(bearer);
        if (bearer === rotatedToken) {
          return status(401);
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      const retainedContext = service.getRequestContextProvider().current();
      expect(retainedContext).not.toBeNull();

      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Wake triggers proactive refresh of the near-expiry token; validation of
      // the rotated replacement returns 401 and must demote in place without
      // clearing the UI session or rotating the refused replacement again.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);

      expect(rotateCalls).toBe(1);
      expect(validatedBearers).toContain(rotatedToken);
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.credentials.isReleased).toBe(false);
      expect(retainedContext?.cloudAuthorized).toBe(false);
    });

    it("C13c3: proactive replacement hitting transient errors shares a backoff user read across the retry timer, preserves backoff, and demotes in place on 401 without a second rotate", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      let phase: "initial" | "backoff-user-read" | "reject-rotated" = "initial";
      const deferredUserRead = createDeferredResponse();
      let postBackoffRotatedCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (bearer === rotatedToken && phase !== "initial") {
          postBackoffRotatedCalls += 1;
          if (phase === "backoff-user-read" && postBackoffRotatedCalls === 1) {
            return deferredUserRead.promise;
          }
          if (phase === "reject-rotated") {
            return status(401);
          }
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      const retainedContext = service.getRequestContextProvider().current();
      expect(retainedContext).not.toBeNull();

      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      // Wake triggers proactive refresh; initial validation of rotatedToken
      // exhausts transient 500s and schedules the 1s provisional retry.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(rotateCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("signed-in");

      // Start fetchAuthenticatedUser() during the 1s backoff and hold it open
      // across the retry timer: must keep only one outstanding B read.
      phase = "backoff-user-read";
      const userReadResult = service.fetchAuthenticatedUser().then(
        () => "resolved" as const,
        () => "rejected" as const,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(postBackoffRotatedCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(postBackoffRotatedCalls).toBe(1);

      // Exhaust the held user read with 500s: backoff must advance to 2s
      // rather than losing the retry or resetting immediately.
      deferredUserRead.resolve(await status(500));
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await expect(userReadResult).resolves.toBe("rejected");
      expect(postBackoffRotatedCalls).toBe(AUTH_FETCH_MAX_ATTEMPTS);

      await vi.advanceTimersByTimeAsync(1_999);
      expect(postBackoffRotatedCalls).toBe(AUTH_FETCH_MAX_ATTEMPTS);

      // Next backed-off retry returns 401: must keep post-rotation rejection
      // semantics (demote in place, preserve local context, no second rotate).
      phase = "reject-rotated";
      await vi.advanceTimersByTimeAsync(1);

      expect(postBackoffRotatedCalls).toBe(AUTH_FETCH_MAX_ATTEMPTS + 1);
      expect(rotateCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.credentials.isReleased).toBe(false);
      expect(retainedContext?.cloudAuthorized).toBe(false);
    });

    it("C13c4: concurrent fetchAuthenticatedUser joins in-flight proactive post-rotate validation without sending a second check or second rotate on 401", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      const rotatedValidation = createDeferredResponse();
      let rotatedValidationCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (bearer === rotatedToken) {
          rotatedValidationCalls += 1;
          return rotatedValidation.promise;
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      const retainedContext = service.getRequestContextProvider().current();
      expect(retainedContext).not.toBeNull();

      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      // Wake triggers proactive refresh; forceRefresh finishes while B's
      // post-rotation validation stays pending.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);
      expect(rotateCalls).toBe(1);
      expect(rotatedValidationCalls).toBe(1);

      // Concurrent subscription query calls fetchAuthenticatedUser() on the
      // same credential: must join the in-flight validation rather than sending
      // a second /user request or rotating B on 401.
      const userCheck = service.fetchAuthenticatedUser();
      await vi.advanceTimersByTimeAsync(0);
      expect(rotatedValidationCalls).toBe(1);

      rotatedValidation.resolve(await status(401));
      await expect(userCheck).resolves.toBeNull();

      expect(rotatedValidationCalls).toBe(1);
      expect(rotateCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.credentials.isReleased).toBe(false);
      expect(retainedContext?.cloudAuthorized).toBe(false);
    });

    it("C13c5: invalidation queued before a concurrent fetchAuthenticatedUser during proactive post-rotate validation still runs a trailing read for updated teams", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithTeams("user-1", "FREE", [
          { id: "team-old", slug: "team-old" },
        ]),
      );

      const initialRotatedValidation = createDeferredResponse();
      let rotatedValidationCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (bearer === rotatedToken) {
          rotatedValidationCalls += 1;
          if (rotatedValidationCalls === 1) {
            return initialRotatedValidation.promise;
          }
          return okWithUserTeams("user-1", "PRO", [
            { id: "team-new", slug: "team-new" },
          ]);
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      // Wake triggers proactive refresh and leaves B's validation open.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);
      expect(rotateCalls).toBe(1);
      expect(rotatedValidationCalls).toBe(1);

      // Queue invalidation first, then call fetchAuthenticatedUser before B resolves.
      const invalidationRead =
        service.revalidateCurrentContextAfterInvalidation();
      const userRead = service.fetchAuthenticatedUser();
      await vi.advanceTimersByTimeAsync(0);
      expect(rotatedValidationCalls).toBe(1);

      initialRotatedValidation.resolve(
        await okWithUserTeams("user-1", "PRO", [
          { id: "team-old", slug: "team-old" },
        ]),
      );

      const [userResult, invalidationResult] = await Promise.all([
        userRead,
        invalidationRead,
      ]);

      expect(rotatedValidationCalls).toBe(2);
      expect(userResult?.teamSubscriptions.map((team) => team.team.id)).toEqual(
        ["team-old"],
      );
      expect(invalidationResult).toMatchObject({ kind: "valid" });
      if (invalidationResult === null || invalidationResult.kind !== "valid") {
        throw new Error("expected valid invalidation outcome");
      }
      expect(
        invalidationResult.user.teamSubscriptions.map((team) => team.team.id),
      ).toEqual(["team-new"]);
      expect(
        useAuthStore.getState().shareableTeams.map((team) => team.teamId),
      ).toEqual(["team-new"]);
    });

    it("C13c6: fetchUserSessions repair waiting on proactive post-rotate validation does not rotate or re-list after B is demoted on 401", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      const rotatedValidation = createDeferredResponse();
      let listSessionsCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (url.endsWith("/api/v3/user/sessions?include=sandbox")) {
          listSessionsCalls += 1;
          return status(401);
        }
        if (bearer === rotatedToken) {
          return rotatedValidation.promise;
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      const retainedContext = service.getRequestContextProvider().current();
      expect(retainedContext).not.toBeNull();

      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      // Wake triggers proactive A->B refresh and holds B's validation open.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);
      expect(rotateCalls).toBe(1);

      // First sessions list returns unauthorized while B's validation is open;
      // repair must wait on currentRevalidation and stand down once B demotes.
      const controller = new AbortController();
      const sessionsRead = service.fetchUserSessions(controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(listSessionsCalls).toBe(1);

      rotatedValidation.resolve(await status(401));
      await expect(sessionsRead).resolves.toBeNull();

      expect(rotateCalls).toBe(1);
      expect(listSessionsCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.cloudAuthorized).toBe(false);
    });

    it("C13c7: cancelling fetchUserSessions while repair waits on proactive post-rotate validation skips rotation once validation resolves", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      const rotatedValidation = createDeferredResponse();
      let listSessionsCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (url.endsWith("/api/v3/user/sessions?include=sandbox")) {
          listSessionsCalls += 1;
          return status(401);
        }
        if (bearer === rotatedToken) {
          return rotatedValidation.promise;
        }
        return status(500);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);
      expect(rotateCalls).toBe(1);

      const controller = new AbortController();
      const sessionsRead = service.fetchUserSessions(controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(listSessionsCalls).toBe(1);

      controller.abort();
      await expect(sessionsRead).rejects.toThrow();

      rotatedValidation.resolve(await okWithUserTeams("user-1", "PRO", []));
      await vi.advanceTimersByTimeAsync(0);

      expect(rotateCalls).toBe(1);
      expect(listSessionsCalls).toBe(1);
    });

    it("C13d: reactive rotation while provisional validates the replacement once and retains the local plane without a second rotate on rejection", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "token-a");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      let phase: "boot-network-error" | "reactive-reject-both" =
        "boot-network-error";
      const validatedBearers: string[] = [];
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (phase === "boot-network-error") {
          return status(500);
        }
        validatedBearers.push(bearer);
        return status(401);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: "token-b",
            refreshToken: "token-b-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      const retainedContext = service.getRequestContextProvider().current();
      expect(retainedContext).not.toBeNull();

      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Reactive revalidation observes 401 on token-a, rotates to token-b, and
      // gets 401 on token-b: must validate token-b exactly once, retain the
      // local plane as unverified, and never start a second rotate on token-b.
      phase = "reactive-reject-both";
      const outcome = await service.revalidateCurrentContext();
      await vi.advanceTimersByTimeAsync(0);

      expect(outcome).toEqual({ kind: "rejected" });
      expect(rotateCalls).toBe(1);
      expect(validatedBearers).toEqual(["token-a", "token-b"]);
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.credentials.isReleased).toBe(false);
    });

    it("C13d2: reactive post-rotate valid verdict is dropped as superseded when the rotated bearer is revoked mid-validation", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "token-a");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      let phase: "boot" | "reactive" = "boot";
      const tokenBValidation = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (phase === "boot") {
          return status(500);
        }
        if (bearer === "token-b") {
          return tokenBValidation.promise;
        }
        return status(401);
      });

      host.tokenStore.rotate = () =>
        Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: "token-b",
            refreshToken: "token-b-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      phase = "reactive";
      const revalidating = service.revalidateCurrentContext();
      await vi.advanceTimersByTimeAsync(0);

      // A sibling revokes token-b while reactive validation of token-b is in flight.
      service.ingestCloudAuthorizationRevoked("token-b", null);
      expect(useAuthStore.getState().status).toBe("unverified");

      tokenBValidation.resolve(await okWithUser("user-1", "PRO"));
      await expect(revalidating).resolves.toEqual({ kind: "superseded" });
      expect(useAuthStore.getState().status).toBe("unverified");
    });

    it("C13d3: reactive post-rotate 401 during a sibling signing-in attempt defers demotion and notifies revocation with heldVerdict on resume", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "token-a");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      let phase: "boot" | "reactive" = "boot";
      const tokenBValidation = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (phase === "boot") {
          return status(500);
        }
        if (bearer === "token-b") {
          return tokenBValidation.promise;
        }
        return status(401);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: "token-b",
            refreshToken: "token-b-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      const revokedTokens: string[] = [];
      service.onCloudAuthorizationRevoked(({ token }) => {
        revokedTokens.push(token);
      });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      const retainedContext = service.getRequestContextProvider().current();
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      phase = "reactive";
      const revalidating = service.revalidateCurrentContext();
      await vi.advanceTimersByTimeAsync(0);

      service.ingestPresentation({
        kind: "signing-in",
        attemptId: "attempt-reactive",
        ownerWindowId: "win-2",
      });
      expect(useAuthStore.getState().status).toBe("signing-in");

      tokenBValidation.resolve(await status(401));
      await expect(revalidating).resolves.toEqual({ kind: "superseded" });
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(revokedTokens).toEqual([]);
      expect(rotateCalls).toBe(1);

      // Sibling attempt cancels: committed session returns, then deferred
      // post-rotation rejection runs with heldVerdict=true (notifying
      // revocation and demoting to unverified without a second rotate).
      service.ingestPresentation({
        kind: "idle",
        attemptId: "attempt-reactive",
        ownerWindowId: "win-2",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(revokedTokens).toEqual(["token-b"]);
      expect(rotateCalls).toBe(1);
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.credentials.isReleased).toBe(false);
    });

    it("C13e: a sibling relayed sign-in defers provisional validation outcomes and resumes validation once the attempt cancels", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      restoreFetch();
      restoreFetch = installFetch(() => status(500));

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Next provisional retry starts and is awaiting when a sibling window
      // projects signing-in.
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);
      await vi.advanceTimersByTimeAsync(1_000);

      service.ingestPresentation({
        kind: "signing-in",
        attemptId: "attempt-1",
        ownerWindowId: "win-2",
      });
      expect(useAuthStore.getState().status).toBe("signing-in");

      // Valid verdict lands during the sibling attempt: must defer rather than
      // drop the retry behind signing-in.
      deferred.resolve(await okWithUser("user-1", "PRO"));
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().status).toBe("signing-in");

      // Sibling attempt cancels: committed provisional session returns and
      // deferred validation resumes and clears displayCachedAvatar.
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      service.ingestPresentation({
        kind: "idle",
        attemptId: "attempt-1",
        ownerWindowId: "win-2",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("C13e2: a rejected provisional verdict landing during a sibling signing-in attempt does not clear the attempt or rotate", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "lock-busy" as const,
          diskPressure: null,
          pair: null,
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );

      service.ingestPresentation({
        kind: "signing-in",
        attemptId: "attempt-2",
        ownerWindowId: "win-2",
      });
      expect(useAuthStore.getState().status).toBe("signing-in");

      deferred.resolve(await status(401));
      await vi.advanceTimersByTimeAsync(0);

      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(rotateCalls).toBe(0);

      // Once the sibling attempt cancels, deferred validation resumes and
      // rotates the rejected stored credential cleanly.
      restoreFetch();
      restoreFetch = installFetch(() => status(401));
      service.ingestPresentation({
        kind: "idle",
        attemptId: "attempt-2",
        ownerWindowId: "win-2",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(rotateCalls).toBe(1);
    });

    it("C13f: failed sign-out deletion re-arms provisional validation under the new generation so restored connectivity still verifies main", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      restoreFetch();
      restoreFetch = installFetch(() => status(500));

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      host.tokenStore.deleteIfAccount = () =>
        Promise.reject(new Error("disk read-only"));
      await expect(service.signOut()).resolves.toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Connectivity returns: re-armed provisional validation succeeds under
      // the post-sign-out generation and clears displayCachedAvatar.
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("C13f2: a stale initial validation resolving after failed sign-out does not cancel the re-armed provisional retry", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const initialValidation = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => initialValidation.promise);

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Fail sign-out deletion while the initial validation is still open.
      host.tokenStore.deleteIfAccount = () =>
        Promise.reject(new Error("disk read-only"));
      await expect(service.signOut()).resolves.toBe(false);

      // Resolve the stale pre-sign-out validation BEFORE the new 1s retry fires.
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      initialValidation.resolve(await status(500));
      await vi.advanceTimersByTimeAsync(0);

      // The re-armed 1s retry survives and verifies the session.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("C13f2b: failed sign-out while proactive post-rotate validation is open detaches the obsolete slot so the 1s retry verifies before the old request resolves", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const { service, host } = makeService();
      const nearExpiryPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 120,
          iat: Math.floor(Date.now() / 1_000) - 60,
        }),
      ).toString("base64url");
      const nearExpiryToken = `hdr.${nearExpiryPayload}.sig`;
      const rotatedPayload = Buffer.from(
        JSON.stringify({
          exp: Math.floor(Date.now() / 1_000) + 3_600,
          iat: Math.floor(Date.now() / 1_000),
        }),
      ).toString("base64url");
      const rotatedToken = `hdr.${rotatedPayload}.sig`;

      await signInStoredCredentials(host, "user-1", nearExpiryToken);
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      const staleRotatedValidation = createDeferredResponse();
      let rotatedValidationCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((_input, init) => {
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (bearer === rotatedToken) {
          rotatedValidationCalls += 1;
          if (rotatedValidationCalls === 1) {
            return staleRotatedValidation.promise;
          }
          return okWithUserTeams("user-1", "PRO", []);
        }
        return status(500);
      });

      host.tokenStore.rotate = () =>
        Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: rotatedToken,
            refreshToken: "rotated-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      // Wake triggers proactive A->B refresh and leaves B's /user request open.
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);
      expect(rotatedValidationCalls).toBe(1);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Fail sign-out deletion while the proactive post-rotate validation is still open.
      host.tokenStore.deleteIfAccount = () =>
        Promise.reject(new Error("disk read-only"));
      await expect(service.signOut()).resolves.toBe(false);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Advance the 1s retry while the obsolete pre-sign-out request is STILL open:
      // the retry must issue a fresh B validation and verify immediately without
      // joining or waiting on the obsolete promise.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(rotatedValidationCalls).toBe(2);
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");

      // Late resolution of the obsolete pre-sign-out request must be ignored.
      staleRotatedValidation.resolve(await status(401));
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("C13f2c: failed sign-out while reactive post-rotate validation and a queued session-list repair are open releases the stale repair so the new generation verifies before the obsolete read settles", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "token-a");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      let phase: "boot" | "reactive" = "boot";
      const staleReactiveBValidation = createDeferredResponse();
      const freshBValidation = createDeferredResponse();
      let tokenBValidationCalls = 0;
      let listSessionsCalls = 0;
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        const authHeader = init?.headers?.Authorization ?? "";
        const bearer = authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : authHeader;
        if (url.endsWith("/api/v3/user/sessions?include=sandbox")) {
          listSessionsCalls += 1;
          return status(401);
        }
        if (phase === "boot") {
          return status(500);
        }
        if (bearer === "token-b") {
          tokenBValidationCalls += 1;
          if (tokenBValidationCalls === 1) {
            return staleReactiveBValidation.promise;
          }
          return freshBValidation.promise;
        }
        return status(401);
      });

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "applied" as const,
          diskPressure: null,
          pair: {
            token: "token-b",
            refreshToken: "token-b-refresh",
            user: {
              id: "user-1",
              email: "user-1@example.com",
              name: "Test User",
            },
            savedAt: "2026-01-01T00:00:00.000Z",
          },
          rejection: null,
        });
      };

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);

      // Reactive revalidation observes 401 on token-a, rotates to token-b, and
      // holds token-b's validation open inside the ordinary currentRevalidation slot.
      phase = "reactive";
      const obsoleteReactive = service.revalidateCurrentContext();
      await vi.advanceTimersByTimeAsync(0);
      expect(rotateCalls).toBe(1);
      expect(tokenBValidationCalls).toBe(1);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Session-list repair receives 401 and queues behind the held reactive B read.
      const staleSessionsRead = service.fetchUserSessions(
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(listSessionsCalls).toBe(1);

      // Fail sign-out deletion (advancing identityGeneration) while both the
      // obsolete B validation and the queued repair are open.
      host.tokenStore.deleteIfAccount = () =>
        Promise.reject(new Error("disk read-only"));
      await expect(service.signOut()).resolves.toBe(false);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // A new-generation fetchAuthenticatedUser() before the 1s retry must not
      // wait on the stale queued repair, and the 1s retry coalesces onto it.
      const freshUserRead = service.fetchAuthenticatedUser();
      await vi.advanceTimersByTimeAsync(0);
      expect(tokenBValidationCalls).toBe(2);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(tokenBValidationCalls).toBe(2);

      freshBValidation.resolve(await okWithUserTeams("user-1", "PRO", []));
      await expect(freshUserRead).resolves.not.toBeNull();
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");

      // Late resolution of the obsolete pre-sign-out read settles both stale
      // callers without spending a rotation or disturbing the verified session.
      staleReactiveBValidation.resolve(await status(401));
      await expect(obsoleteReactive).resolves.toEqual({ kind: "superseded" });
      await expect(staleSessionsRead).resolves.toBeNull();
      expect(rotateCalls).toBe(1);
      expect(listSessionsCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("C13g: failed local sign-in launch re-arms provisional validation under the new generation so main receives a verified snapshot", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      restoreFetch();
      restoreFetch = installFetch(() => status(500));

      const snapshots: Array<boolean> = [];
      service.onSessionSnapshotChange((snapshot) => {
        snapshots.push(snapshot.profile?.displayCachedAvatar === true);
      });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Local interactive sign-in fails at launch (advancing identityGeneration).
      vi.spyOn(host.deviceFlow, "start").mockRejectedValue(
        new Error("launch failed"),
      );
      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Connectivity returns: the re-armed retry runs under the new generation
      // and clears displayCachedAvatar, emitting a verified snapshot for main.
      const emissionsBeforeRecovery = snapshots.length;
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(snapshots.length).toBeGreaterThan(emissionsBeforeRecovery);
      expect(snapshots.at(-1)).toBe(false);
    });

    it("C13g2: failed local sign-in launch while initial validation is still open re-arms provisional validation despite authResolvedDuringStart", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const initialValidation = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => initialValidation.promise);

      const snapshots: Array<boolean> = [];
      service.onSessionSnapshotChange((snapshot) => {
        snapshots.push(snapshot.profile?.displayCachedAvatar === true);
      });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Fail local sign-in while `starting` is still true (sets authResolvedDuringStart).
      vi.spyOn(host.deviceFlow, "start").mockRejectedValue(
        new Error("launch failed"),
      );
      await service.signIn();
      expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);
      expect(useAuthStore.getState().status).toBe("signed-in");

      // The original in-flight validation resolves 401 and must be ignored.
      const emissionsBeforeRecovery = snapshots.length;
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));
      initialValidation.resolve(await status(401));
      await vi.advanceTimersByTimeAsync(0);
      expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);

      // The re-armed retry under the new generation still runs and verifies.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(snapshots.length).toBeGreaterThan(emissionsBeforeRecovery);
      expect(snapshots.at(-1)).toBe(false);
    });

    it("C13h: a cleared provisional validation resolving late on the same bearer cannot overwrite a newer revalidateCurrentContext verdict", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Cached Name"),
      );
      const staleProvisional = createDeferredResponse();
      let callIndex = 0;
      restoreFetch();
      restoreFetch = installFetch(() => {
        callIndex += 1;
        if (callIndex === 1) {
          return staleProvisional.promise;
        }
        return okWithUserNamed("user-1", "PRO", "Fresh Name");
      });

      await service.startWithMainSession(() =>
        Promise.resolve({
          status: "unverified",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        }),
      );
      expect(useAuthStore.getState().profile?.displayCachedAvatar).toBe(true);

      // Newer revalidation on the same token settles PRO / Fresh Name and
      // clears provisional validation (advancing runId).
      const revalidated = await service.revalidateCurrentContext();
      expect(revalidated?.kind).toBe("valid");
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(useAuthStore.getState().profile?.userName).toBe("Fresh Name");
      expect(
        useAuthStore.getState().profile?.displayCachedAvatar,
      ).toBeUndefined();

      // Stale provisional validation resolves late with older FREE / Old Name:
      // must be ignored by the runId fence.
      staleProvisional.resolve(
        await okWithUserNamed("user-1", "FREE", "Stale Name"),
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(useAuthStore.getState().profile?.userName).toBe("Fresh Name");
    });

    // Clear the rejected session before rotating. A verified session blocks
    // rotation and recovery. After lock-busy, the retry at the 1 s floor
    // shows that an unverified bearer still allows recovery.
    it("C14: a rejected verdict clears the session BEFORE rotating, so a transient rotate outcome holds the local plane unverified with recovery armed rather than stranding a dead session", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "lock-busy" as const,
          diskPressure: null,
          pair: null,
          rejection: null,
        });
      };
      deferred.resolve(await status(401));
      await vi.advanceTimersByTimeAsync(0);

      // The rotate ran at all - which it would not have with the rejected
      // session still installed.
      expect(rotateCalls).toBe(1);
      // Not signed-in (the rejected session is gone) and not signed-out (the
      // outcome was transient): the local plane is held without a verdict.
      expect(useAuthStore.getState().status).toBe("unverified");

      // Recovery is armed at the floor (`SESSION_RECOVERY_INITIAL_DELAY_MS`,
      // 1s): nothing fires short of it, and the tick that lands on it rotates
      // again. A stranded session would sit at one rotate call forever.
      await vi.advanceTimersByTimeAsync(999);
      expect(rotateCalls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(rotateCalls).toBe(2);
      expect(useAuthStore.getState().status).toBe("unverified");
    });

    // Sign-in advances identityGeneration before launch. This alone can
    // block the stale result, so the test cannot isolate the
    // startSettlesInBackground guard in start().
    it("C15: an interactive sign-in that fails at launch fences off the background settle, so a later rejected verdict does not further disturb the launch-failure state", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      let rotateCalls = 0;
      const originalRotate = host.tokenStore.rotate.bind(host.tokenStore);
      host.tokenStore.rotate = (args) => {
        rotateCalls += 1;
        return originalRotate(args);
      };

      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      vi.spyOn(host.deviceFlow, "start").mockRejectedValue(
        new Error("launch failed"),
      );
      await service.signIn();
      expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);

      deferred.resolve(await status(401));
      await flush();

      expect(rotateCalls).toBe(0);
      expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);
    });

    it("C16: a mid-session same-user valid verdict re-projects a profile that changed since the last projection", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Old Name"),
      );
      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "Old Name"),
      );

      await service.start();
      expect(useAuthStore.getState().profile?.userName).toBe("Old Name");

      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "New Name"),
      );
      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");

      expect(useAuthStore.getState().profile?.userName).toBe("New Name");
    });

    it("C19: the re-projection also moves the SERVICE's own profile copy, not just the store's", async () => {
      // The windows bridge reads the service snapshot and rotation reuses
      // currentProfile. Both can retain a stale name even after the store
      // updates.
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Old Name"),
      );
      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "Old Name"),
      );

      await service.start();
      expect(service.getCurrentSessionSnapshot().profile?.userName).toBe(
        "Old Name",
      );
      const tokenBefore = service.getCurrentSessionSnapshot().token;

      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "New Name"),
      );
      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");

      const snapshot = service.getCurrentSessionSnapshot();
      expect(snapshot.profile?.userName).toBe("New Name");
      // The pair is written TOGETHER: re-projecting an identity must not
      // disturb the bearer, which this path never mints.
      expect(snapshot.token).toBe(tokenBefore);
    });

    it("C20: the re-projection reaches session-snapshot subscribers, so other windows do not keep the old identity", async () => {
      // The pushed half of C19. The windows bridge holds a copy delivered
      // through `onSessionSnapshotChange`, so a fix that repaired only the
      // pull-side read would leave every other window painting the old name
      // until something unrelated emitted.
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Old Name"),
      );
      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "Old Name"),
      );

      await service.start();

      const names: Array<string | undefined> = [];
      service.onSessionSnapshotChange((snapshot) => {
        names.push(snapshot.profile?.userName);
      });
      // The subscribe itself fires synchronously with the current value, so
      // drop that one and watch only what the re-projection pushes.
      names.length = 0;

      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "New Name"),
      );
      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");

      expect(names).toContain("New Name");
    });

    it("C18: a mid-session same-user re-projection also PERSISTS, so the next launch does not repaint the old identity", async () => {
      // If the next launch accepts a network error, a stale snapshot can
      // supply the wrong name and avatar for the whole session.
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Old Name"),
      );
      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "Old Name"),
      );

      await service.start();
      await flush();

      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "New Name"),
      );
      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");
      // The write is fire-and-forget, like its sibling in D16.
      await flush();

      const raw = host.secureStorageEntries.get(SNAPSHOT_KEY);
      if (raw === undefined) {
        throw new Error("expected a provisional snapshot to have been written");
      }
      const decoded: unknown = JSON.parse(raw);
      // The next launch reads the snapshot. The store alone can be correct.
      const envelope = z
        .object({
          userId: z.string(),
          user: z.object({ user: z.object({ name: z.string().nullable() }) }),
        })
        .parse(decoded);
      expect(envelope.userId).toBe("user-1");
      expect(envelope.user.user.name).toBe("New Name"); // red today: "Old Name"
    });

    it("C17: an identical mid-session same-user verdict leaves the store's profile object untouched", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(
        host,
        validSnapshotEnvelopeWithName("user-1", "FREE", "Stable Name"),
      );
      restoreFetch();
      restoreFetch = installFetch(() =>
        okWithUserNamed("user-1", "FREE", "Stable Name"),
      );

      await service.start();
      const before = useAuthStore.getState().profile;

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");

      // A fresh reference would mean another write and identify call.
      expect(useAuthStore.getState().profile).toBe(before);
    });

    it("C21: a valid verdict that lands after a revocation demoted the same bearer does not clear the revocation", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      // A sibling window learned the account was refused while this window's
      // own check was still out. The demotion keeps the bearer and withdraws
      // the verdict; the check was sent before any of that.
      service.ingestCloudAuthorizationRevoked("persisted-token", null);
      expect(useAuthStore.getState().status).toBe("unverified");

      deferred.resolve(await okWithUser("user-1", "FREE"));
      await flush();

      // The newer revocation outranks the verdict that was in flight.
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().cloudVerdictLoss).toBe("ended-elsewhere");
      expect(
        service.getRequestContextProvider().current()?.cloudAuthorized,
      ).toBe(false);
    });

    it("C21b: a rejected verdict that lands after a revocation demoted the same bearer does not sign out or rotate the refused credential", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));
      const deferred = createDeferredResponse();
      restoreFetch();
      restoreFetch = installFetch(() => deferred.promise);

      let rotateCalls = 0;
      host.tokenStore.rotate = () => {
        rotateCalls += 1;
        return Promise.resolve({
          outcome: "lock-busy" as const,
          diskPressure: null,
          pair: null,
          rejection: null,
        });
      };

      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");
      const retainedContext = service.getRequestContextProvider().current();
      expect(retainedContext).not.toBeNull();

      service.ingestCloudAuthorizationRevoked("persisted-token", null);
      expect(useAuthStore.getState().status).toBe("unverified");

      deferred.resolve(await status(401));
      await vi.advanceTimersByTimeAsync(0);

      expect(rotateCalls).toBe(0);
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().cloudVerdictLoss).toBe("ended-elsewhere");
      expect(service.getRequestContextProvider().current()).toBe(
        retainedContext,
      );
      expect(retainedContext?.credentials.isReleased).toBe(false);
      expect(retainedContext?.cloudAuthorized).toBe(false);
    });
  });

  describe("D - snapshot lifecycle", () => {
    it("D16: a normal successful boot writes the snapshot, keyed to the signed-in user", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));

      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");
      await flush();

      const raw = host.secureStorageEntries.get(SNAPSHOT_KEY);
      if (raw === undefined) {
        throw new Error("expected a provisional snapshot to have been written");
      }
      const decoded: unknown = JSON.parse(raw);
      const envelope = z.object({ userId: z.string() }).parse(decoded);
      expect(envelope.userId).toBe("user-1");
    });

    it("D17: signOut() deletes the snapshot", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      restoreFetch();
      restoreFetch = installFetch(() => okWithUser("user-1", "PRO"));

      await service.start();
      await flush();
      expect(host.secureStorageEntries.has(SNAPSHOT_KEY)).toBe(true);

      await service.signOut();
      expect(host.secureStorageEntries.has(SNAPSHOT_KEY)).toBe(false);
    });

    it("a start with no stored sign-in deletes the snapshot", async () => {
      const { service, host } = makeService();
      seedSnapshot(host, validSnapshotEnvelope("user-1", "FREE"));

      await service.start();

      expect(host.secureStorageEntries.has(SNAPSHOT_KEY)).toBe(false);
    });

    it("D18: steady-state fetchAuthenticatedUser preserves default TanStack query-key hash stability", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", "persisted-token");
      let userFetches = 0;
      restoreFetch();
      restoreFetch = installFetch((input) => {
        if (String(input).includes("/api/v3/user")) {
          userFetches += 1;
        }
        return okWithUser("user-1", "PRO");
      });

      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");
      const fetchesAfterStart = userFetches;

      // Default QueryClient without `hashAppQueryKey` hashes `AuthService`
      // structurally; a steady-state user read must not mutate enumerable
      // provisional counters and orphan the cached query entry.
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      try {
        const options = authUserQueryOptions(service, true, "user-1");
        const first = await queryClient.fetchQuery(options);
        expect(first?.user.id).toBe("user-1");
        expect(userFetches).toBeGreaterThan(fetchesAfterStart);
        const fetchesAfterFirst = userFetches;

        const cached = queryClient.getQueryData(options.queryKey);
        expect(cached?.user.id).toBe("user-1");

        const ensured = await queryClient.ensureQueryData(options);
        expect(ensured?.user.id).toBe("user-1");
        expect(userFetches).toBe(fetchesAfterFirst);
      } finally {
        queryClient.clear();
      }
    });
  });

  describe("E - an expired access token at launch", () => {
    /** Answers a rotation with a fresh pair and refuses the expired bearer. */
    function installAuthn(): AuthnFake {
      const authn: AuthnFake = {
        requests: [],
        refresh: () => rotatedPair(ROTATED_TOKEN),
        user: (bearer) =>
          bearer === ROTATED_TOKEN ? okWithUser("user-1", "PRO") : status(401),
      };
      restoreFetch();
      restoreFetch = installFetch((input, init) => {
        const path = new URL(String(input)).pathname;
        const authorization = init?.headers?.Authorization ?? "";
        authn.requests.push({ path, authorization });
        if (path.includes("/auth/refresh")) {
          return authn.refresh(init?.signal ?? null);
        }
        // The identity read falls back to the frozen route on a 404.
        return path.endsWith("/negotiated")
          ? status(404)
          : authn.user(authorization.replace("Bearer ", ""));
      });
      return authn;
    }

    it.each(SHELLS)(
      "E1: $shell paints the snapshot on the rotated token while /user is still pending",
      async ({ hasLocalHost, start }) => {
        const { service, host } = makeShellService(hasLocalHost);
        await seedExpiredSession(host);
        const authn = installAuthn();
        const user = holdUserReads(authn);

        await start(service);

        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
        expect(refreshCount(authn)).toBe(1);
        expect(presentedBearers(authn)).toEqual([ROTATED_TOKEN]);

        user.resolve(await okWithUserNamed("user-1", "PRO", "New Name"));
        await flush();

        expect(service.currentSubscriptionStatus()).toBe("PRO");
        expect(useAuthStore.getState().profile?.userName).toBe("New Name");
      },
    );

    it.each(SHELLS)(
      "E2: $shell ends $refusedStatus on a refused rotation, never signed-in, with no retry",
      async ({ hasLocalHost, start, refusedStatus }) => {
        vi.useFakeTimers();
        const { service, host } = makeShellService(hasLocalHost);
        await seedExpiredSession(host);
        const authn = installAuthn();
        authn.refresh = () => status(401);
        const statuses = recordStatuses();

        await start(service);
        const requestsAtStart = authn.requests.length;
        await vi.advanceTimersByTimeAsync(10 * 60_000);

        expect(useAuthStore.getState().status).toBe(refusedStatus);
        expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
        expect(statuses).not.toContain("signed-in");
        expect(authn.requests).toHaveLength(requestsAtStart);
      },
    );

    it.each(SHELLS)(
      "E3: $shell ends $refusedStatus when /user refuses the rotated token, after one refresh",
      async ({ hasLocalHost, start, refusedStatus }) => {
        vi.useFakeTimers();
        const { service, host } = makeShellService(hasLocalHost);
        await seedExpiredSession(host);
        const authn = installAuthn();
        const user = holdUserReads(authn);

        await start(service);
        expect(useAuthStore.getState().status).toBe("signed-in");
        user.resolve(await status(401));
        await vi.advanceTimersByTimeAsync(10 * 60_000);

        expect(useAuthStore.getState().status).toBe(refusedStatus);
        expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
        expect(refreshCount(authn)).toBe(1);
      },
    );

    it("E4: a /user answer naming a different user signs in as that user", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      const user = holdUserReads(authn);

      await service.start();
      user.resolve(await okWithUser("user-2", "PRO"));
      await flush();

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
      expect(useAuthStore.getState().profile?.userName).toBe("user-2 display");
    });

    it("E5: with no snapshot, start() waits for /user on the rotated token", async () => {
      const { service, host } = makeService();
      await signInStoredCredentials(host, "user-1", expiredJwt());
      const authn = installAuthn();
      const user = holdUserReads(authn);

      let resolved = false;
      const startPromise = service.start().then(() => {
        resolved = true;
      });
      await flush();
      expect(resolved).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(presentedBearers(authn)).toEqual([ROTATED_TOKEN]);

      user.resolve(await okWithUser("user-1", "PRO"));
      await startPromise;

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(presentedBearers(authn)).toEqual([ROTATED_TOKEN]);
    });

    it("E6: signOut() during the refresh stays signed-out when the refresh answers late", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      const refresh = createDeferredResponse();
      authn.refresh = () => refresh.promise;
      const statuses = recordStatuses();

      const startPromise = service.start();
      await flush();
      expect(refreshCount(authn)).toBe(1);
      // The store deletes after the rotation in flight, so sign-out settles
      // only once that has answered.
      const signedOut = service.signOut();
      await flush();
      refresh.resolve(await rotatedPair(ROTATED_TOKEN));
      await signedOut;
      await startPromise;
      await flush();

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(statuses).not.toContain("signed-in");
    });

    it("E7: a sign-in attempt started during the refresh keeps the screen when the refresh answers late", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      const refresh = createDeferredResponse();
      authn.refresh = () => refresh.promise;
      const statuses = recordStatuses();

      const startPromise = service.start();
      await flush();
      expect(refreshCount(authn)).toBe(1);
      await service.signIn();
      refresh.resolve(await rotatedPair(ROTATED_TOKEN));
      await startPromise;
      await flush();

      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(statuses).not.toContain("signed-in");
    });

    it("E8: a pair deleted by another window before the paint is never shown", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      const user = holdUserReads(authn);
      const rotate = host.tokenStore.rotate.bind(host.tokenStore);
      vi.spyOn(host.tokenStore, "rotate").mockImplementation(async (args) => {
        const result = await rotate(args);
        vi.spyOn(host.tokenStore, "get").mockResolvedValue(null);
        return result;
      });
      const statuses = recordStatuses();

      const startPromise = service.start();
      await flush();
      expect(statuses).not.toContain("signed-in");

      user.resolve(await okWithUser("user-1", "PRO"));
      await startPromise;
      await flush();

      expect(statuses).not.toContain("signed-in");
    });

    it("E9: a pair a sibling window already rotated is adopted without a refresh of our own", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      holdUserReads(authn);
      const rotate = host.tokenStore.rotate.bind(host.tokenStore);
      vi.spyOn(host.tokenStore, "rotate").mockImplementation(async (args) => {
        await signInStoredCredentials(host, "user-1", "sibling-token");
        return rotate(args);
      });

      await service.start();

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("sibling-token");
      expect(refreshCount(authn)).toBe(0);
      expect(presentedBearers(authn)).toEqual(["sibling-token"]);
    });

    /** A phone launched into a stalled network, run up to the painted session. */
    async function launchPhoneOffline(): Promise<{
      readonly service: AuthService;
      readonly authn: AuthnFake;
    }> {
      vi.useFakeTimers();
      const { service, host } = makeShellService(false);
      await seedExpiredSession(host);
      const authn = installAuthn();
      authn.refresh = stalledRequest;

      let resolved = false;
      void service.start().then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(resolved).toBe(true);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().profile?.userName).toBe("user-1 display");
      return { service, authn };
    }

    it.each([
      {
        trigger: "the online event",
        fire: async () => {
          window.dispatchEvent(new Event("online"));
          await vi.advanceTimersByTimeAsync(250);
        },
      },
      {
        trigger: "the recovery loop's 1 s retry",
        fire: async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        },
      },
    ])(
      "E10: an offline phone launch shows the saved session, and $trigger rotates and re-checks it",
      async ({ fire }) => {
        const { service, authn } = await launchPhoneOffline();
        authn.refresh = () => rotatedPair(ROTATED_TOKEN);

        await fire();

        expect(refreshCount(authn)).toBe(2);
        expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
        expect(presentedBearers(authn)).toEqual([ROTATED_TOKEN]);
        expect(service.currentSubscriptionStatus()).toBe("PRO");
      },
    );

    it("E11: an offline phone launch signs out when the refresh is refused once the network returns", async () => {
      const { service, authn } = await launchPhoneOffline();
      authn.refresh = () => status(401);

      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(250);

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    });

    it("E12: an offline desktop launch holds unverified, and recovery signs in once the network returns", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      authn.refresh = stalledRequest;

      let resolved = false;
      void service.start().then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(resolved).toBe(true);
      expect(useAuthStore.getState().status).toBe("unverified");

      authn.refresh = () => rotatedPair(ROTATED_TOKEN);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
    });

    it("E13: with main holding another account, the file's account waits for /user", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      const user = holdUserReads(authn);
      const statuses = recordStatuses();

      const startPromise = service.startWithMainSession(() =>
        Promise.resolve({
          status: "signed-in",
          token: "main-token",
          profile: {
            userId: "user-2",
            userName: "user-2 display",
            email: "user-2@example.com",
            avatarUrl: null,
          },
          credentialVersion: 0,
          verified: true,
        }),
      );
      await flush();

      expect(presentedBearers(authn)).toEqual([ROTATED_TOKEN]);
      expect(statuses).not.toContain("signed-in");

      user.resolve(await okWithUser("user-1", "PRO"));
      await startPromise;
    });

    it("E14: a rotated token that also reads as expired signs in after one refresh", async () => {
      const { service, host } = makeService();
      await seedExpiredSession(host);
      const authn = installAuthn();
      // A device clock running a day fast reads every fresh token as expired.
      const fresh = `${expiredJwt()}-rotated`;
      authn.refresh = () => rotatedPair(fresh);
      authn.user = () => okWithUser("user-1", "PRO");

      await service.start();
      await flush();

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(fresh);
      expect(service.currentSubscriptionStatus()).toBe("PRO");
      expect(refreshCount(authn)).toBe(1);
    });

    it("E15: a phone recovers a committed rotation whose reply was lost, inside authn's replay grace", async () => {
      vi.useFakeTimers();
      const { service, host } = makeShellService(false);
      await seedExpiredSession(host);
      const authn = installAuthn();
      // authn commits, the reply is lost, and the spent refresh token replays
      // that pair for 5 s only.
      let committedAt: number | null = null;
      authn.refresh = () => {
        if (committedAt === null) {
          committedAt = Date.now();
          return Promise.reject(new Error("connection reset"));
        }
        return Date.now() - committedAt <= 5_000
          ? rotatedPair(ROTATED_TOKEN)
          : status(401);
      };

      await service.start();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("E16: a user query during the phone's check of the rotated token shares it, and no second refresh is sent", async () => {
      const { service, host } = makeShellService(false);
      await seedExpiredSession(host);
      const authn = installAuthn();
      const held = holdUserReads(authn);

      await service.start();
      await flush();
      const requestsBeforeQuery = authn.requests.length;
      const query = service.fetchAuthenticatedUser();
      await flush();
      expect(authn.requests).toHaveLength(requestsBeforeQuery);
      held.resolve(await okWithUserNamed("user-1", "PRO", "Joined Name"));

      await expect(query).resolves.toMatchObject({
        user: { name: "Joined Name" },
      });
      expect(refreshCount(authn)).toBe(1);
    });

    it("E17: a phone whose check of the rotated token cannot reach authn asks again", async () => {
      vi.useFakeTimers();
      const { service, host } = makeShellService(false);
      await seedExpiredSession(host);
      const authn = installAuthn();
      let reachable = false;
      authn.user = () =>
        reachable ? okWithUser("user-1", "PRO") : status(503);

      await service.start();
      // Past the read's own attempts, so only a scheduled retry can ask again.
      await vi.advanceTimersByTimeAsync(2_000);
      reachable = true;
      await vi.advanceTimersByTimeAsync(5_000);

      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it.each([
      {
        asker: "the pending retry",
        ask: async () => {
          await vi.advanceTimersByTimeAsync(5_000);
        },
      },
      {
        asker: "a user query",
        ask: async (service: AuthService) => {
          await service.fetchAuthenticatedUser().catch(() => null);
          await vi.advanceTimersByTimeAsync(5_000);
        },
      },
    ])(
      "E18: a rotated token that expired unchecked is renewed, not refused as final, when $asker asks",
      async ({ ask }) => {
        vi.useFakeTimers();
        const { service, host } = makeShellService(false);
        await seedExpiredSession(host);
        const authn = installAuthn();
        const shortLived = expiringJwt(60);
        authn.refresh = () => rotatedPair(shortLived);
        authn.user = () => status(503);

        await service.start();
        await vi.advanceTimersByTimeAsync(2_000);
        // Suspended past the token's life: the clock moves, no timer runs.
        vi.setSystemTime(Date.now() + 3_600_000);
        authn.refresh = () => rotatedPair(ROTATED_TOKEN);
        authn.user = (bearer) =>
          bearer === ROTATED_TOKEN ? okWithUser("user-1", "PRO") : status(401);

        await ask(service);

        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
        expect(service.currentSubscriptionStatus()).toBe("PRO");
      },
    );

    it("E21: a check in flight when the rotated token expires is renewed, not refused as final", async () => {
      vi.useFakeTimers();
      const { service, host } = makeShellService(false);
      await seedExpiredSession(host);
      const authn = installAuthn();
      const held = createDeferredResponse();
      authn.refresh = () => rotatedPair(expiringJwt(60));
      authn.user = () => held.promise.then((response) => response.clone());

      await service.start();
      await vi.advanceTimersByTimeAsync(0);
      // Suspended past the token's life with the read still out.
      vi.setSystemTime(Date.now() + 3_600_000);
      authn.refresh = () => rotatedPair(ROTATED_TOKEN);
      authn.user = (bearer) =>
        bearer === ROTATED_TOKEN ? okWithUser("user-1", "PRO") : status(401);
      held.resolve(await status(401));
      await vi.advanceTimersByTimeAsync(5_000);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
      expect(service.currentSubscriptionStatus()).toBe("PRO");
    });

    it("E19: a phone whose storage fails while saving the renewed pair keeps its recovery armed", async () => {
      vi.useFakeTimers();
      const { service, host } = makeShellService(false);
      await seedExpiredSession(host);
      const authn = installAuthn();
      authn.refresh = () => Promise.reject(new Error("connection reset"));
      await service.start();
      const rotate = vi
        .spyOn(host.tokenStore, "rotate")
        .mockRejectedValueOnce(new Error("secure storage write failed"));
      authn.refresh = () => rotatedPair(ROTATED_TOKEN);

      // The held session's 1 s retry meets the fault; the loop's next tick
      // finds the store readable again.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(useAuthStore.getState().status).toBe("signed-out");
      await vi.advanceTimersByTimeAsync(5_000);

      expect(rotate).toHaveBeenCalledTimes(2);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
    });

    it.each(SHELLS)(
      "E20: $shell, clock running hours fast, asks /user again with backoff and refreshes once",
      async ({ hasLocalHost, start }) => {
        vi.useFakeTimers();
        const { service, host } = makeShellService(hasLocalHost);
        await seedExpiredSession(host);
        const authn = installAuthn();
        // Every pair authn issues already reads as expired on this clock.
        let issued = 0;
        authn.refresh = () => rotatedPair(expiringJwt(-3600 - ++issued));
        let reachable = false;
        authn.user = () =>
          reachable ? okWithUser("user-1", "PRO") : status(503);

        const started = start(service);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await started;
        // The launch rotation, then the refresh scheduler's once-a-minute
        // floor. The identity retries add none.
        expect(refreshCount(authn)).toBeLessThanOrEqual(6);

        reachable = true;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(service.currentSubscriptionStatus()).toBe("PRO");
      },
    );

    it.each([
      {
        passed: "while the phone slept",
        pass: () => {
          vi.setSystemTime(Date.now() + 5 * 3_600_000);
          return Promise.resolve();
        },
      },
      {
        passed: "awake, with the wall clock then set back",
        pass: async () => {
          const before = Date.now();
          await vi.advanceTimersByTimeAsync(5 * 3_600_000);
          vi.setSystemTime(before);
        },
      },
    ])(
      "E22: on a fast clock, a rotated token whose own life passed $passed is renewed, not refused as final",
      async ({ pass }) => {
        vi.useFakeTimers();
        const { service, host } = makeShellService(false);
        await seedExpiredSession(host);
        const authn = installAuthn();
        const readsExpired = expiringJwt(-3600);
        authn.refresh = () => rotatedPair(readsExpired);
        authn.user = () => status(503);

        await service.start();
        await vi.advanceTimersByTimeAsync(2_000);
        authn.refresh = () => Promise.reject(new Error("offline"));
        await pass();
        authn.refresh = () => rotatedPair(ROTATED_TOKEN);
        authn.user = (bearer) =>
          bearer === ROTATED_TOKEN ? okWithUser("user-1", "PRO") : status(401);

        await service.fetchAuthenticatedUser().catch(() => null);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(service.getCurrentSessionSnapshot().token).toBe(ROTATED_TOKEN);
        expect(service.currentSubscriptionStatus()).toBe("PRO");
      },
    );
  });
});
