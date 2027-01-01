/**
 * The auth-era composition, asserted at the TRANSPORT boundary.
 *
 * Everything here is production wiring: a real `AuthService`, the real
 * `createAuthBoundHostDirectory` (so the accessors and the default fetcher are
 * the ones the provider installs), and a real `HostRuntime` subscribing to the
 * real `RequestContextProvider`. The only seams are the shell (`MockRunnerHost`
 * calls the shared HTTP helpers directly) and `fetch` itself.
 *
 * A fake directory or hand-driven counter can mask a stale bearer or a missed
 * rotation. Check the Authorization header received by fetch and the real
 * generation accessor across a rotation. A correct stamp can still accompany
 * a request using the wrong credential.
 */
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { hostDirectoryVerdict } from "@/hooks/agent/host-directory-verdict";
import type { BlockedHost } from "@traycer-clients/shared/host-client/remote-fetcher";
import { DesktopListings } from "../../../../../desktop/src/renderer-shell/desktop-listings";
import {
  type DesktopView,
  readDesktopDirectory,
  registeredHostList,
} from "../../../../../desktop/src/electron-main/host/registered-host-list";
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { info: vi.fn() },
}));
vi.mock("../../../../../desktop/src/config", () => ({
  config: { environment: "staging" },
}));
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  hostUnavailability,
  hostRegistryUrl,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  AuthenticatedUser,
  SubscriptionStatus,
} from "@traycer/protocol/auth";
import { registeredHost } from "../test-support/listed-computer-entries";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  DirectoryIssue,
  type DirectoryResult,
} from "@traycer-clients/shared/host-client/ordered-directory";
import type {
  HostListResponse,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import {
  authenticatedUserResponseRecordV200,
  authRecordRegistry,
} from "@traycer/protocol/auth/registry";
import { loadRecord } from "@traycer/protocol/framework/index";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { SESSION_CAPABILITY_CREDENTIAL_UPDATE } from "@traycer/protocol/host-transport/mux";
import { QueryClient } from "@tanstack/react-query";
import {
  FakeNativeWebSocket,
  sentFramesOfKind,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type {
  LocalHostSnapshot,
  NativeHostListings,
  RegisteredHostsChange,
} from "@traycer-clients/shared/platform/runner-host";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import { AuthService, type ExternalSession } from "@/lib/auth/auth-service";
import {
  type AuthBoundHostDirectoryOptions,
  createAuthBoundHostDirectory,
  seedRememberedHosts,
} from "@/lib/host/auth-bound-host-directory";
import { rememberedHostsKey } from "@/lib/persist";
import { setMobileApp } from "@/lib/mobile-app";
import { rememberHosts } from "@/lib/host/remembered-hosts";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";

const AUTHN_BASE_URL = "http://localhost:5005";
// The identity route `validateAuthTokenIdentity*` calls FIRST (see
// `auth-validation.ts`); every fixture in this file answers this one.
const VALIDATION_URL = `${AUTHN_BASE_URL}/api/v3/user/negotiated`;
const HOSTS_URL = `${AUTHN_BASE_URL}/api/v3/hosts?include=sandboxState%2Cowner%2CpqKey`;

const TOKEN_A = "token-a";
const TOKEN_A_ROTATED = "token-a2";
const TOKEN_B = "token-b";
const RENEWAL_HOST_ID = "host-renewal-target";
const NOW = 10_000_000;
const HOST_TOKEN_LEAD_MS = 10 * 60_000;
const RENEWAL_MARGIN_MS = 10 * 60_000;

function localHostSnapshot(hostId: string): LocalHostSnapshot {
  return {
    hostId,
    websocketUrl: `ws://127.0.0.1:4917/${hostId}`,
    version: "0.0.0-test",
    pid: 4242,
    systemHostName: hostId,
    displayName: hostId,
    availability: "available",
  };
}

/** Which account each bearer belongs to, as the cloud sees it. */
const ACCOUNT_BY_BEARER = new Map<string, string>([
  [TOKEN_A, "user-a"],
  [TOKEN_A_ROTATED, "user-a"],
  [TOKEN_B, "user-b"],
]);

/**
 * The plan each account is on, as `/api/v3/user` reports it.
 *
 * Free and paid accounts must both be able to dial a connectable host.
 */
const SUBSCRIPTION_BY_ACCOUNT = new Map<string, SubscriptionStatus>([
  ["user-a", "FREE"],
  ["user-b", "PRO_V3"],
]);

/** Which host row each account owns, so a leak is visible as a host id. */
const HOST_BY_ACCOUNT = new Map<string, string>([
  ["user-a", "account-a-host"],
  ["user-b", "account-b-host"],
]);

interface FetchInit {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: BodyInit | null;
}

type FetchHandler = (
  input: unknown,
  init: FetchInit | undefined,
) => Promise<Response>;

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

function bearerOf(init: FetchInit | undefined): string {
  const authorization = init?.headers?.["Authorization"] ?? "";
  return authorization.replace(/^Bearer /, "");
}

/**
 * The `/api/v3/user` body for `userId`, as the cloud serves it (wire strings
 * for dates). The one place the user record is spelled out: the fetch fixture
 * serializes it, and `signedInSession` parses the same object through the
 * protocol's own record loader, so the two cannot describe different users.
 */
function userPayload(userId: string) {
  const subscriptionStatus: SubscriptionStatus =
    SUBSCRIPTION_BY_ACCOUNT.get(userId) ?? "FREE";
  return {
    user: {
      id: userId,
      name: `User ${userId}`,
      providerId: `gh-${userId}`,
      providerHandle: userId,
      providerType: "GITHUB",
      email: `${userId}@example.com`,
      avatarUrl: null,
      activatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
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
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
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

function userResponse(userId: string): Response {
  return new Response(JSON.stringify(userPayload(userId)), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "x-traycer-user-record-version": "2.0",
    },
  });
}

function hostsResponse(hostId: string): Response {
  return new Response(
    JSON.stringify({
      hosts: [
        {
          hostId,
          displayName: hostId,
          platform: "Ubuntu",
          kind: "personal",
          publicKey: staticKeyHex(`pk-${hostId}`),
          createdAt: "2026-08-01T00:00:00.000Z",
          updatePolicy: "manual",
          status: {
            connectivity: "connectable",
            viewerReachability: "unknown",
            clientCloud: "ok",
            updateState: "current",
            appVersion: "1.0.0",
            lastSeenAt: "2026-08-01T00:00:00.000Z",
          },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function requestUrl(input: unknown): string {
  return typeof input === "string" ? input : String(input);
}

/**
 * Records every bearer that reached `GET /api/v3/hosts`, and answers with the
 * hosts of whichever account that bearer belongs to.
 *
 * The mapping is the load-bearing part: a fetcher that returned the same rows
 * for every bearer could not tell "asked as B" apart from "asked as A and
 * stamped B", which is the exact substitution that let this bug through
 * before.
 */
interface HostsEndpoint {
  readonly bearers: string[];
  /** Bearers to hold open instead of answering, plus their resolvers. */
  readonly hold: (bearer: string) => void;
  readonly release: (bearer: string, response: Response) => void;
  /**
   * Bearers the HOSTS endpoint 401s even though they are otherwise valid -
   * the transient mid-rotation refusal (`/api/v3/user` keeps answering, so
   * nothing signs the session out).
   */
  readonly deny: (bearer: string) => void;
  readonly handler: FetchHandler;
}

function hostsEndpoint(): HostsEndpoint {
  const bearers: string[] = [];
  const held = new Set<string>();
  const denied = new Set<string>();
  const pending = new Map<string, (response: Response) => void>();
  return {
    bearers,
    hold: (bearer) => held.add(bearer),
    deny: (bearer) => denied.add(bearer),
    release: (bearer, response) => {
      const resolve = pending.get(bearer);
      pending.delete(bearer);
      held.delete(bearer);
      resolve?.(response);
    },
    handler: (input, init) => {
      const url = requestUrl(input);
      const bearer = bearerOf(init);
      if (url === VALIDATION_URL) {
        const userId = ACCOUNT_BY_BEARER.get(bearer);
        return Promise.resolve(
          userId === undefined
            ? new Response(null, { status: 401 })
            : userResponse(userId),
        );
      }
      if (url === HOSTS_URL) {
        bearers.push(bearer);
        if (held.has(bearer)) {
          return new Promise<Response>((resolve) => {
            pending.set(bearer, resolve);
          });
        }
        if (denied.has(bearer)) {
          return Promise.resolve(new Response(null, { status: 401 }));
        }
        const userId = ACCOUNT_BY_BEARER.get(bearer);
        const hostId =
          userId === undefined ? undefined : HOST_BY_ACCOUNT.get(userId);
        return Promise.resolve(
          hostId === undefined
            ? new Response(null, { status: 401 })
            : hostsResponse(hostId),
        );
      }
      return Promise.resolve(new Response(null, { status: 500 }));
    },
  };
}

interface Composition {
  readonly auth: AuthService;
  readonly directory: HostDirectoryService;
  readonly runtime: HostRuntime<HostRpcRegistry>;
  readonly runnerHost: MockRunnerHost;
  readonly hostTokenRenewals: Array<{
    readonly hostId: string;
    readonly delayed: boolean;
  }>;
}

const settings = vi.hoisted<{ value: Composition | null }>(() => ({
  value: null,
}));
vi.mock("@/lib/host", () => ({ useHostBinding: () => settings.value }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

const built: Composition[] = [];

function buildComposition(hasLocalHost: boolean | undefined): Composition {
  return compose(makeRunner(hasLocalHost), () => Promise.resolve(null), null);
}

function makeRunner(hasLocalHost: boolean | undefined) {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: AUTHN_BASE_URL,
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost,
    traycerCli: undefined,
  });
}

/**
 * The production composition, minus React. `createAuthBoundHostDirectory` is
 * the same call `HostRuntimeProvider` makes, so the identity accessor, the
 * credential-generation accessor and the default remote fetcher under test
 * here are the ones the app runs.
 */
function compose(
  runnerHost: MockRunnerHost,
  localHostIdSeeder: () => Promise<string | null>,
  onRegistryPollTick: AuthBoundHostDirectoryOptions["onRegistryPollTick"],
): Composition {
  const auth = new AuthService({ runnerHost });
  const directory = createAuthBoundHostDirectory({
    auth,
    runnerHost,
    remoteFetcher: null,
    localHostIdSeeder,
    onRegistryPollTick,
  });
  let requestSeq = 0;
  const hostTokenRenewals: Composition["hostTokenRenewals"] = [];
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: (hostId, delayed) => {
      hostTokenRenewals.push({ hostId, delayed });
    },
    registry: hostRpcRegistry,
    singleAttemptMessenger: null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `auth-era-${++requestSeq}`,
      handlers: {},
    }),
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
    ),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: null,
  });
  const composition = {
    auth,
    directory,
    runtime,
    runnerHost,
    hostTokenRenewals,
  };
  built.push(composition);
  return composition;
}

/** Signs in as `userId`, then brings the directory and runtime up on it. */
async function startSignedInAs(
  composition: Composition,
  token: string,
  userId: string,
): Promise<void> {
  await composition.runnerHost.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: userId, email: `${userId}@example.com`, name: `User ${userId}` },
  );
  await composition.auth.start();
  await composition.directory.start();
  composition.runtime.start();
}

async function directoryHostIds(
  directory: HostDirectoryService,
): Promise<string[]> {
  const entries = await directory.list();
  return entries.map((entry) => entry.hostId);
}

/**
 * Bringing the composition up issues its own reads under the signed-in
 * account (the directory's initial refresh, and the local-host subscription
 * firing on subscribe). Those are the OTHER cadence - unrelated to what this
 * suite is about - so every probe takes a mark after startup and asserts on
 * exactly the requests issued after it.
 */
function bearersSince(endpoint: HostsEndpoint, mark: number): string[] {
  return endpoint.bearers.slice(mark);
}

describe("auth-era composition — the credential a refresh actually uses", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    restoreFetch = () => undefined;
  });

  async function orderedWindow(mode: "local" | "remote" | "settings") {
    restoreFetch = installFetch(hostsEndpoint().handler);
    onTestFinished(clearHostKeyPinStore);
    const lifetime = new AbortController();
    const authority = {
      userId: "user-a",
      ...(mode === "settings" ? { coverage: "coherent" as const } : {}),
      signal: lifetime.signal,
      canAccess: () => true,
    };
    const views = new WeakMap<
      HostListResponse,
      Extract<DirectoryResult, { kind: "partial" | "complete" }>
    >();
    let serial = 0;
    let live: { read: number; response: HostListResponse } | null = null;
    let stage: () => (() => void) | null = () => null;
    const listings: NativeHostListings = {
      current: () => live,
      started: () => serial,
      subscribe(listener) {
        stage = listener;
        listener()?.();
        return () => {
          stage = () => null;
        };
      },
      directoryFor: (response) => views.get(response),
    };
    const runner = Object.assign(makeRunner(mode === "local"), {
      nativeHostListings: listings,
    });
    async function answer(label: string) {
      const item = {
        ...registeredHost,
        owner: { kind: "user" as const, id: authority.userId },
        ...(mode === "settings" ? {} : { registrationRevision: "7" }),
        pqPublicKey: null,
        displayName: label,
      };
      return listing([item]);
    }
    async function listing(rows: HostListItem[]) {
      const issue = new DirectoryIssue(
        hostRegistryUrl(AUTHN_BASE_URL),
        {
          authority,
          current: () => true,
          info: () => {},
        },
        false,
      );
      try {
        const view = await issue.accept(rows);
        if (view.kind !== "complete" && view.kind !== "partial")
          throw new Error(view.kind);
        const response = {
          hosts: rows.map((item) => {
            const decision = view.lookup(item.hostId);
            if (decision.kind !== "present") throw new Error(decision.kind);
            return decision.row;
          }),
        };
        views.set(response, view);
        return response;
      } finally {
        issue.finish();
      }
    }
    const initial = await answer("Initial");
    const read = vi
      .spyOn(runner, "listRegisteredHosts")
      .mockImplementation(() => {
        ++serial;
        return Promise.resolve({ kind: "ok", response: initial });
      });
    const seed = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
    const tick = vi.fn<(reason: string) => void>();
    const listeners = new Set<(change: RegisteredHostsChange) => void>();
    runner.onRegisteredHostsChange = (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    };
    const composition = compose(runner, seed, tick);
    await startSignedInAs(composition, TOKEN_A, authority.userId);
    await vi.waitFor(() =>
      expect(composition.directory.isRefreshing()).toBe(false),
    );
    read.mockClear();
    const wait = () => {
      const pending = Promise.withResolvers<HostListResponse>();
      read.mockImplementationOnce(async () => {
        ++serial;
        return { kind: "ok", response: await pending.promise };
      });
      return pending.resolve;
    };
    const publish = (response: HostListResponse) => {
      live = { read: ++serial, response };
      stage()?.();
    };
    const ring = (response: HostListResponse) => {
      for (const listener of listeners)
        listener({ identityKey: authority.userId, response });
    };
    return {
      ...composition,
      lifetime,
      read,
      answer,
      listing,
      wait,
      publish,
      seed,
      ring,
      tick,
    };
  }

  it.each([
    ["removal", "before"],
    ["transfer", "before"],
    ["rejoin", "before"],
    ["continuous", "before"],
    ["removal", "after"],
    ["transfer", "after"],
    ["rejoin", "after"],
  ])(
    "guards Settings and picker rows on %s %s delivery",
    async (change, when) => {
      const { openSettingsRows, watchOwner } =
        await import("../test-support/settings-rows");
      const { readHostOptions } =
        await import("@/components/settings/host-scope/read-host-options");
      const session = await orderedWindow("settings");
      const {
        auth,
        runtime,
        runnerHost,
        directory,
        listing,
        wait,
        publish,
        ring,
        tick,
        read,
      } = session;
      const binding = {
        auth,
        runtime,
        hostClient: runtime.hostClient,
        directory,
        hostId: null,
      };
      settings.value = session;
      const finish = wait();
      const panel = openSettingsRows();
      try {
        let done: Promise<void> | undefined;
        tick.mockImplementation(() => {
          done = panel.tick();
        });
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
        const user = { kind: "user" as const, id: "user-a" };
        const x = {
          ...registeredHost,
          owner: user,
          displayName: "Original",
          pqPublicKey: null,
        };
        const z = { ...x, hostId: "neighbor", displayName: "Neighbor" };
        const old = await listing([x, z]);
        let watch;
        if (when === "after") {
          finish(old);
          await panel.screen.findByText(/Original/);
          if (change === "transfer") {
            watch = watchOwner(panel.client, x.hostId);
            onTestFinished(watch.close);
          }
          const { recordAnsweredDestroyState } =
            await import("@/hooks/sandboxes/record-answered-destroy-state");
          const { sandboxSummaryFixture } =
            await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
          recordAnsweredDestroyState(
            panel.client,
            null,
            sandboxSummaryFixture({ hostId: z.hostId, state: "destroying" }),
            () => true,
          );
        }
        if (change === "rejoin") await listing([z]);
        const next = {
          ...x,
          displayName: "Current",
          owner:
            change === "transfer"
              ? { kind: "team" as const, id: "team", name: "Team" }
              : user,
        };
        const push = await listing(change === "removal" ? [z] : [next, z]);
        publish(push);
        if (when === "before") {
          ring(push);
          finish(old);
          await done;
          expect(tick).toHaveBeenCalledTimes(1);
        }
        await panel.screen.findByText(/Neighbor/);
        const continuous = change === "continuous";
        await vi.waitFor(() =>
          expect(Boolean(panel.screen.queryByText(/Original/))).toBe(
            continuous,
          ),
        );
        const options = readHostOptions({
          binding,
          queryClient: panel.client,
          runnerHost,
          nowMs: NOW,
        });
        expect(
          options.find((option) => option.hostId === x.hostId)?.item
            ?.displayName,
        ).toBe(continuous ? "Original" : undefined);
        expect(
          options.find((option) => option.hostId === z.hostId)?.item,
        ).toMatchObject({
          displayName: "Neighbor",
          ...(when === "after" ? { sandboxState: "destroying" } : {}),
        });
        if (watch) expect(watch.stale()).toBe(true);
        expect(old.hosts).toEqual([x, z]);
        expect(read).toHaveBeenCalledTimes(1);
      } finally {
        panel.close();
        settings.value = null;
      }
    },
  );

  it("ticks Settings only on the matching shell push without another directory read", async () => {
    const { directory, answer, read, publish, ring, tick } =
      await orderedWindow("remote");
    const response = await answer("Fleet");
    publish(response);
    expect(directory.snapshot()).toMatchObject([{ label: "Fleet" }]);
    expect(tick).not.toHaveBeenCalled();
    ring(response);
    expect(tick.mock.calls).toEqual([["ring"]]);
    expect(read).not.toHaveBeenCalled();
  });

  it("returns the direct answer while a newer partial push stays in the directory", async () => {
    const { directory, answer, wait, publish, lifetime, read } =
      await orderedWindow("remote");
    const resolve = wait();
    const direct = directory.refresh();
    expect(read).toHaveBeenCalledTimes(1);
    const original = await answer("Direct");
    publish(await answer("Fleet"));
    resolve(original);
    expect(await direct).toMatchObject([{ label: "Direct" }]);
    expect(await directory.list()).toMatchObject([{ label: "Fleet" }]);
    expect(directory.getCardinality()).toBe("unknown");
    lifetime.abort();
    expect(await directory.list()).toEqual([]);
  });

  async function desktopWindow(local: boolean, initial: HostListItem[]) {
    restoreFetch = installFetch(hostsEndpoint().handler);
    onTestFinished(clearHostKeyPinStore);
    const signal = new AbortController().signal;
    const listings = new DesktopListings(AUTHN_BASE_URL);
    const login = {
      coverageLost: (coverageLost: number) => {
        listings.publish({ identityKey: "user-a", coverageLost });
      },
      authority: {
        userId: "user-a",
        coverage: "coherent" as const,
        signal,
        canAccess: () => true,
      },
      credential: () => ({ bearer: TOKEN_A, signal }),
    };
    const caller = {};
    const runner = Object.assign(makeRunner(local), {
      nativeHostListings: listings,
    });
    let rows = initial;
    const transport = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        response: { hosts: rows },
      }),
    );
    const mainViews: DesktopView[] = [];
    const windowViews: typeof mainViews = [];
    const outcomes: string[] = [];
    const fleet = {};
    function issue(source: "fleet" | "independent") {
      const response = Promise.withResolvers<HostListItem[]>();
      const outcome = readDesktopDirectory({
        service: AUTHN_BASE_URL,
        login,
        caller: source === "fleet" ? fleet : {},
        read: "registry-directory:user-action",
        check: undefined,
        current: () => true,
        transport: async () => ({
          kind: "ok",
          response: { hosts: await response.promise },
        }),
        blocked: [],
        rawIds: new Set(),
        changed:
          source === "fleet"
            ? (view) => {
                mainViews.push(view);
                const pushed = listings.publish({
                  identityKey: "user-a",
                  ...structuredClone(registeredHostList(view, [])),
                });
                const mirror = pushed && listings.directoryFor(pushed);
                if (mirror) windowViews.push(mirror);
              }
            : null,
      });
      return {
        async fail() {
          response.reject(new Error("offline"));
          expect((await outcome).kind).toBe("failed");
        },
        async answer(rows: HostListItem[]) {
          response.resolve(rows);
          const result = await outcome;
          if (result.kind !== "partial" && result.kind !== "complete")
            throw new Error(result.kind);
          return result;
        },
      };
    }

    const read = async (document: object) => {
      const blocked: BlockedHost[] = [];
      const result = await readDesktopDirectory({
        service: AUTHN_BASE_URL,
        login,
        caller: document,
        read: "registry-directory:user-action",
        check: undefined,
        transport,
        current: () => true,
        changed: null,
        blocked,
        rawIds: new Set(),
      });
      if (result.kind === "complete" || result.kind === "partial")
        mainViews.push(result);
      outcomes.push(result.kind);
      return result.kind === "complete" || result.kind === "partial"
        ? structuredClone(registeredHostList(result, blocked))
        : null;
    };
    vi.spyOn(runner, "listRegisteredHosts").mockImplementation(
      async (bearer) => {
        const started = listings.begin(bearer);
        const delivery = await read(caller);
        if (!delivery) return { kind: "network-error" };
        const { response, directory } = delivery;
        listings.attach(response, directory, started);
        const attached = listings.directoryFor(response);
        if (attached) windowViews.push(attached);
        return { kind: "ok", response };
      },
    );
    const seed = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
    const session = compose(runner, seed, null);
    await startSignedInAs(session, TOKEN_A, login.authority.userId);
    await vi.waitFor(() =>
      expect(session.directory.isRefreshing()).toBe(false),
    );
    transport.mockClear();
    outcomes.length = 0;
    return {
      ...session,
      seed,
      transport,
      login,
      issue,
      mainViews,
      windowViews,
      outcomes,
      listings,
      read,
      answer: (next: HostListItem[]) => {
        rows = next;
      },
    };
  }

  const office = {
    ...registeredHost,
    owner: { kind: "user" as const, id: "user-a" },
    pqPublicKey: null,
    displayName: "Old",
  };

  it.each([false, true])(
    "carries a proven omission across a partial desktop answer (previously listed %s)",
    async (seen) => {
      const removed = { ...office, hostId: "removed" };
      const blocked = { ...office, hostId: "blocked", publicKey: "invalid" };
      const partial = [office, blocked];
      const { directory, answer, mainViews, windowViews } = await desktopWindow(
        false,
        seen ? [office, removed] : partial,
      );
      if (seen) {
        expect(windowViews.at(-1)?.lookup(removed.hostId).kind).toBe("present");
        answer(partial);
        await directory.refresh();
      }
      const main = mainViews.at(-1);
      const renderer = windowViews.at(-1);
      expect(main?.kind).toBe("partial");
      expect(renderer?.kind).toBe("partial");
      expect(renderer?.lookup(office.hostId).kind).toBe("present");
      expect(renderer?.lookup(blocked.hostId).kind).toBe("withheld");
      expect(directory.hasSettledFleet()).toBe(false);
      expect(main?.lookup(removed.hostId)).toEqual({ kind: "absent" });
      expect(renderer?.lookup(removed.hostId)).toEqual({ kind: "absent" });
    },
  );

  it("drops the old picker grant on an independent Settings transfer with unchanged keys", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { createElement } = await import("react");
    const { QueryClientProvider } = await import("@tanstack/react-query");
    const { createAppQueryClient } = await import("@/lib/query-client");
    const { useHostDirectoryList } =
      await import("@/hooks/host/use-host-directory-list-query");
    const c = { ...office, hostId: "c", displayName: "C" };
    const session = await desktopWindow(false, [office, c]);
    const { answer, auth, directory, windowViews, mainViews } = session;
    const client = createAppQueryClient();
    settings.value = session;
    const picker = renderHook(() => useHostDirectoryList(), {
      wrapper: ({ children }) =>
        createElement(QueryClientProvider, { client }, children),
    });
    try {
      const rows = () =>
        picker.result.current.data?.map((row) => [row.hostId, row.owner?.kind]);
      const events = vi.fn();
      const sub = directory.onChange(events);
      onTestFinished(() => sub.dispose());
      const team = { kind: "team" as const, id: "t", name: "Team" };
      const direct = () =>
        auth.fetchRegisteredHosts(
          auth.currentAuthEra(),
          "registry-query:user-action",
        );
      for (const owner of [team, c.owner]) {
        if (owner.kind === "user") await directory.refresh();
        const previous = owner.kind === "team" ? "user" : "team";
        await vi.waitFor(() =>
          expect(rows()).toEqual([
            [office.hostId, "user"],
            [c.hostId, previous],
          ]),
        );
        events.mockClear();
        const old = windowViews.at(-1);
        answer([office, { ...c, owner }]);
        const delivered = await direct();
        expect(delivered?.hosts[1]?.owner).toEqual(owner);
        expect(old?.lookup(c.hostId).kind).toBe("withdrawn");
        await vi.waitFor(() =>
          expect(rows()).toEqual([[office.hostId, "user"]]),
        );
        const revision = mainViews.at(-1)?.coverageRevision;
        for (let n = 0; n < 3; n++) await direct();
        expect(mainViews.at(-1)?.coverageRevision).toBe(revision);
        expect(events).toHaveBeenCalledTimes(1);
      }
    } finally {
      picker.unmount();
      client.clear();
      settings.value = null;
    }
  });

  it.each(["direct", "fleet"])(
    "keeps the same omission proof across identical blocked %s answers",
    async (path) => {
      const c = { ...office, hostId: "suspended" };
      const { issue, mainViews, windowViews, directory, answer } =
        await desktopWindow(false, [office, c]);
      const pending = issue("independent");
      await issue("independent").answer([office]);
      await pending.fail();
      const rows = [office, { ...c, publicKey: "bb".repeat(32) }];
      answer(rows);
      const refresh = () =>
        path === "direct" ? directory.refresh() : issue("fleet").answer(rows);
      await refresh();
      const proof = mainViews.at(-1);
      expect(proof?.lookup(c.hostId).kind).toBe("withheld");
      expect(proof?.lookup("gone").kind).toBe("absent");
      const changes = vi.fn();
      const subscription = directory.onChange(changes);
      onTestFinished(() => subscription.dispose());
      for (let n = 0; n < 3; n++) await refresh();
      expect(changes).not.toHaveBeenCalled();
      expect(mainViews.at(-1)?.coverageRevision).toBe(proof?.coverageRevision);
      expect(windowViews.at(-1)?.lookup(c.hostId).kind).toBe("withheld");
      expect(directory.hasSettledOmission("gone")).toBe(true);
    },
  );

  it("keeps a newer omission when a discarded reader returns an excluded computer", async () => {
    const c = { ...office, hostId: "suspended" };
    const { issue, login, mainViews, windowViews, directory, answer } =
      await desktopWindow(false, [office, c]);
    let current = true;
    const old = new DirectoryIssue(
      hostRegistryUrl(AUTHN_BASE_URL),
      {
        authority: login.authority,
        caller: {},
        current: () => current,
        info: () => {},
        coverageLost: login.coverageLost,
      },
      false,
    );
    try {
      await issue("independent").answer([office]);
      answer([office, { ...c, publicKey: "bb".repeat(32) }]);
      await directory.refresh();
      const main = mainViews.at(-1);
      const window = windowViews.at(-1);
      expect(main?.lookup("gone").kind).toBe("absent");
      expect(window?.lookup("gone").kind).toBe("absent");
      const result = old.accept([office, c]);
      current = false;
      expect((await result).kind).toBe("discarded");
      expect(main?.lookup("gone").kind).toBe("absent");
      expect(window?.lookup("gone").kind).toBe("absent");
      expect(directory.hasSettledOmission("gone")).toBe(true);
    } finally {
      old.finish();
    }
  });

  it.each([false, true])(
    "expires a retained absence when a blocked computer returns (overlap %s)",
    async (overlap) => {
      const c = { ...office, hostId: "removed" };
      const x = { ...office, hostId: "blocked", publicKey: "invalid" };
      const {
        issue,
        mainViews: live,
        windowViews: windows,
      } = await desktopWindow(false, [office, c, x]);
      await issue("fleet").answer([office, c, x]);
      await issue("fleet").answer([office, x]);
      const saved = live.at(-1);
      const window = windows.at(-1);
      expect(saved?.lookup(c.hostId).kind).toBe("absent");
      expect(window?.lookup(c.hostId).kind).toBe("absent");
      const returning = issue(overlap ? "fleet" : "independent");
      const later = overlap ? issue("independent") : null;
      const w = { ...office, hostId: "new" };
      const returned = { ...c, publicKey: "bb".repeat(32) };
      try {
        const answer = await returning.answer([office, w, returned, x]);
        expect(answer.lookup(c.hostId).kind).toBe("withheld");
        if (overlap) {
          expect(live.at(-1)?.lookup(w.hostId).kind).toBe("present");
          expect(live.at(-1)?.lookup(c.hostId).kind).toBe("withheld");
          expect(windows.at(-1)?.lookup(c.hostId).kind).toBe("withheld");
        }
        expect(saved?.lookup(c.hostId).kind).toBe("withheld");
        expect(window?.lookup(c.hostId).kind).toBe("withheld");
      } finally {
        await later?.answer([office, x]);
      }
    },
  );

  it("announces a changed omission on a partial list with identical visible rows", async () => {
    const x = { ...office, hostId: "blocked", publicKey: "invalid" };
    const { directory, answer, windowViews } = await desktopWindow(false, [
      office,
      x,
    ]);
    const changes = vi.fn();
    const subscription = directory.onChange(changes);
    onTestFinished(() => subscription.dispose());
    answer([office, x, { ...x, hostId: "removed" }]);
    await directory.refresh();
    expect(directory.snapshot().map((row) => row.hostId)).toEqual([
      office.hostId,
    ]);
    expect(windowViews.at(-1)?.lookup("removed").kind).toBe("withheld");
    expect(changes).toHaveBeenCalledTimes(1);
    await directory.refresh();
    expect(changes).toHaveBeenCalledTimes(1);
    answer([office, x]);
    await directory.refresh();
    expect(changes).toHaveBeenCalledTimes(2);
    expect(windowViews.at(-1)?.lookup("removed").kind).toBe("absent");
  });

  it.each(["directory", "Settings"])(
    "shares one desktop picker read with %s first",
    async (first) => {
      const { directory, auth, transport, outcomes, answer, listings } =
        await desktopWindow(false, [office]);
      answer([{ ...office, displayName: "New" }]);
      const settingsRead = () =>
        auth.fetchRegisteredHosts(
          auth.currentAuthEra(),
          "registry-query:user-action",
        );
      const earlier =
        first === "directory" ? directory.refresh() : settingsRead();
      const later =
        first === "directory" ? settingsRead() : directory.refresh();
      const results = await Promise.allSettled([earlier, later]);
      expect(outcomes).toEqual(["complete"]);
      expect(transport).toHaveBeenCalledTimes(1);
      const response = results[first === "directory" ? 1 : 0];
      if (
        response.status !== "fulfilled" ||
        !response.value ||
        !("hosts" in response.value)
      )
        throw new Error("Settings did not receive the picker response");
      expect(
        listings.directoryFor(response.value)?.lookup(office.hostId),
      ).toMatchObject({ kind: "present", row: { displayName: "New" } });
      expect(results[first === "directory" ? 0 : 1]).toMatchObject({
        status: "fulfilled",
        value: [{ label: "New" }],
      });
      expect(directory.snapshot()).toMatchObject([{ label: "New" }]);
      expect(directory.hasFailedDiscovery()).toBe(false);
    },
  );

  it("ends desktop discovery on a partial answer without assuming complete coverage", async () => {
    const offline: HostListItem = {
      ...office,
      hostId: "offline-pc",
      status: {
        ...office.status,
        connectivity: "offline",
        lastSeenAt: "2026-01-01T00:00:00Z",
      },
    };
    const { directory, answer, outcomes } = await desktopWindow(false, [
      office,
      offline,
    ]);
    answer([{ ...office, publicKey: "bb".repeat(32) }, offline]);
    for (let n = 0; n < 3; n++) {
      await directory.refresh();
      expect(outcomes[n]).toBe("partial");
      expect(directory.getCardinality()).toBe("unknown");
      expect(directory.hasSettledFleet()).toBe(false);
      expect(directory.awaitsFirstListing()).toBe(false);
      const verdict = (hostId: string) =>
        hostDirectoryVerdict({
          hostId,
          directory: directory.snapshot(),
          directoryLoading: false,
          hasReadySession: false,
          poolRestartExpected: false,
          listingUnsettled: !directory.hasSettledOmission(hostId),
        }).status;
      expect([
        verdict(offline.hostId),
        verdict("removed"),
        verdict(office.hostId),
      ]).toEqual(["unreachable", "unreachable", "checking"]);
    }
  });

  it("announces desktop zero when a fleet push takes over during local seeding", async () => {
    const { directory, listings, seed, read, answer } = await desktopWindow(
      true,
      [],
    );
    expect(directory.getCardinality()).toBe("zero");
    const counts: string[] = [];
    directory.onChange(() => counts.push(directory.getCardinality()));
    answer([office]);
    const other = await read({});
    if (!other) throw new Error("missing independent answer");
    listings.attach(other.response, other.directory, listings.begin(TOKEN_A));
    answer([]);
    await vi.waitFor(() => expect(counts).toEqual(["unknown"]));
    const entered = Promise.withResolvers<void>();
    const done = Promise.withResolvers<string | null>();
    seed.mockImplementationOnce(() => {
      entered.resolve();
      return done.promise;
    });
    const direct = directory.refresh();
    await entered.promise;
    const fleet = await read({});
    if (!fleet) throw new Error("missing fleet listing");
    listings.publish({ identityKey: "user-a", ...fleet });
    done.resolve(null);
    await direct;
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(counts).toEqual(["unknown", "zero"]);
  });

  it("drops a direct answer that loses access during local identity seeding", async () => {
    const { directory, lifetime, seed } = await orderedWindow("local");
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<string | null>();
    seed.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const direct = directory.refresh();
    await started.promise;
    lifetime.abort();
    pending.resolve(null);
    expect(await direct).toEqual([]);
    expect(directory.snapshot()).toEqual([]);
  });

  it("issues the mandatory A→B refresh with B's bearer, and commits B's hosts", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");

    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-a-host",
      ]);
    });
    const mark = endpoint.bearers.length;

    // The user signs into B in the same app lifetime: the shared credentials
    // file changes, the watcher reconciles it, and the cross-user branch
    // runs the full signed-in projection - emitting the new RequestContext,
    // inside which the runtime issues the mandatory refresh.
    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_B, refreshToken: `${TOKEN_B}-refresh` },
      { id: "user-b", email: "user-b@example.com", name: "User user-b" },
    );

    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-b-host",
      ]);
    });

    // A refresh stamped B can still carry the wrong credential. Issuing it
    // under A's returns A's machine names, ids and platforms, and the identity
    // guard then waves them through because by the time they land the ambient
    // profile really is B.
    expect(bearersSince(endpoint, mark)).toEqual([TOKEN_B]);
  });

  it("signs out without issuing a hosts read at all, so a still-valid old bearer cannot re-commit A's hosts as signed-out", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");

    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-a-host",
      ]);
    });
    const mark = endpoint.bearers.length;

    await composition.auth.signOut();

    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([]);
    });

    // The sign-out variant of the same defect, and the reason it is nastier:
    // A's bearer here is not expired. Had the signed-out refresh gone out
    // under it, the registry would have answered 200 with A's hosts, and a
    // 401 - the thing the whole `signed-out` outcome path is written around -
    // would never have arrived to save it. So the requirement is not "the
    // request failed", it is that no request was made on a signed-out
    // session at all.
    expect(bearersSince(endpoint, mark)).toEqual([]);
  });

  it("advances the wired credential generation across an ordinary same-user rotation", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");
    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-a-host",
      ]);
    });

    const identityBefore = composition.auth.getIdentityGeneration();
    const credentialBefore = composition.auth.getCredentialGeneration();

    // A background rotation: same account, new token, adopted through the
    // reconcile path. No sign-in, no sign-out - which is exactly why the
    // identity counter cannot see it.
    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_A_ROTATED, refreshToken: `${TOKEN_A_ROTATED}-refresh` },
      { id: "user-a", email: "user-a@example.com", name: "User user-a" },
    );
    await vi.waitFor(() => {
      expect(composition.auth.getCurrentSessionSnapshot().token).toBe(
        TOKEN_A_ROTATED,
      );
    });

    // Check the production fence across rotation without an identity change.
    expect(composition.auth.getCredentialGeneration()).toBe(
      credentialBefore + 1,
    );
    expect(composition.auth.getIdentityGeneration()).toBe(identityBefore);
  });

  it("does not let a late 401 from the pre-rotation bearer clear the directory the new one filled", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");
    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-a-host",
      ]);
    });

    // Drain startup before marking: a refresh still in flight would be JOINED
    // rather than re-issued (that coalescing is deliberate), and this probe
    // needs a request of its own to hold open.
    await composition.directory.refresh();
    const mark = endpoint.bearers.length;

    // A poll goes out under A's current bearer and is held open.
    endpoint.hold(TOKEN_A);
    const heldPoll = composition.directory.refresh();
    await vi.waitFor(() => {
      expect(bearersSince(endpoint, mark)).toEqual([TOKEN_A]);
    });

    // Mid-flight, the token rotates - same user, so nothing about the
    // identity changes and no context is emitted.
    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_A_ROTATED, refreshToken: `${TOKEN_A_ROTATED}-refresh` },
      { id: "user-a", email: "user-a@example.com", name: "User user-a" },
    );
    await vi.waitFor(() => {
      expect(composition.auth.getCurrentSessionSnapshot().token).toBe(
        TOKEN_A_ROTATED,
      );
    });

    // The new credential refreshes and legitimately fills the directory. A
    // FRESH request, not a join onto the held one: the era changed, so the
    // memo cannot answer for it.
    await composition.directory.refresh();
    expect(bearersSince(endpoint, mark)).toEqual([TOKEN_A, TOKEN_A_ROTATED]);
    expect(await directoryHostIds(composition.directory)).toEqual([
      "account-a-host",
    ]);

    // NOW the held request comes back 401, as an expired bearer's request
    // does. `unauthorized` becomes a `signed-out` outcome, the user id still
    // matches on both sides, and only the credential generation can tell that
    // this 401 was earned by a token that is no longer in use.
    endpoint.release(TOKEN_A, new Response(null, { status: 401 }));
    await heldPoll;

    expect(await directoryHostIds(composition.directory)).toEqual([
      "account-a-host",
    ]);
  });

  it("retains the directory when the registry 401s a STILL-CURRENT bearer", async () => {
    // Selection belongs to a separate authority outside this harness.
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");
    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-a-host",
      ]);
    });

    // Drain startup before marking: a refresh still in flight would be
    // JOINED rather than re-issued (that coalescing is deliberate), and this
    // probe needs the DENIED answer to be the one its refresh consumes.
    await composition.directory.refresh();
    const mark = endpoint.bearers.length;

    // The registry rejects the CURRENT bearer - proactive rotation has not
    // landed yet, so no era transition exists for the generation fence to
    // catch: the same credential that filled the directory observes this
    // 401. `AuthService.fetchRegisteredHosts` deliberately does not sign out
    // on it (a background list poll must never force a sign-out), and the
    // directory must be no more destructive than the auth layer: retain the
    // last-known entries, recover on the next poll. Mapping it to
    // `signed-out` cleared every remote entry mid-session on a transient
    // credential blip.
    endpoint.deny(TOKEN_A);
    await composition.directory.refresh();

    // The refusal really went out (and went out under the current bearer) -
    // without this, a refresh that silently joined an older in-flight read
    // would make the retention assertion below pass vacuously.
    expect(bearersSince(endpoint, mark)).toEqual([TOKEN_A]);
    expect(await directoryHostIds(composition.directory)).toEqual([
      "account-a-host",
    ]);
  });

  it("concludes discovery as a failure when the registry 401s the first read under a current bearer", async () => {
    const endpoint = hostsEndpoint();
    endpoint.deny(TOKEN_A);
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");

    // The read went out and was refused: the one case besides `unverified`
    // where "could not load" is the honest answer, so it must not be mistaken
    // for a read that was never asked.
    await vi.waitFor(() => {
      expect(composition.directory.hasFailedDiscovery()).toBe(true);
    });
    expect(new Set(endpoint.bearers)).toEqual(new Set([TOKEN_A]));
    expect(await directoryHostIds(composition.directory)).toEqual([]);
  });

  it("changes nothing, and concludes nothing, for a refresh whose era a rotation has already retired", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    // The directory is deliberately not started: nothing has concluded, so a
    // refresh that wrongly counted the refused era as a failure would be seen.
    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_A, refreshToken: `${TOKEN_A}-refresh` },
      { id: "user-a", email: "user-a@example.com", name: "User user-a" },
    );
    await composition.auth.start();
    const retiredEra = composition.auth.currentAuthEra();
    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_A_ROTATED, refreshToken: `${TOKEN_A_ROTATED}-refresh` },
      { id: "user-a", email: "user-a@example.com", name: "User user-a" },
    );
    await vi.waitFor(() => {
      expect(composition.auth.getCurrentSessionSnapshot().token).toBe(
        TOKEN_A_ROTATED,
      );
    });
    expect(composition.auth.currentAuthEra()).toEqual({
      identity: retiredEra.identity,
      credentialGeneration: retiredEra.credentialGeneration + 1,
    });

    await composition.directory.refreshForEra(retiredEra);

    expect(endpoint.bearers).toEqual([]);
    expect(composition.directory.hasConcludedDiscovery()).toBe(false);
    expect(composition.directory.hasFailedDiscovery()).toBe(false);
    expect(await directoryHostIds(composition.directory)).toEqual([]);
  });
});

describe("remembered hosts in the auth-bound directory", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    window.localStorage.removeItem(rememberedHostsKey("user-a"));
  });

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    restoreFetch = () => undefined;
    window.localStorage.removeItem(rememberedHostsKey("user-a"));
  });

  it("persists a listing and seeds the next launch while its registry read is still pending", async () => {
    setMobileApp(true);
    onTestFinished(() => setMobileApp(false));
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const first = buildComposition(false);
    await startSignedInAs(first, TOKEN_A, "user-a");
    await vi.waitFor(async () => {
      expect(await directoryHostIds(first.directory)).toEqual([
        "account-a-host",
      ]);
    });
    expect(
      window.localStorage.getItem(rememberedHostsKey("user-a")),
    ).not.toBeNull();

    endpoint.hold(TOKEN_A);
    const second = buildComposition(false);
    await second.runnerHost.tokenStore.signIn(
      { token: TOKEN_A, refreshToken: `${TOKEN_A}-refresh` },
      { id: "user-a", email: "user-a@example.com", name: "User user-a" },
    );
    await second.auth.start();
    await second.directory.startSeeded();
    await seedRememberedHosts(second.auth, second.runnerHost, second.directory);

    expect(second.directory.findById("account-a-host")?.label).toBe(
      "account-a-host",
    );
    expect(second.directory.hasSettledFleet()).toBe(false);
    expect(second.directory.awaitsFirstListing()).toBe(true);
    endpoint.release(TOKEN_A, hostsResponse("new-host"));
    await vi.waitFor(() =>
      expect(second.directory.hasSettledFleet()).toBe(true),
    );
    expect(await directoryHostIds(second.directory)).toEqual(["new-host"]);
  });

  it.each([
    { shell: "web", hasLocalHost: false },
    { shell: "desktop", hasLocalHost: true },
  ])(
    "does not remember or seed a host list on $shell",
    async ({ hasLocalHost }) => {
      setMobileApp(false);
      onTestFinished(() => setMobileApp(false));
      const endpoint = hostsEndpoint();
      restoreFetch = installFetch(endpoint.handler);
      rememberHosts("user-a", [
        {
          hostId: "remembered-only",
          displayName: "remembered-only",
          platform: "Linux",
          kind: "personal",
          publicKey: staticKeyHex("remembered-only"),
          createdAt: "2026-08-01T00:00:00.000Z",
          updatePolicy: "manual",
          status: {
            connectivity: "connectable",
            viewerReachability: "unknown",
            clientCloud: "ok",
            updateState: "current",
            appVersion: "1.0.0",
            lastSeenAt: "2026-08-01T00:00:00.000Z",
          },
        } satisfies HostListItem,
      ]);
      endpoint.hold(TOKEN_A);
      const composition = buildComposition(hasLocalHost);
      await composition.runnerHost.tokenStore.signIn(
        { token: TOKEN_A, refreshToken: `${TOKEN_A}-refresh` },
        { id: "user-a", email: "user-a@example.com", name: "User user-a" },
      );
      await composition.auth.start();
      await composition.directory.startSeeded();
      await seedRememberedHosts(
        composition.auth,
        composition.runnerHost,
        composition.directory,
      );
      expect(composition.directory.findById("remembered-only")).toBeNull();
      endpoint.release(TOKEN_A, hostsResponse("account-a-host"));
    },
  );
});

describe("HostRuntime proactively renews live host credentials", () => {
  let restoreTestFetch: () => void = () => undefined;

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreTestFetch();
    restoreTestFetch = () => undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("pushes a fresh credential before exp and renews immediately after a sleep", async () => {
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;

    const endpoint = hostsEndpoint();
    const mintedBearers: string[] = [];
    const mintedAtMs: number[] = [];
    restoreTestFetch = installFetch((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith(`/${RENEWAL_HOST_ID}/session-grant`)) {
        mintedBearers.push(bearerOf(init));
        mintedAtMs.push(Date.now());
        return Promise.resolve(
          new Response(
            JSON.stringify({
              session_grant: `fresh-host-token-${mintedBearers.length}`,
              session_grant_expires_in: 3_600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return endpoint.handler(input, init);
    });

    const composition = buildComposition(undefined);
    let streamClient: IHostStreamClient<HostStreamRpcRegistry> | null = null;
    let streamSession: IStreamSession | null = null;
    try {
      await startSignedInAs(composition, TOKEN_A, "user-a");
      const tokens = composition.runnerHost.hostTokens;
      await tokens.adopt(
        "user-a",
        RENEWAL_HOST_ID,
        {
          token: "host-token-near-expiry",
          expiresAtMs: NOW + HOST_TOKEN_LEAD_MS + RENEWAL_MARGIN_MS,
        },
        tokens.era("user-a"),
        () => true,
      );

      const target = { ...mockLocalHostEntry, hostId: RENEWAL_HOST_ID };
      streamClient = buildHostStreamClient({
        target,
        endpoint: () =>
          target.websocketUrl === null
            ? null
            : { hostId: RENEWAL_HOST_ID, websocketUrl: target.websocketUrl },
        bearer: () =>
          composition.auth.getRequestContextProvider().current()?.credentials ??
          null,
        cloudAuthorized: () => true,
        authnBaseUrl: AUTHN_BASE_URL,
        auth: null,
        hostTokens: tokens,
        userId: "user-a",
        proactiveWakeEligible: false,
        autoStart: false,
        watchHostTokens: true,
      });
      if (streamClient === null)
        throw new Error("local host stream client did not build");
      streamSession = streamClient.subscribe("epic.subscribe", {
        epicId: "epic-a",
      });

      const streamStates: string[] = [];
      streamSession.onStatusChange((status) => streamStates.push(status));
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeNativeWebSocket.instances).toHaveLength(1);
      const socket = FakeNativeWebSocket.instances.at(0);
      if (socket === undefined) throw new Error("stream socket did not open");
      const send = socket.send.bind(socket);
      socket.send = (raw) => {
        send(raw);
        if (typeof raw !== "string") return;
        const frame: unknown = JSON.parse(raw);
        if (
          typeof frame === "object" &&
          frame !== null &&
          "kind" in frame &&
          frame.kind === "ping"
        ) {
          queueMicrotask(() =>
            socket.fireMessage(
              JSON.stringify({ kind: "pong", hasBinaryPayload: false }),
            ),
          );
        }
      };
      socket.fireOpen();
      await vi.advanceTimersByTimeAsync(0);
      expect(sentFramesOfKind(socket, "open")).toHaveLength(1);
      const openFrame = sentFramesOfKind(socket, "open").at(0);
      if (openFrame === undefined) throw new Error("stream open frame missing");
      expect(openFrame.token).toBe("host-token-near-expiry");
      socket.fireMessage(
        JSON.stringify({
          kind: "openAck",
          manifest: openFrame.manifest,
          capabilities: [SESSION_CAPABILITY_CREDENTIAL_UPDATE],
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(streamStates).toContain("open");

      composition.runnerHost.setLocalHost(localHostSnapshot(RENEWAL_HOST_ID));
      const refreshAt =
        NOW + HOST_TOKEN_LEAD_MS + RENEWAL_MARGIN_MS - HOST_TOKEN_LEAD_MS;
      const untilRefresh = refreshAt - Date.now();
      expect(untilRefresh).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(untilRefresh - 1);
      expect(mintedBearers).toEqual([]);
      expect(
        sentFramesOfKind(socket, "credentialUpdate").map(
          (frame) => frame.token,
        ),
      ).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(mintedBearers).toEqual([TOKEN_A]);
      expect(
        sentFramesOfKind(socket, "credentialUpdate").map(
          (frame) => frame.token,
        ),
      ).toEqual(["fresh-host-token-1"]);
      expect(socket.closed).toBeNull();
      expect(FakeNativeWebSocket.instances).toHaveLength(1);
      expect(sentFramesOfKind(socket, "open")).toHaveLength(1);
      expect(streamStates).not.toContain("reconnecting");

      // Move wall time inside the new token's lead window without firing the
      // monotonic timer, as an OS sleep does, then deliver the shell wake edge.
      const firstMintAt = mintedAtMs.at(0);
      if (firstMintAt === undefined)
        throw new Error("host token was not minted");
      vi.setSystemTime(firstMintAt + 60 * 60_000 - HOST_TOKEN_LEAD_MS + 1);
      composition.runnerHost.emitSystemResumed({
        backgroundedForMs: null,
        screenLocked: false,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(mintedBearers).toEqual([TOKEN_A, TOKEN_A]);
      expect(
        sentFramesOfKind(socket, "credentialUpdate").map(
          (frame) => frame.token,
        ),
      ).toEqual(["fresh-host-token-1", "fresh-host-token-2"]);
      expect(socket.closed).toBeNull();
      expect(FakeNativeWebSocket.instances).toHaveLength(1);
      expect(sentFramesOfKind(socket, "open")).toHaveLength(1);
      expect(streamStates).not.toContain("reconnecting");
    } finally {
      streamSession?.close();
      streamClient?.close("test complete");
      for (const socket of FakeNativeWebSocket.instances)
        socket.fireClose(1006, "test teardown");
      vi.unstubAllGlobals();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});

/**
 * The unverified→signed-in PROMOTION, for the SAME user.
 *
 * THE BUG this guards: `applySignedIn` rotates the credential lease IN PLACE
 * for a same-user promotion (`contextProvider.rotateCurrentBearer(...)`), so
 * `RequestContextProvider.onChange` never fires - and `HostRuntime` only
 * wires `directory.refreshForEra(era)` to `onChange`. Because an `unverified`
 * directory read is refused (`AuthService.cloudBearer()` answers `null` while
 * `status !== "signed-in"`, so the fetch returns `{ kind: "failed" }` and the
 * directory retains its last-known - empty - answer), a cold start that lands
 * on `unverified` stays with NO remote hosts until the ~60s registry poll.
 *
 * THE TRAP a naive fix falls into: hooking a directory refresh off the
 * EXISTING `onBearerRotated` callback compiles and runs, but does not fix
 * anything - `rotateCurrentBearer` fires its listeners SYNCHRONOUSLY, BEFORE
 * `useAuthStore`'s `setSignedIn` commits, so a refresh driven from there still
 * reads `status` as `unverified`, is refused, and reproduces the identical
 * empty directory. A call-count assertion on "some refresh function ran"
 * passes against that broken version too. So every assertion below is on the
 * RESULT: the bearer that actually reached `GET /api/v3/hosts`, and the host
 * ids the directory actually holds afterward - never on whether a refresh was
 * merely invoked.
 */
describe("auth-era composition — an unverified session promotes to signed-in and the directory catches up", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    restoreFetch = () => undefined;
    vi.useRealTimers();
  });

  it("issues the mandatory unverified→signed-in refresh under the live bearer and fills the directory, without waiting for the registry poll", async () => {
    vi.useFakeTimers();
    const endpoint = hostsEndpoint();
    // Authn is unreachable for TOKEN_A's identity probe until flipped, so
    // startup lands on `unverified` exactly the way a cold start with a dead
    // network does - a THROWN fetch, not a rejection verdict, which is what
    // `validateToken` collapses to `network-error` rather than `rejected`.
    let authnReachable = false;
    const handler = (
      input: unknown,
      init: FetchInit | undefined,
    ): Promise<Response> => {
      if (requestUrl(input) === VALIDATION_URL && !authnReachable) {
        return Promise.reject(new Error("authn unreachable"));
      }
      return endpoint.handler(input, init);
    };
    restoreFetch = installFetch(handler);
    const composition = buildComposition(undefined);

    // `startSignedInAs` normally awaits `auth.start()` to completion, but
    // under fake timers that await would hang on the retry backoff's
    // `setTimeout` - so it is kicked off here and drained by hand, the same
    // shape the offline-startup case in `auth-service.test.ts` uses.
    const startPromise = startSignedInAs(composition, TOKEN_A, "user-a");
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await startPromise;

    expect(useAuthStore.getState().status).toBe("unverified");
    // The directory landed empty: `unverified` refuses the read outright, so
    // this is the test's starting condition, not yet its assertion.
    expect(await directoryHostIds(composition.directory)).toEqual([]);

    const mark = endpoint.bearers.length;

    // Authn comes back, and the recovery loop's next tick (armed by
    // `startSignedInAs` → `auth.start()` → `scheduleSessionRecovery`) revalidates
    // the SAME stored token and finds it valid: a same-user PROMOTION through
    // `adoptRecoveredStoredSession` → `applySignedIn`, not a rotation.
    authnReachable = true;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");

    // THE ASSERTION THIS TEST EXISTS FOR, asserted immediately after the
    // promotion's own tick - before any poll interval could fire, else this
    // would pass for the wrong reason (the ~60s registry poll eventually
    // heals the same empty directory on its own, which is exactly the
    // symptom this fix exists to shorten away). Not "a refresh ran" - which
    // (VALIDATION_URL) `Authorization` header actually reached `fetch`, and
    // which host ids the directory actually resolved from it.
    expect(bearersSince(endpoint, mark)).toEqual([TOKEN_A]);
    expect(await directoryHostIds(composition.directory)).toEqual([
      "account-a-host",
    ]);
    // The honest failure the unverified start concluded is replaced by the
    // real listing, not stacked under a second one.
    expect(composition.directory.hasConcludedDiscovery()).toBe(true);
    expect(composition.directory.hasFailedDiscovery()).toBe(false);
  });

  it("concludes discovery as a failure for a settled unverified attempt, before recovery runs", async () => {
    vi.useFakeTimers();
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch((input, init) =>
      requestUrl(input) === VALIDATION_URL
        ? Promise.reject(new Error("authn unreachable"))
        : endpoint.handler(input, init),
    );
    const composition = buildComposition(undefined);
    const startPromise = startSignedInAs(composition, TOKEN_A, "user-a");
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await startPromise;

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(composition.directory.hasFailedDiscovery()).toBe(true);
    expect(endpoint.bearers).toEqual([]);
  });
});

// Check plan parity through the production directory and remote fetcher.
describe("auth-era composition — remote hosts are available on every plan", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    restoreFetch = () => undefined;
  });

  it("allows remote hosts while the plan is still unknown", () => {
    const composition = buildComposition(undefined);
    expect(composition.auth.currentSubscriptionStatus()).toBeNull();
  });

  it("projects live hosts as dialable for both free and paid accounts", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");

    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-a-host",
      ]);
    });

    // The registry row says `connectable`, and subscription status does not
    // change whether the route can be dialed.
    const [freeEntry] = await composition.directory.list();
    expect(freeEntry.transportDialability).toBe("dialable");
    expect(hostUnavailability(freeEntry)).toBeNull();

    // A paid account sees the same connectivity semantics.
    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_B, refreshToken: `${TOKEN_B}-refresh` },
      { id: "user-b", email: "user-b@example.com", name: "User user-b" },
    );
    await vi.waitFor(async () => {
      expect(await directoryHostIds(composition.directory)).toEqual([
        "account-b-host",
      ]);
    });

    const [paidEntry] = await composition.directory.list();
    expect(paidEntry.transportDialability).toBe("dialable");
    expect(hostUnavailability(paidEntry)).toBeNull();
  });

  it("clears subscription status on sign-out without changing remote-host availability", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    await startSignedInAs(composition, TOKEN_A, "user-a");
    await vi.waitFor(() => {
      expect(composition.auth.currentSubscriptionStatus()).toBe("FREE");
    });

    await composition.auth.signOut();

    expect(composition.auth.currentSubscriptionStatus()).toBeNull();
  });
});

/**
 * The reorder trap for the commit-before-emit contract.
 *
 * Separate from the probes above because it fails for a different reason: it
 * does not ask what the refresh did, it asks what any listener would have seen
 * at the instant the transition was announced. If an assignment is ever moved
 * back after its emission, this fails immediately and points at the ordering,
 * rather than surfacing later as a confusing directory-contents mismatch.
 */
describe("auth-era composition — auth state is committed before the transition is announced", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    restoreFetch = () => undefined;
  });

  it("reports the INCOMING identity and bearer to a listener reading ambiently during the emission", async () => {
    const endpoint = hostsEndpoint();
    restoreFetch = installFetch(endpoint.handler);
    const composition = buildComposition(undefined);
    // Transition accounts to verify the identity and bearer are committed
    // before the synchronous provider emission.
    await startSignedInAs(composition, TOKEN_B, "user-b");

    const observed: Array<{
      readonly emitted: string | null;
      readonly ambientIdentity: string | null;
      readonly ambientToken: string | null;
    }> = [];
    const unsubscribe = composition.auth
      .getRequestContextProvider()
      .onChange((ctx) => {
        // Deliberately the AMBIENT reads, not the era. A listener is allowed
        // to make them - the whole point of committing first is that they are
        // true by the time anyone can look.
        const snapshot = composition.auth.getCurrentSessionSnapshot();
        observed.push({
          emitted: ctx?.identity.userId ?? null,
          ambientIdentity: snapshot.profile?.userId ?? null,
          ambientToken: snapshot.token,
        });
      });

    await composition.runnerHost.tokenStore.signIn(
      { token: TOKEN_A, refreshToken: `${TOKEN_A}-refresh` },
      { id: "user-a", email: "user-a@example.com", name: "User user-a" },
    );
    await vi.waitFor(() => {
      expect(observed).toHaveLength(1);
    });
    await composition.auth.signOut();
    await vi.waitFor(() => {
      expect(observed).toHaveLength(2);
    });
    unsubscribe();

    expect(observed).toEqual([
      {
        emitted: "user-a",
        ambientIdentity: "user-a",
        ambientToken: TOKEN_A,
      },
      {
        emitted: null,
        ambientIdentity: null,
        ambientToken: null,
      },
    ]);
  });
});

/**
 * The first read of a FRESH sign-in.
 *
 * `applySignedIn` announces the identity switch BEFORE the auth store reads
 * `signed-in`, so the host runtime's mandatory refresh runs while the store
 * still reads `signing-in` and `AuthService.cloudBearer()` refuses it without
 * a request. That refusal is "not asked yet", not "could not load": it used to
 * conclude discovery as a FAILURE, and the window narrator showed "Couldn't
 * load your hosts" for as long as the real read took, even though no host-list
 * read had failed. The verdict edge (`announceSessionVerified`) is what loads
 * the directory, and it must find a directory that has not been told it failed.
 */
describe("auth-era composition — a fresh sign-in does not report a failed host list while its first read is pending", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  afterEach(() => {
    while (built.length > 0) {
      const composition = built.pop();
      composition?.runtime.dispose();
      composition?.directory.dispose();
      composition?.auth.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    restoreFetch = () => undefined;
  });

  function signedInSession(userId: string, token: string): ExternalSession {
    // The body the fetch fixture serves for `userId`, loaded the way the auth
    // boundary loads it (version 2.0, migrated to the latest shape).
    const user: AuthenticatedUser = loadRecord(
      authRecordRegistry,
      "authenticated-user-response",
      userPayload(userId),
      authenticatedUserResponseRecordV200.schemaVersion,
    );
    return {
      status: "signed-in",
      token,
      profile: {
        userId,
        userName: `User ${userId}`,
        email: `${userId}@example.com`,
        avatarUrl: null,
      },
      user,
    };
  }

  it.each([
    {
      from: "signing-in",
      prepare: () => {
        useAuthStore.getState().setSigningIn("device");
      },
    },
    { from: "signed-out", prepare: () => undefined },
  ])(
    "concludes discovery only on the real read, and never as a failure on the way (promotion from $from)",
    async ({ from, prepare }) => {
      const endpoint = hostsEndpoint();
      const storeStatusAtRead: string[] = [];
      restoreFetch = installFetch((input, init) => {
        if (requestUrl(input) === HOSTS_URL) {
          storeStatusAtRead.push(useAuthStore.getState().status);
        }
        return endpoint.handler(input, init);
      });
      const composition = buildComposition(undefined);
      await composition.auth.start();
      await composition.directory.start();
      composition.runtime.start();

      const failedAtEveryEmit: boolean[] = [];
      const subscription = composition.directory.onChange(() => {
        failedAtEveryEmit.push(composition.directory.hasFailedDiscovery());
      });
      // Subscribed after the host runtime's own listener, so it runs inside the
      // same synchronous announcement, after the refresh that listener issued.
      const duringAnnouncement: Array<{
        readonly storeStatus: string;
        readonly concluded: boolean;
        readonly failed: boolean;
        readonly hostReads: number;
      }> = [];
      const unsubscribeAnnouncement = composition.auth
        .getRequestContextProvider()
        .onChange((context) => {
          if (context === null) return;
          duringAnnouncement.push({
            storeStatus: useAuthStore.getState().status,
            concluded: composition.directory.hasConcludedDiscovery(),
            failed: composition.directory.hasFailedDiscovery(),
            hostReads: endpoint.bearers.length,
          });
        });

      // Either the device flow is running, or the session arrives from nowhere
      // (a stored session adopted, a sibling window's projection).
      prepare();
      composition.auth.applyExternalSession(signedInSession("user-a", TOKEN_A));

      await vi.waitFor(async () => {
        expect(await directoryHostIds(composition.directory)).toEqual([
          "account-a-host",
        ]);
      });
      unsubscribeAnnouncement();
      subscription.dispose();

      // The window this test is about really existed: the identity switch was
      // announced while the store still held its pre-verdict status (`from`,
      // not yet `signed-in`), and nothing had been sent, concluded or failed
      // by then.
      expect(duringAnnouncement).toEqual([
        { storeStatus: from, concluded: false, failed: false, hostReads: 0 },
      ]);
      // The read went out once, after the verdict, under the new bearer.
      expect(endpoint.bearers).toEqual([TOKEN_A]);
      expect(storeStatusAtRead).toEqual(["signed-in"]);
      expect(composition.directory.hasConcludedDiscovery()).toBe(true);
      expect(composition.directory.hasFailedDiscovery()).toBe(false);
      expect(failedAtEveryEmit).not.toContain(true);
    },
  );
});
