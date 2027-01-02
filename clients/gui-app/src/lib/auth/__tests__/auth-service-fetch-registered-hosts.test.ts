/**
 * `AuthService.fetchRegisteredHosts()` in-flight coalescing — two independent
 * callers reach `GET /api/v3/hosts` (the globally-mounted `HostDirectoryService`
 * poll and the Settings liveness query), and their triggers genuinely coincide
 * (a window regaining focus fires both at once). This pins the coalescing
 * itself: callers that arrive together share ONE request; a caller that
 * arrives after it settles gets a real fetch; a rejected request does not pin
 * a poisoned promise for later callers.
 */
import {
  createAuthBoundHostDirectory,
  seedRememberedHosts,
} from "@/lib/host/auth-bound-host-directory";
import { setMobileApp } from "@/lib/mobile-app";
import { rememberedHostsKey } from "@/lib/persist";
import {
  onTestFinished,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import { AuthService, SupersededAuthEraError } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";

// The identity route `validateAuthTokenIdentity*` calls FIRST (see
// `auth-validation.ts`); every fixture in this file answers this one.
const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
// Every OSS reader of the registry opts into `include=sandboxState,owner,pqKey`
// (`remote-fetcher.ts`; a comma is serialized `%2C`), so this is the URL a
// `fetchRegisteredHosts` call hits.
const HOSTS_URL =
  "http://localhost:5005/api/v3/hosts?include=sandboxState%2Cowner%2CpqKey";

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

function okWithHosts(): Response {
  return new Response(JSON.stringify({ hosts: [] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const trackedServices: AuthService[] = [];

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
  const service = new AuthService({ runnerHost: host });
  trackedServices.push(service);
  return { service, host };
}

describe("AuthService.fetchRegisteredHosts — in-flight coalescing", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    restoreFetch = installFetch(() => okWithProfile());
  });

  afterEach(() => {
    while (trackedServices.length > 0) {
      trackedServices.pop()?.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
  });

  async function signedInService(): Promise<AuthService> {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "user-token", refreshToken: "user-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    return service;
  }

  it("lets a push read past a pending speculative listing", async () => {
    const service = await signedInService();
    const first = Promise.withResolvers<Response>();
    const hosts = vi
      .fn(() => Promise.resolve(okWithHosts()))
      .mockReturnValueOnce(first.promise);
    restoreFetch();
    restoreFetch = installFetch((input) =>
      String(input) === HOSTS_URL ? hosts() : okWithProfile(),
    );
    const era = service.currentAuthEra();
    const early = service.fetchRegisteredHosts(
      era,
      "registry-directory:timer",
      true,
    );
    const push = service.fetchRegisteredHosts(era, "registry-directory:ring");
    const requests = hosts.mock.calls.length;
    first.resolve(okWithHosts());
    await Promise.all([early, push]);
    expect(requests).toBe(2);
  });

  it("issues ONE underlying request for two concurrent callers", async () => {
    const service = await signedInService();
    let hostsCalls = 0;
    const pending: { resolve: ((response: Response) => void) | null } = {
      resolve: null,
    };
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = String(input);
      if (url === HOSTS_URL) {
        hostsCalls += 1;
        return new Promise<Response>((resolve) => {
          pending.resolve = resolve;
        });
      }
      if (url === VALIDATION_URL) return okWithProfile();
      return Promise.resolve(new Response(null, { status: 500 }));
    });

    const callA = service.fetchRegisteredHosts(service.currentAuthEra());
    const joined = vi.fn();
    const callB = service.fetchRegisteredHosts(service.currentAuthEra(), {
      joined,
    });
    expect(joined).toHaveBeenCalledOnce();

    expect(hostsCalls).toBe(1);
    pending.resolve?.(okWithHosts());

    const [resultA, resultB] = await Promise.all([callA, callB]);
    expect(hostsCalls).toBe(1);
    expect(resultA?.hosts).toEqual([]);
    // Both callers observe the SAME underlying resolution, not two independent
    // parses of two independent responses.
    expect(resultA).toEqual(resultB);
  });

  it("issues a fresh request for a caller that arrives AFTER the in-flight one settles", async () => {
    const service = await signedInService();
    let hostsCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = String(input);
      if (url === HOSTS_URL) {
        hostsCalls += 1;
        return Promise.resolve(okWithHosts());
      }
      if (url === VALIDATION_URL) return okWithProfile();
      return Promise.resolve(new Response(null, { status: 500 }));
    });

    await service.fetchRegisteredHosts(service.currentAuthEra());
    expect(hostsCalls).toBe(1);

    await service.fetchRegisteredHosts(service.currentAuthEra());
    // A call after the first settled is a genuinely new read, not served from
    // a memo — `directory.refresh()` on picker-open is a correctness path
    // that must be current at that instant.
    expect(hostsCalls).toBe(2);
  });

  it("does not pin a poisoned promise after a rejected request — the next caller gets a real retry", async () => {
    const service = await signedInService();
    let hostsCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = String(input);
      if (url === HOSTS_URL) {
        hostsCalls += 1;
        if (hostsCalls === 1) {
          return Promise.reject(new Error("network blip"));
        }
        return Promise.resolve(okWithHosts());
      }
      if (url === VALIDATION_URL) return okWithProfile();
      return Promise.resolve(new Response(null, { status: 500 }));
    });

    // `fetchRegisteredHostsViaHttp` collapses a thrown/rejected `fetch` into a
    // `network-error` outcome, which `performFetchRegisteredHosts` turns back
    // into a thrown `Error` for this caller — but the in-flight slot must
    // still clear once that rejection settles, not stay pinned to it.
    await expect(
      service.fetchRegisteredHosts(service.currentAuthEra()),
    ).rejects.toThrow("Couldn't reach Traycer to load your hosts.");
    expect(hostsCalls).toBe(1);

    const secondResult = await service.fetchRegisteredHosts(
      service.currentAuthEra(),
    );
    expect(hostsCalls).toBe(2);
    expect(secondResult?.hosts).toEqual([]);
  });

  it("coalesces THREE concurrent callers onto one request, all observing the same result", async () => {
    const service = await signedInService();
    let hostsCalls = 0;
    const pending: { resolve: ((response: Response) => void) | null } = {
      resolve: null,
    };
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = String(input);
      if (url === HOSTS_URL) {
        hostsCalls += 1;
        return new Promise<Response>((resolve) => {
          pending.resolve = resolve;
        });
      }
      if (url === VALIDATION_URL) return okWithProfile();
      return Promise.resolve(new Response(null, { status: 500 }));
    });

    const calls = [
      service.fetchRegisteredHosts(service.currentAuthEra()),
      service.fetchRegisteredHosts(service.currentAuthEra()),
      service.fetchRegisteredHosts(service.currentAuthEra()),
    ];
    expect(hostsCalls).toBe(1);
    pending.resolve?.(okWithHosts());

    const results = await Promise.all(calls);
    expect(hostsCalls).toBe(1);
    expect(results.every((result) => result?.hosts.length === 0)).toBe(true);
  });
});

/**
 * The boundary the same-bearer tests above cannot see: coalescing across an
 * AUTH IDENTITY change.
 *
 * AuthService outlives account switches. An unkeyed in-flight request
 * could expose A's host names, IDs and public keys to B.
 */
describe("AuthService.fetchRegisteredHosts — identity boundary", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    restoreFetch = installFetch(() => okWithProfile());
  });

  afterEach(() => {
    while (trackedServices.length > 0) {
      trackedServices.pop()?.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
  });

  function hostsResponseFor(hostId: string): Response {
    return new Response(
      JSON.stringify({
        hosts: [
          {
            hostId,
            displayName: hostId,
            platform: "Ubuntu",
            kind: "personal",
            publicKey: `pk-${hostId}`,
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

  async function signedInDirectory() {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "token-a", refreshToken: "token-a-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    const requests = vi.fn(() => Promise.resolve(hostsResponseFor("first")));
    restoreFetch();
    restoreFetch = installFetch((url) =>
      String(url) === HOSTS_URL ? requests() : okWithProfile(),
    );
    const open = (restarting: boolean) => {
      const directory = createAuthBoundHostDirectory({
        auth: service,
        runnerHost: host,
        remoteFetcher: restarting
          ? () => Promise.resolve({ kind: "not-asked" })
          : null,
        onRegistryPollTick: null,
        localHostIdSeeder: () => Promise.resolve(null),
      });
      onTestFinished(() => directory.dispose());
      return directory;
    };
    const directory = open(false);
    await directory.start();
    expect(directory.findById("first")).not.toBeNull();
    return { service, host, requests, directory, open };
  }

  it.each(["waiting", "cancelled", "verifying", "failed"] as const)(
    "never publishes another window's earlier arrival after a probe (%s)",
    async (state) => {
      const a = await signedInDirectory();
      const b = await signedInDirectory();
      const old = Promise.withResolvers<HostListResponse>();
      const verification = Promise.withResolvers<HostListResponse>();
      const reachable = (await hostsResponseFor(
        "second",
      ).json()) as HostListResponse;
      const previous = (await hostsResponseFor(
        "first",
      ).json()) as HostListResponse;
      let arrival: Promise<HostListResponse> | null = null;
      let pending: Promise<HostListResponse> | null = null;
      const reads: string[] = [];
      const list: IRunnerHost["listRegisteredHosts"] = async (_, read) => {
        if (typeof read === "object") {
          if (arrival) {
            reads.push("joined");
            read.joined();
            return { kind: "ok", response: await arrival };
          }
          reads.push("arrival");
          arrival = old.promise;
          return { kind: "ok", response: await arrival };
        }
        if (pending) {
          reads.push("verification");
          const response = await pending;
          pending = null;
          return { kind: "ok", response };
        }
        reads.push(String(read));
        if (state === "failed" && reads.includes("joined"))
          return { kind: "network-error" };
        return { kind: "ok", response: reachable };
      };
      const windowA: IRunnerHost = a.host;
      const windowB: IRunnerHost = b.host;
      windowA.listRegisteredHosts = list;
      windowB.listRegisteredHosts = list;
      const earlier = a.directory.refresh({ missing: () => false });
      if (state === "verifying") pending = verification.promise;
      expect(b.directory.refreshIf(() => true)).toBe(true);
      verification.resolve(reachable);
      await vi.waitFor(() =>
        expect(b.directory.findById("second")).not.toBeNull(),
      );
      const lost = vi.fn();
      const subscription = b.directory.onChange(() => {
        const entry = b.directory.findById("second");
        if (
          !entry ||
          !isRemoteHostDirectoryEntry(entry) ||
          entry.remoteStatus.connectivity !== "connectable"
        )
          lost();
      });
      let waiting = true;
      const later = b.directory.refresh({ missing: () => waiting });
      const push = b.directory.refresh("registry-directory:ring");
      waiting = state !== "cancelled";
      old.resolve(previous);
      await Promise.all([earlier, later, push]);
      subscription.dispose();
      expect(lost).not.toHaveBeenCalled();
      expect(b.directory.findById("second")).not.toBeNull();
      expect(reads).toEqual([
        "arrival",
        state === "verifying" ? "verification" : "registry-directory:timer",
        "joined",
        "registry-directory:timer",
      ]);

      if (state === "verifying") {
        await b.directory.refresh("registry-directory:ring");
        expect(reads.at(-1)).toBe("registry-directory:ring");
        expect(b.directory.findById("second")).not.toBeNull();
      }

      // A never probed. B's first own successful answer ends the same protection.
      arrival = Promise.resolve(previous);
      await b.directory.refresh({ missing: () => false });
      expect(b.directory.findById("second") !== null).toBe(state === "failed");
      arrival = Promise.resolve(reachable);
      await a.directory.refresh({ missing: () => false });
      expect(a.directory.findById("second")).not.toBeNull();
    },
  );

  it("skips a probe while a push can still join an older Settings request", async () => {
    const { service, requests, directory } = await signedInDirectory();
    const old = Promise.withResolvers<Response>();
    requests
      .mockClear()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(hostsResponseFor("second"));
    const settings = service.fetchRegisteredHosts(service.currentAuthEra());
    const accept = vi.fn(() => true);
    const started = directory.refreshIf(accept);
    if (started) await vi.waitFor(() => expect(accept).toHaveBeenCalled());
    const push = directory.refresh("registry-directory:ring");
    old.resolve(hostsResponseFor("first"));
    await Promise.all([push, settings]);
    expect(started).toBe(false);
    expect(requests).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
    expect(directory.findById("first")).not.toBeNull();
  });

  it("refuses a probe overtaken by a completed Settings request", async () => {
    const { service, requests, directory, host } = await signedInDirectory();
    const received = vi.spyOn(host, "fleetHoldsListing");
    const slow = Promise.withResolvers<Response>();
    requests.mockReturnValueOnce(slow.promise);
    const accept = vi.fn(() => true);
    expect(directory.refreshIf(accept)).toBe(true);
    await service.fetchRegisteredHosts(service.currentAuthEra());
    slow.resolve(hostsResponseFor("late"));
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    expect(accept).not.toHaveBeenCalled();
    expect(directory.findById("late")).toBeNull();
  });

  it("seeds a phone restart only from accepted listings", async () => {
    setMobileApp(true);
    onTestFinished(() => {
      setMobileApp(false);
      window.localStorage.removeItem(rememberedHostsKey("user-1"));
    });
    const { service, host, requests, directory, open } =
      await signedInDirectory();
    const restart = async () => {
      const next = open(true);
      await next.start();
      await seedRememberedHosts(service, host, next);
      return next;
    };
    expect((await restart()).findById("first")).not.toBeNull();
    requests
      .mockResolvedValueOnce(hostsResponseFor("ignored"))
      .mockResolvedValueOnce(hostsResponseFor("second"));
    const reject = vi.fn(() => false);
    expect(directory.refreshIf(reject)).toBe(true);
    await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce());
    expect((await restart()).findById("first")).not.toBeNull();
    expect(directory.refreshIf(() => true)).toBe(true);
    await vi.waitFor(() => expect(directory.findById("second")).not.toBeNull());
    const next = await restart();
    expect(next.findById("first")).toBeNull();
    expect(next.findById("second")).not.toBeNull();
  });

  it("never serves account A's in-flight host list to account B", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "token-a", refreshToken: "token-a-refresh" },
      { id: "user-a", email: "a@example.com", name: "User A" },
    );
    await service.start();

    const bearersSeen: string[] = [];
    const pendingA: { resolve: ((response: Response) => void) | null } = {
      resolve: null,
    };
    restoreFetch();
    restoreFetch = installFetch((input, init) => {
      const url = String(input);
      if (url === HOSTS_URL) {
        const authorization = init?.headers?.["Authorization"] ?? "";
        bearersSeen.push(authorization);
        if (authorization === "Bearer token-a") {
          return new Promise<Response>((resolve) => {
            pendingA.resolve = resolve;
          });
        }
        return Promise.resolve(hostsResponseFor("host-of-b"));
      }
      if (url === VALIDATION_URL) return okWithProfile();
      return Promise.resolve(new Response(null, { status: 500 }));
    });

    // A's background poll is in flight and deliberately left hanging.
    const callA = service.fetchRegisteredHosts(service.currentAuthEra());
    expect(bearersSeen).toEqual(["Bearer token-a"]);

    // The user signs into B in the same app lifetime — same `AuthService`.
    // Awaited to the point where the service has actually adopted B's bearer:
    // the reconcile validates the inbound token before switching, and a caller
    // that races that window is asking a question the service cannot yet
    // answer as B. What this test is about is what happens AFTER the switch,
    // with A's request still outstanding.
    await host.tokenStore.signIn(
      { token: "token-b", refreshToken: "token-b-refresh" },
      { id: "user-b", email: "b@example.com", name: "User B" },
    );
    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("token-b");
    });

    const resultB = await service.fetchRegisteredHosts(
      service.currentAuthEra(),
    );

    expect(bearersSeen).toEqual(["Bearer token-a", "Bearer token-b"]);
    expect(resultB?.hosts.map((entry) => entry.hostId)).toEqual(["host-of-b"]);

    // A's request settling afterwards is dropped whole at acceptance: it is
    // refused as superseded, so it returns no rows for any caller to adopt.
    pendingA.resolve?.(hostsResponseFor("host-of-a"));
    await expect(callA).rejects.toBeInstanceOf(SupersededAuthEraError);

    await service.fetchRegisteredHosts(service.currentAuthEra());
    expect(bearersSeen).toEqual([
      "Bearer token-a",
      "Bearer token-b",
      "Bearer token-b",
    ]);
  });
});

describe("AuthService.fetchRegisteredHosts — host-key admission", () => {
  const hostS = staticKeyHex("auth-admission-host");
  let restoreFetch: () => void = () => undefined;

  function hostsAnswer(pqPublicKey: string | null): Response {
    return new Response(
      JSON.stringify({
        hosts: [
          {
            hostId: "admission-host",
            displayName: "admission-host",
            platform: "Ubuntu",
            kind: "personal",
            publicKey: hostS,
            ...(pqPublicKey === null ? {} : { pqPublicKey }),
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

  async function serviceAnswering(
    answers: Array<string | null>,
  ): Promise<AuthService> {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "user-token", refreshToken: "user-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = String(input);
      if (url === HOSTS_URL) {
        const next = answers.shift();
        return Promise.resolve(hostsAnswer(next === undefined ? null : next));
      }
      if (url === VALIDATION_URL) return okWithProfile();
      return Promise.resolve(new Response(null, { status: 500 }));
    });
    return service;
  }

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    restoreFetch = installFetch(() => okWithProfile());
  });

  afterEach(() => {
    while (trackedServices.length > 0) {
      trackedServices.pop()?.dispose();
    }
    clearHostKeyPinStore();
    useAuthStore.getState().setSignedOut();
    restoreFetch();
  });

  it("refuses a keyless directory answer after holding K", async () => {
    const key = pqKeyWire("auth-admission");
    const service = await serviceAnswering([key, null, key]);

    const first = await service.fetchRegisteredHosts(service.currentAuthEra());
    const keyless = await service.fetchRegisteredHosts(
      service.currentAuthEra(),
    );
    const offered = await service.fetchRegisteredHosts(
      service.currentAuthEra(),
    );

    expect(first?.hosts.map((row) => row.pqPublicKey)).toEqual([key]);
    expect(keyless?.hosts).toEqual([]);
    expect(offered?.hosts.map((row) => row.pqPublicKey)).toEqual([key]);
  });

  it("returns the runner's own response object when every row already carries its offered K", async () => {
    const key = pqKeyWire("auth-admission-identity");
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "user-token", refreshToken: "user-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "User" },
    );
    await service.start();
    const raw = (await hostsAnswer(key).json()) as HostListResponse;
    host.listRegisteredHosts = () =>
      Promise.resolve({ kind: "ok", response: raw });

    expect(await service.fetchRegisteredHosts(service.currentAuthEra())).toBe(
      raw,
    );
  });
});
