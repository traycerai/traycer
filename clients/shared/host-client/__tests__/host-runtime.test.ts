import { staticKeyHex } from "../../test-fixtures/pq-public-keys";
import { describe, expect, it, vi } from "vitest";
import { NO_SERVING_PEER_DECISION } from "../host-rpc-routing";
import { z } from "zod";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { HostTokenRenewal } from "../../auth/host-token-source";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "../../host-transport/remote/active-remote-sessions";
import type { IRemoteSession } from "../../host-transport/remote/remote-session";
import {
  DefaultRequestContextProvider,
  type AuthEra,
} from "../../auth/request-context-provider";
import type {
  HostQueryInvalidationOptions,
  IHostQueryInvalidator,
} from "../host-client";
import type { HostDirectoryEntry } from "../host-directory";
import { HostRuntime, type IHostDirectoryService } from "../host-runtime";
import { CredentialLeaseReleasedError } from "@traycer/protocol/auth/request-context";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "../mock/mock-host-directory";
import { MockHostMessenger } from "../mock/mock-host-messenger";
import { MockRunnerHost } from "../mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";
import type { RpcSchedulingPolicy } from "../rpc-scheduling-policy";
import {
  createProactiveRefreshScheduler,
  DEFAULT_REFRESH_LEAD_MS,
  DEFAULT_REFRESH_MIN_DELAY_MS,
} from "../../auth/token-refresh-scheduler";
import {
  readAccessTokenExpiryMs,
  readHostTokenOrderClaims,
} from "../../auth/jwt-exp";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { SESSION_CAPABILITY_CREDENTIAL_UPDATE } from "@traycer/protocol/host-transport/mux";
import { RemoteMuxTestPeer } from "../../host-transport/__tests__/remote-mux-test-peer";
import {
  createRemoteHostTransport,
  type CreateRemoteTransportOptions,
} from "../../host-transport/remote/create-remote-transport";
import { NO_TRANSPORT_EVIDENCE } from "../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../test-fixtures/client-identity";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import type { HostRequestOptions } from "../../host-transport/host-messenger";

const pingV10 = defineRpcContract({
  method: "host.ping",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ pong: z.literal(true) }),
});

const registry = defineVersionedRpcRegistry({
  "host.ping": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: pingV10, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
});

const schedulingPolicy: RpcSchedulingPolicy<typeof registry> = {
  modeFor: () => "latest",
  joinResponseTimeoutMs: () => null,
};

class RecordingInvalidator implements IHostQueryInvalidator {
  readonly calls: Array<string | null> = [];
  readonly options: HostQueryInvalidationOptions[] = [];
  invalidateHostScope(
    hostId: string | null,
    options: HostQueryInvalidationOptions,
  ): void {
    this.calls.push(hostId);
    this.options.push(options);
  }
}

const accountAHostEntry: HostDirectoryEntry = {
  hostId: "account-a-host",
  label: "Account A Host",
  kind: "remote",
  websocketUrl: "wss://account-a.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

const accountBHostEntry: HostDirectoryEntry = {
  hostId: "account-b-host",
  label: "Account B Host",
  kind: "remote",
  websocketUrl: "wss://account-b.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

class FakeDirectoryService implements IHostDirectoryService {
  entries: HostDirectoryEntry[] = [];
  /** Every call that triggers a fetch, through EITHER `refresh()` or
   * `refreshForEra(...)` - the two are one cadence from a caller's
   * point of view, just keyed differently. */
  readonly refreshCalls = { count: 0 };
  /** Every era `refreshForEra(...)` was actually called WITH, in order - what
   * the probes below assert on. */
  readonly refreshForEraCalls: AuthEra[] = [];
  readonly invalidateInFlightRefreshCalls = { count: 0 };
  /**
   * ONE ordered log across the two operations above, so an ordering claim
   * ("invalidate, THEN refresh") is observable rather than inferred from two
   * independent counters.
   */
  readonly callOrder: Array<"invalidate" | "refreshForEra"> = [];
  /**
   * Per-identity host sets a "fetch" resolves to, keyed by auth context id
   * (`null` for signed-out). Lets `refreshForEra`/`refresh` model a REAL
   * commit instead of a no-op counter: a call stamped with the wrong identity
   * is then observable as the wrong hosts landing in `entries`, not just as a
   * count. Identities with no entry here leave `entries` untouched, so tests
   * that only care about call counts do not need to populate this.
   */
  readonly hostsByIdentity = new Map<string | null, HostDirectoryEntry[]>();
  /**
   * Stands in for the ambient accessors `HostDirectoryService.refresh()` reads
   * in production. A real one can lag an emission it is being read from inside
   * of, so this is deliberately left STALE across the emissions below: only
   * the PRE-FIX `refresh()` path reads it, and `HostRuntime`'s context-change
   * handler must instead thread the era `onChange` itself carried. A test that
   * updated this atomically with the emission would pass against the bug,
   * which is the failure mode these probes exist to avoid.
   */
  laggedIdentity: string | null = null;
  async list(): Promise<readonly HostDirectoryEntry[]> {
    return this.entries;
  }

  findById(hostId: string): HostDirectoryEntry | null {
    return this.entries.find((e) => e.hostId === hostId) ?? null;
  }

  /**
   * The AMBIENT path, and the one the context-change handler must not use.
   * Kept modelled rather than stubbed so a regression back to calling it from
   * that handler is detectable: it commits under `laggedIdentity`, not under
   * whatever identity the emission actually named.
   */
  async refresh(): Promise<readonly HostDirectoryEntry[]> {
    this.refreshCalls.count += 1;
    return this.commitForIdentity(this.laggedIdentity);
  }

  async refreshForEra(era: AuthEra): Promise<readonly HostDirectoryEntry[]> {
    this.refreshCalls.count += 1;
    this.refreshForEraCalls.push(era);
    this.callOrder.push("refreshForEra");
    return this.commitForIdentity(era.identity);
  }

  invalidateInFlightRefresh(): void {
    this.invalidateInFlightRefreshCalls.count += 1;
    this.callOrder.push("invalidate");
  }

  private commitForIdentity(
    authContextId: string | null,
  ): readonly HostDirectoryEntry[] {
    const hosts = this.hostsByIdentity.get(authContextId);
    if (hosts !== undefined) {
      this.entries = [...hosts];
    }
    return this.entries;
  }
}

function buildRuntime(options: {
  readonly initialSignedIn: { userId: string; bearer: string } | null;
}): {
  runtime: HostRuntime<typeof registry>;
  provider: DefaultRequestContextProvider;
  directory: FakeDirectoryService;
  invalidator: RecordingInvalidator;
  runnerHost: MockRunnerHost;
  hostTokenRenewals: Array<{
    readonly hostId: string;
    readonly delayed: boolean;
  }>;
} {
  const provider = new DefaultRequestContextProvider({ origin: "renderer" });
  if (options.initialSignedIn !== null) {
    provider.setSignedIn({
      user: makeAuthenticatedUser(options.initialSignedIn.userId),
      bearerToken: options.initialSignedIn.bearer,
      operationId: undefined,
      externalAbortSignal: undefined,
    });
  }
  const directory = new FakeDirectoryService();
  directory.entries = [mockLocalHostEntry, mockRemoteHostEntry];
  const invalidator = new RecordingInvalidator();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: directory.entries,
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const messenger = new MockHostMessenger<typeof registry>({
    registry,
    handlers: { "host.ping": () => ({ pong: true }) },
    requestId: () => "req-1",
  });
  const hostTokenRenewals: Array<{
    readonly hostId: string;
    readonly delayed: boolean;
  }> = [];
  const runtime = new HostRuntime({
    runnerHost,
    onHostTokenRenewal: (hostId, delayed) => {
      hostTokenRenewals.push({ hostId, delayed });
    },
    registry,
    singleAttemptMessenger: null,
    messenger,
    requestContextProvider: provider,
    directory,
    invalidator,
    schedulingPolicy,
    requestCoordinator: null,
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    // No registry in this harness: these cases drive the runtime's auth and
    // directory lifecycle in isolation, and none of them resolves a client.
    connectionRegistry: null,
  });
  return {
    runtime,
    provider,
    directory,
    invalidator,
    runnerHost,
    hostTokenRenewals,
  };
}

function signInProvider(
  provider: DefaultRequestContextProvider,
  userId: string,
  bearer: string,
): void {
  provider.setSignedIn({
    user: makeAuthenticatedUser(userId),
    bearerToken: bearer,
    operationId: undefined,
    externalAbortSignal: undefined,
  });
}

function makeAuthenticatedUser(userId: string): AuthenticatedUser {
  const fixture = createAuthenticatedUserFixture(undefined);
  return {
    ...fixture,
    user: {
      ...fixture.user,
      id: userId,
      providerId: `prov-${userId}`,
      providerHandle: userId,
      email: `${userId}@example.com`,
    },
  };
}

describe("HostRuntime lifecycle", () => {
  it("applies the initial RequestContext and selected host on start()", () => {
    const { runtime, invalidator } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });

    runtime.start();

    expect(runtime.hostClient.getRequestContext()?.identity.userId).toBe(
      "user-1",
    );
    expect(
      runtime.hostClient.getRequestContext()?.credentials.getBearerToken(),
    ).toBe("tok-1");
    // `start()` applies the context and NOTHING ELSE host-shaped: it no longer
    // binds a host, so there is no `getActiveHostId()` to assert here (P4.2
    // deleted the slot, and the spine's accessor is a constant `null` kept
    // only for the requester proxy). The context application is an identity
    // transition and still sweeps, scope-free.
    expect(invalidator.calls).toEqual([null]);
  });

  it("invalidates and rebinds context when the provider emits a new identity", () => {
    const { runtime, provider, invalidator } = buildRuntime({
      initialSignedIn: null,
    });

    runtime.start();
    invalidator.calls.length = 0;

    signInProvider(provider, "user-1", "tok-1");

    expect(runtime.hostClient.getRequestContext()?.identity.userId).toBe(
      "user-1",
    );
    // Scope-free since P4.2: credentials are not per-host, so an identity
    // transition invalidates every host this window addresses.
    expect(invalidator.calls).toEqual([null]);
  });

  it("refreshes the directory immediately when the provider emits a new identity", () => {
    vi.useFakeTimers();
    try {
      const { runtime, provider, directory } = buildRuntime({
        initialSignedIn: null,
      });

      runtime.start();
      const baseline = directory.refreshCalls.count;

      signInProvider(provider, "user-1", "tok-1");

      expect(directory.refreshCalls.count).toBe(baseline + 1);
      vi.advanceTimersByTime(14_999);
      expect(directory.refreshCalls.count).toBe(baseline + 1);
      runtime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits null context and invalidates the host scope on sign-out", () => {
    const { runtime, provider, invalidator, directory } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });

    runtime.start();
    invalidator.calls.length = 0;
    const refreshBaseline = directory.refreshCalls.count;

    provider.signOut();

    expect(runtime.hostClient.getRequestContext()).toBeNull();
    // Scope-free since P4.2: credentials are not per-host, so an identity
    // transition invalidates every host this window addresses.
    expect(invalidator.calls).toEqual([null]);
    expect(directory.refreshCalls.count).toBe(refreshBaseline + 1);
  });

  it("preserves the host-scoped cache across same-user credential rotation (silent on the provider)", () => {
    const { runtime, provider, invalidator, directory } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });

    runtime.start();
    invalidator.calls.length = 0;
    const invalidateInFlightBaseline =
      directory.invalidateInFlightRefreshCalls.count;

    const ctxBefore = runtime.hostClient.getRequestContext();
    expect(ctxBefore).not.toBeNull();

    provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });

    const ctxAfter = runtime.hostClient.getRequestContext();
    expect(ctxAfter).toBe(ctxBefore);
    expect(ctxAfter?.credentials.getBearerToken()).toBe("tok-2");
    // Same-user rotation does NOT emit through the provider, so the
    // host-scoped cache is preserved across token refreshes.
    expect(invalidator.calls).toEqual([]);
    // The in-flight memo IS dropped, though: a promise the old bearer
    // started must not be joined by a caller under the new one (see
    // `HostDirectoryService.invalidateInFlightRefresh`).
    expect(directory.invalidateInFlightRefreshCalls.count).toBe(
      invalidateInFlightBaseline + 1,
    );
  });

  it("aborts the previous context and invalidates on cross-user transition", () => {
    const { runtime, provider, invalidator, directory } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });

    runtime.start();
    invalidator.calls.length = 0;
    const refreshBaseline = directory.refreshCalls.count;

    const ctxA = runtime.hostClient.getRequestContext();
    if (ctxA === null) {
      throw new Error("expected initial runtime request context");
    }
    expect(ctxA.identity.userId).toBe("user-1");

    signInProvider(provider, "user-2", "tok-2");

    expect(ctxA.isAborted).toBe(true);
    expect(() => ctxA.credentials.getBearerToken()).toThrow(
      CredentialLeaseReleasedError,
    );
    expect(runtime.hostClient.getRequestContext()?.identity.userId).toBe(
      "user-2",
    );
    // Scope-free since P4.2: credentials are not per-host, so an identity
    // transition invalidates every host this window addresses.
    expect(invalidator.calls).toEqual([null]);
    expect(directory.refreshCalls.count).toBe(refreshBaseline + 1);
  });

  // DELETED: "rebinds the host client when directory selection changes". It
  // was a test OF the runtime's selection subscription, which P4.2 removed
  // along with the slot it wrote to - `HostRuntime` no longer observes
  // selection at all. What replaced the behaviour is not a rebind: consumers
  // resolve `effectiveHostId` through the registry per request, which the
  // gui-app selection-authority suites cover.

  it("refreshes the directory on local-host transitions from runnerHost", () => {
    const { runtime, directory, runnerHost } = buildRuntime({
      initialSignedIn: null,
    });

    runtime.start();
    const baseline = directory.refreshCalls.count;

    runnerHost.setLocalHost({
      hostId: "local-1",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-mock",
      pid: 123,
      systemHostName: "local-1",
      displayName: "local-1",
      availability: "available",
    });

    expect(directory.refreshCalls.count).toBe(baseline + 1);
  });

  it("releases all subscriptions on dispose()", () => {
    const { runtime, provider, directory, runnerHost } = buildRuntime({
      initialSignedIn: null,
    });

    runtime.start();
    runtime.dispose();

    // Two probes, not three. The `bind` spy went with the active slot, and the
    // selection-change stimulus that drove a third went with the runtime's
    // selection subscription (P4.2) - along with the whole selection half of
    // the fake directory, since a stimulus that can no longer reach the
    // subject proves nothing about dispose and reads as coverage it is not.
    // Both survivors below still fire pre-dispose.
    const setContextSpy = vi.spyOn(runtime.hostClient, "setRequestContext");
    const refreshBaseline = directory.refreshCalls.count;

    signInProvider(provider, "user-after-dispose", "tok-after-dispose");
    runnerHost.setLocalHost({
      hostId: "local-after-dispose",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-mock",
      pid: 999,
      systemHostName: "local-after-dispose",
      displayName: "local-after-dispose",
      availability: "available",
    });

    expect(setContextSpy).not.toHaveBeenCalled();
    expect(directory.refreshCalls.count).toBe(refreshBaseline);
  });

  it("is idempotent across repeat start() calls and refuses start() after dispose()", () => {
    const { runtime } = buildRuntime({
      initialSignedIn: null,
    });

    runtime.start();
    runtime.start();
    runtime.dispose();
    runtime.dispose();

    expect(() => runtime.start()).toThrow(/cannot be started after dispose/i);
  });
});

describe("HostRuntime context-change refresh is stamped with the era the emission is FOR", () => {
  // Both probes model the real defect: an ambient accessor read from inside an
  // emission can still describe the transition that is being replaced.
  // `directory.laggedIdentity` stands in for such an accessor and is
  // deliberately left stale across the emission in both tests - a test that
  // updated it atomically with the emission would prove nothing, because it
  // could never observe the ordering bug. The runtime must call
  // `refreshForEra` with the era `onChange` itself carried, not read the
  // lagged accessor.
  //
  // These probes pin the RUNTIME's half: which value it threads. They cannot
  // see which credential the fetch then runs under, because this fake has no
  // credential - that half is pinned against the real `AuthService` in
  // gui-app's `host-directory-auth-era.test.ts`, at the transport boundary.

  it("switching identity mid-session must not let B's directory retain A's hosts, even while the lagged profile accessor still reads A", () => {
    const { runtime, provider, directory } = buildRuntime({
      initialSignedIn: { userId: "account-a", bearer: "tok-a" },
    });
    directory.hostsByIdentity.set("account-a", [accountAHostEntry]);
    directory.hostsByIdentity.set("account-b", [accountBHostEntry]);
    directory.laggedIdentity = "account-a";

    runtime.start();
    // Represents "A's hosts are already loaded", the state a prior mandatory
    // refresh under A would have produced. (`start()` itself already fired
    // one `refresh()` off the local-host subscription - that is the OTHER,
    // unrelated cadence this fix leaves untouched; baseline past it below.)
    directory.entries = [accountAHostEntry];
    const refreshBaseline = directory.refreshCalls.count;

    signInProvider(provider, "account-b", "tok-b");

    // The runtime must have called `refreshForEra` with the era `onChange`
    // itself carried - not `refresh()`, which would have read the still-stale
    // `laggedIdentity` ("account-a") and re-committed A's hosts into B's
    // directory.
    expect(directory.refreshForEraCalls.map((era) => era.identity)).toEqual([
      "account-b",
    ]);
    // ...and the era carries the generation of the credential that transition
    // committed, so the same value fences the fetch and the commit. The
    // provider bumps on every credential change; this is A's sign-in plus B's.
    expect(
      directory.refreshForEraCalls.map((era) => era.credentialGeneration),
    ).toEqual([provider.getCredentialGeneration()]);
    expect(directory.refreshCalls.count).toBe(refreshBaseline + 1);
    expect(directory.entries.map((entry) => entry.hostId)).toEqual([
      accountBHostEntry.hostId,
    ]);
  });

  it("signing out must clear the directory, not leave A resident, even while the lagged profile accessor still reads A", () => {
    const { runtime, provider, directory } = buildRuntime({
      initialSignedIn: { userId: "account-a", bearer: "tok-a" },
    });
    directory.hostsByIdentity.set("account-a", [accountAHostEntry]);
    directory.hostsByIdentity.set(null, []);
    directory.laggedIdentity = "account-a";

    runtime.start();
    directory.entries = [accountAHostEntry];

    provider.signOut();

    // `null` IS the incoming identity on sign-out - stamping the refresh
    // with it (rather than the lagged "account-a") is what lets the clearing
    // commit land instead of being discarded by its own identity guard.
    expect(directory.refreshForEraCalls.map((era) => era.identity)).toEqual([
      null,
    ]);
    expect(directory.entries).toEqual([]);
  });
});

describe("HostRuntime cloud-verdict wiring", () => {
  it("forwards a cloud-verdict change and a new bearer without resending a held bearer", () => {
    const { runtime, provider } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const events: Array<"bearer" | "verdict"> = [];
    const stopBearer = runtime.hostClient.onBearerRotated(() => {
      events.push("bearer");
    });
    const stopVerdict = runtime.hostClient.onCloudVerdictChanged(() => {
      events.push("verdict");
    });

    try {
      runtime.start();
      provider.rotateCurrentBearer({
        userId: "user-1",
        bearerToken: "tok-1",
      });
      expect(events).toEqual([]);

      provider.announceCloudVerdictChanged();
      provider.rotateCurrentBearer({
        userId: "user-1",
        bearerToken: "tok-2",
      });
      expect(events).toEqual(["verdict", "bearer"]);
    } finally {
      stopBearer();
      stopVerdict();
      runtime.dispose();
    }
  });
});

describe("HostRuntime session-verified wiring", () => {
  // `onSessionVerified` is the third subscription `start()` installs (besides
  // `onChange` and `onBearerRotated`), and it is DRIVEN BY THE AUTH BOUNDARY
  // rather than by any transition this provider performs on its own -
  // `announceSessionVerified()` is the test-reachable stand-in for that
  // boundary call. Reusing the real `DefaultRequestContextProvider` (as the
  // rest of this file's `start()`/`dispose()` suite already does via
  // `buildRuntime`) rather than a hand-rolled fake means the era these probes
  // assert on is the SAME shape production wires through: `{ identity,
  // credentialGeneration }` read off the provider's own live context, not a
  // value this test invents.

  it("invalidates the in-flight refresh THEN refreshes for the announced era", () => {
    const { runtime, provider, directory } = buildRuntime({
      initialSignedIn: null,
    });

    runtime.start();
    // A live context is required: `announceSessionVerified()` is a no-op
    // while signed out (see its doc comment) - there is no session to have
    // been verified. Sign in first so there is one to announce for.
    signInProvider(provider, "user-1", "tok-1");
    // `signInProvider` above already drives `onChange`, which itself calls
    // `refreshForEra` and `invalidateInFlightRefresh` is untouched by it -
    // baseline past that unrelated cadence so this probe isolates the
    // `onSessionVerified` wiring alone.
    const invalidateBaseline = directory.invalidateInFlightRefreshCalls.count;
    const refreshForEraBaseline = directory.refreshForEraCalls.length;
    const orderBaseline = directory.callOrder.length;

    provider.announceSessionVerified();

    // Both fired...
    expect(directory.invalidateInFlightRefreshCalls.count).toBe(
      invalidateBaseline + 1,
    );
    expect(directory.refreshForEraCalls.length).toBe(refreshForEraBaseline + 1);
    // ...`refreshForEra` carrying the SAME era the provider emitted - the
    // live context's identity and the provider's current credential
    // generation, not a value re-derived from some other read.
    const announcedEra = directory.refreshForEraCalls[refreshForEraBaseline];
    if (announcedEra === undefined) {
      throw new Error("expected refreshForEra to have been called");
    }
    expect(announcedEra.identity).toBe("user-1");
    expect(announcedEra.credentialGeneration).toBe(
      provider.getCredentialGeneration(),
    );
    // Ordering, pinned on the fake's single ordered log: the invalidation
    // must land BEFORE the refresh it clears the way for. Swapping the two
    // lines in `HostRuntime`'s handler reverses this sequence.
    expect(directory.callOrder.slice(orderBaseline)).toEqual([
      "invalidate",
      "refreshForEra",
    ]);
  });

  it("dispose() unsubscribes: a later announcement reaches the directory no further", () => {
    const { runtime, provider, directory } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });

    runtime.start();
    runtime.dispose();

    const invalidateBaseline = directory.invalidateInFlightRefreshCalls.count;
    const refreshForEraBaseline = directory.refreshForEraCalls.length;

    // The provider itself is NOT disposed here (only the runtime is), so this
    // exercises the runtime's unsubscribe specifically: `current()` still
    // holds the live context `start()` applied, `announceSessionVerified()`
    // would fire normally on ANY still-registered listener, and the only
    // reason nothing lands on the directory is that `dispose()` already
    // called the disposer `onSessionVerified(...)` returned.
    provider.announceSessionVerified();

    expect(directory.invalidateInFlightRefreshCalls.count).toBe(
      invalidateBaseline,
    );
    expect(directory.refreshForEraCalls.length).toBe(refreshForEraBaseline);
  });
});

describe("HostRuntime host-token era lifecycle", () => {
  function deferred<T>(): {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
  } {
    let resolve = (_value: T): void => undefined;
    const promise = new Promise<T>((resolvePromise) => {
      resolve = resolvePromise;
    });
    return { promise, resolve };
  }

  it("does not report a renewal that answers after sign-out", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const renewal = deferred<HostTokenRenewal>();
    const renew = vi
      .spyOn(runnerHost.hostTokens, "renew")
      .mockReturnValue(renewal.promise);
    const forgetUser = vi.spyOn(runnerHost.hostTokens, "forgetUser");

    try {
      runtime.start();
      runnerHost.setLocalHost({
        hostId: "era-runtime-local",
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "0.0.0-mock",
        pid: 123,
        systemHostName: "era-runtime-local",
        displayName: "era-runtime-local",
        availability: "available",
      });
      provider.rotateCurrentBearer({
        userId: "user-1",
        bearerToken: "tok-2",
      });
      expect(renew).toHaveBeenCalledWith("user-1", ["era-runtime-local"]);

      provider.signOut();
      await vi.waitFor(() => expect(forgetUser).toHaveBeenCalledWith("user-1"));
      renewal.resolve({ kind: "renewed", delayed: [] });
      await renewal.promise;

      expect(hostTokenRenewals).toEqual([]);
    } finally {
      runtime.dispose();
    }
  });

  it("publishes only the newer renewal's verdict for a host when the older renewal answers last", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const older = deferred<HostTokenRenewal>();
    const newer = deferred<HostTokenRenewal>();
    const renew = vi
      .spyOn(runnerHost.hostTokens, "renew")
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    try {
      runtime.start();
      runnerHost.setLocalHost({
        hostId: "era-runtime-local",
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "0.0.0-mock",
        pid: 123,
        systemHostName: "era-runtime-local",
        displayName: "era-runtime-local",
        availability: "available",
      });
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-3" });
      expect(renew).toHaveBeenCalledTimes(2);

      newer.resolve({ kind: "renewed", delayed: [] });
      await newer.promise;
      older.resolve({ kind: "renewed", delayed: ["era-runtime-local"] });
      await older.promise;

      expect(hostTokenRenewals).toEqual([
        { hostId: "era-runtime-local", delayed: false },
      ]);
    } finally {
      runtime.dispose();
    }
  });

  function remoteSessionStandIn(): IRemoteSession<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  > {
    return {
      start: vi.fn(),
      isClosed: () => false,
      isReady: () => true,
      isSilentFor: () => false,
      sendUnary: vi.fn(() => Promise.reject(new Error("not exercised"))),
      forceReconnect: vi.fn(),
      redialIfWaiting: vi.fn(),
      subscribe: vi.fn(() => {
        throw new Error("not exercised");
      }),
      subscribeAtVersion: vi.fn(() => {
        throw new Error("not exercised");
      }),
      subscribeWithParamsProvider: vi.fn(() => {
        throw new Error("not exercised");
      }),
      subscribeWithParamsProviderAtVersion: vi.fn(() => {
        throw new Error("not exercised");
      }),
      notifyBearerRotated: vi.fn(),
      notifyCloudVerdictChanged: vi.fn(),
      wake: vi.fn(),
      onClosed: () => () => undefined,
      subscribeAvailabilityRecovered: () => () => undefined,
      subscribeReadinessLost: () => () => undefined,
      isHostAttached: () => true,
      subscribeHostAttached: () => () => undefined,
      getMethodSupport: () => "supported",
      getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
      subscribeMethodSupport: () => () => undefined,
      noiseSuite: () => null,
      terminalFatal: () => null,
      close: vi.fn(),
    };
  }

  /** A connection `userId` holds to `hostId`, as another surface of the app would. */
  function holdConnection(userId: string, hostId: string): void {
    acquireRemoteSession(
      {
        context: null,
        hostId,
        userId,
        hostPublicKey: staticKeyHex(hostId),
        hostPqPublicKey: null,
        relayAttachUrl: `wss://relay.test/${hostId}`,
        authRecovery: "revalidate",
        authEpoch: "lease-1",
        openAuth: "session-grant-or-sign-in",
        localGeneration: "",
      },
      { proactiveWakeEligible: false },
      remoteSessionStandIn,
    );
  }

  function useLocalHost(runnerHost: MockRunnerHost): void {
    runnerHost.setLocalHost({
      hostId: "era-runtime-local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-mock",
      pid: 123,
      systemHostName: "era-runtime-local",
      displayName: "era-runtime-local",
      availability: "available",
    });
  }

  it.each([
    { hostId: "pool", ready: false },
    { hostId: "another-pool", ready: true },
  ])(
    "renews only the registry host on rotation with a pool session (ready=$ready)",
    async ({ hostId, ready }) => {
      const { runtime, provider, runnerHost } = buildRuntime({
        initialSignedIn: { userId: "user-1", bearer: "tok-1" },
      });
      const tokens = runnerHost.hostTokens;
      const renew = vi.spyOn(tokens, "renew");
      const requests: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input) => {
          requests.push(new URL(String(input)).pathname);
          return Response.json({
            session_grant: unsignedJwt({
              iat: Math.floor(Date.now() / 1000),
              exp: Math.floor(Date.now() / 1000) + 3600,
            }),
            session_grant_expires_in: 3600,
          });
        }),
      );
      try {
        runtime.start();
        tokens.bindSignIn(() => "tok-2");
        holdConnection("user-1", "live-host");
        acquireRemoteSession(
          {
            context: null,
            hostId,
            userId: "user-1",
            hostPublicKey: "",
            hostPqPublicKey: null,
            relayAttachUrl: "wss://pool.test",
            authRecovery: "revalidate",
            authEpoch: "lease-1",
            openAuth: "pool-bearer",
            localGeneration: "",
          },
          { proactiveWakeEligible: false },
          () => ({ ...remoteSessionStandIn(), isReady: () => ready }),
        );

        provider.rotateCurrentBearer({
          userId: "user-1",
          bearerToken: "tok-2",
        });
        await renew.mock.results[0]?.value;
        expect(requests).toEqual(["/api/v3/hosts/live-host/session-grant"]);
        expect(tokens.current("user-1", "live-host")).not.toBeNull();
      } finally {
        runtime.dispose();
        retireAllRemoteSessions();
        vi.unstubAllGlobals();
      }
    },
  );

  it("delays this computer and each host with a live connection when the sign-in's renewal cannot reach authn, and no other host", () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    try {
      runtime.start();
      useLocalHost(runnerHost);
      holdConnection("user-1", "live-host");
      holdConnection("user-2", "another-persons-host");

      provider.announceBearerRenewalDelayed();

      expect(
        hostTokenRenewals.toSorted((a, b) => a.hostId.localeCompare(b.hostId)),
      ).toEqual([
        { hostId: "era-runtime-local", delayed: true },
        { hostId: "live-host", delayed: true },
      ]);
    } finally {
      runtime.dispose();
      retireAllRemoteSessions();
    }
  });

  it("reports a delayed host that is no longer in use as not delayed once the sign-in is renewed", () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    vi.spyOn(runnerHost.hostTokens, "renew").mockResolvedValue({
      kind: "renewed",
      delayed: [],
    });
    try {
      runtime.start();
      holdConnection("user-1", "live-host");
      provider.announceBearerRenewalDelayed();
      retireAllRemoteSessions();
      hostTokenRenewals.length = 0;

      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });

      expect(hostTokenRenewals).toEqual([
        { hostId: "live-host", delayed: false },
      ]);
    } finally {
      runtime.dispose();
      retireAllRemoteSessions();
    }
  });

  it("keeps a computer delayed by its own renewal through the next sign-in renewal, until its own next renewal answers", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const first = deferred<HostTokenRenewal>();
    const second = deferred<HostTokenRenewal>();
    vi.spyOn(runnerHost.hostTokens, "renew")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    try {
      runtime.start();
      useLocalHost(runnerHost);
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });
      first.resolve({ kind: "renewed", delayed: ["era-runtime-local"] });
      await first.promise;
      expect(hostTokenRenewals).toEqual([
        { hostId: "era-runtime-local", delayed: true },
      ]);

      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-3" });
      expect(hostTokenRenewals).toHaveLength(1);

      second.resolve({ kind: "renewed", delayed: [] });
      await second.promise;
      expect(hostTokenRenewals).toEqual([
        { hostId: "era-runtime-local", delayed: true },
        { hostId: "era-runtime-local", delayed: false },
      ]);
    } finally {
      runtime.dispose();
    }
  });

  const LOCAL = "era-runtime-local";

  it("keeps a computer delayed by its own renewal through a failed and then renewed sign-in, until its own next renewal answers", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const first = deferred<HostTokenRenewal>();
    const next = deferred<HostTokenRenewal>();
    vi.spyOn(runnerHost.hostTokens, "renew")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise);
    try {
      runtime.start();
      useLocalHost(runnerHost);
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });
      first.resolve({ kind: "renewed", delayed: [LOCAL] });
      await first.promise;
      provider.announceBearerRenewalDelayed();
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-3" });

      // The answer, the failed sign-in renewal, and the end of that delay each
      // report the computer delayed: its own delay still holds at the third.
      expect(hostTokenRenewals).toEqual([
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
      ]);

      next.resolve({ kind: "renewed", delayed: [] });
      await next.promise;

      expect(hostTokenRenewals).toEqual([
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: false },
      ]);
    } finally {
      runtime.dispose();
    }
  });

  it("keeps a computer whose own renewal answers delayed during a failed sign-in renewal delayed after the sign-in is renewed, until its next own renewal answers", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const pending = deferred<HostTokenRenewal>();
    const next = deferred<HostTokenRenewal>();
    vi.spyOn(runnerHost.hostTokens, "renew")
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(next.promise);
    try {
      runtime.start();
      useLocalHost(runnerHost);
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });
      provider.announceBearerRenewalDelayed();
      pending.resolve({ kind: "renewed", delayed: [LOCAL] });
      await pending.promise;
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-3" });

      // The failed sign-in renewal, the answer that arrives under it (reported
      // delayed again: a blocking state may have hidden the first), and the end
      // of the sign-in's delay while the computer's own delay holds.
      expect(hostTokenRenewals).toEqual([
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
      ]);

      next.resolve({ kind: "renewed", delayed: [] });
      await next.promise;

      expect(hostTokenRenewals).toEqual([
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: false },
      ]);
    } finally {
      runtime.dispose();
    }
  });

  it("starts a person who signs in again with no delay of their own: the renewed sign-in ends the one it caused", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const earlier = deferred<HostTokenRenewal>();
    const unanswered = deferred<HostTokenRenewal>();
    vi.spyOn(runnerHost.hostTokens, "renew")
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(unanswered.promise);
    try {
      runtime.start();
      useLocalHost(runnerHost);
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });
      earlier.resolve({ kind: "renewed", delayed: [LOCAL] });
      await earlier.promise;
      provider.signOut();
      signInProvider(provider, "user-1", "tok-3");

      provider.announceBearerRenewalDelayed();
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-4" });

      expect(hostTokenRenewals).toEqual([
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: true },
        { hostId: LOCAL, delayed: false },
      ]);
    } finally {
      runtime.dispose();
    }
  });

  it("keeps the delay when a computer-token renewal that began before the failed sign-in renewal answers after it", async () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const earlier = deferred<HostTokenRenewal>();
    vi.spyOn(runnerHost.hostTokens, "renew").mockReturnValue(earlier.promise);
    try {
      runtime.start();
      useLocalHost(runnerHost);
      provider.rotateCurrentBearer({ userId: "user-1", bearerToken: "tok-2" });
      provider.announceBearerRenewalDelayed();

      earlier.resolve({ kind: "renewed", delayed: [] });
      await earlier.promise;

      // The failed sign-in renewal, then the earlier answer reported with that
      // delay still in force: the repeat is ignored by the setter.
      expect(hostTokenRenewals).toEqual([
        { hostId: "era-runtime-local", delayed: true },
        { hostId: "era-runtime-local", delayed: true },
      ]);
    } finally {
      runtime.dispose();
    }
  });

  it("reports nothing for an announcement after dispose", () => {
    const { runtime, provider, runnerHost, hostTokenRenewals } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    runtime.start();
    useLocalHost(runnerHost);
    runtime.dispose();

    provider.announceBearerRenewalDelayed();

    expect(hostTokenRenewals).toEqual([]);
  });

  it("forgets the current user's host tokens from the request-context sign-out", async () => {
    const { runtime, provider, runnerHost } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const forgetUser = vi.spyOn(runnerHost.hostTokens, "forgetUser");

    try {
      runtime.start();
      provider.signOut();

      await vi.waitFor(() => expect(forgetUser).toHaveBeenCalledTimes(1));
      expect(forgetUser).toHaveBeenCalledWith("user-1");
    } finally {
      runtime.dispose();
    }
  });

  it("forgets A when sign-out and sign-in arrive before the initial read settles", async () => {
    const { runtime, provider, runnerHost } = buildRuntime({
      initialSignedIn: { userId: "user-1", bearer: "tok-1" },
    });
    const forgetUser = vi.spyOn(runnerHost.hostTokens, "forgetUser");

    try {
      runtime.start();
      provider.signOut();
      signInProvider(provider, "user-1", "tok-2");

      await vi.waitFor(() => expect(forgetUser).toHaveBeenCalledTimes(1));
      expect(forgetUser).toHaveBeenCalledWith("user-1");
      expect(runnerHost.hostTokens.era("user-1")).toBe(1);
    } finally {
      runtime.dispose();
    }
  });
});

describe("HostRuntime host-token renewal across a sign-in rotation", () => {
  const USER_ID = "rotation-user";
  const RELAY_HOST_ID = "rotation-relay-computer";
  const AUTHN = "http://localhost:5005";

  function jsonResponse(value: unknown): Response {
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // `heldSecond`: authn issues the renewal's first mint in the second it
  // issued the held token, so the two differ only in when they end.
  // `offersUpdate`: the host offers `credentialUpdate` to a session opened on
  // a host-only token, as staging does; production (`host-v1.5.4`) does not.
  async function carriesTheRenewal(
    heldSecond: boolean,
    offersUpdate: boolean,
  ): Promise<void> {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    retireAllRemoteSessions();
    // Authn caps a host-only token at the sign-in's end, so the held token
    // and the sign-in fall due for renewal at the same instant.
    const startSeconds = Math.floor(Date.now() / 1000);
    const outgoingEnd =
      startSeconds + (DEFAULT_REFRESH_LEAD_MS + 120_000) / 1000;
    const outgoingSignIn = unsignedJwt({ exp: outgoingEnd, jti: "outgoing" });
    const incomingSignIn = unsignedJwt({
      exp: startSeconds + 4 * 3600,
      jti: "incoming",
    });
    let currentSignIn = outgoingSignIn;
    const issueHostToken = (
      signIn: string,
      jti: string,
      issuedAt: number,
    ): string => {
      const signInEnd = (readAccessTokenExpiryMs(signIn) ?? 0) / 1000;
      return unsignedJwt({
        iat: issuedAt,
        exp: Math.min(signInEnd, Math.floor(Date.now() / 1000) + 3600),
        jti,
      });
    };
    const heldToken = issueHostToken(outgoingSignIn, "held", startSeconds);
    const mints: string[] = [];
    const attachGrants: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const signIn = (headers.get("Authorization") ?? "").replace(
          "Bearer ",
          "",
        );
        if (url.endsWith(`/${RELAY_HOST_ID}/attach-grant`)) {
          const grant =
            attachGrants.length === 0
              ? heldToken
              : issueHostToken(
                  signIn,
                  `attach-${attachGrants.length + 1}`,
                  Math.floor(Date.now() / 1000),
                );
          attachGrants.push(grant);
          return jsonResponse({
            grant: "relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: grant,
            session_grant_expires_in:
              (readAccessTokenExpiryMs(grant) ?? 0) / 1000 - Date.now() / 1000,
          });
        }
        if (!url.endsWith(`/${RELAY_HOST_ID}/session-grant`))
          return new Response("unexpected", { status: 503 });
        mints.push(signIn);
        const token = issueHostToken(
          signIn,
          `minted-${mints.length}`,
          heldSecond && mints.length === 1
            ? startSeconds
            : Math.floor(Date.now() / 1000),
        );
        return jsonResponse({
          session_grant: token,
          session_grant_expires_in:
            (readAccessTokenExpiryMs(token) ?? 0) / 1000 - Date.now() / 1000,
        });
      }),
    );
    const { runtime, provider, runnerHost } = buildRuntime({
      initialSignedIn: { userId: USER_ID, bearer: outgoingSignIn },
    });
    const tokens = runnerHost.hostTokens;
    tokens.bindSignIn((userId) => (userId === USER_ID ? currentSignIn : null));
    await tokens.adopt(
      USER_ID,
      RELAY_HOST_ID,
      { token: heldToken, expiresAtMs: outgoingEnd * 1000 },
      tokens.era(USER_ID),
      () => true,
    );
    const relayPeer = new RemoteMuxTestPeer();
    relayPeer.optionalRpcManifest = {
      "worktree.getBinding": { major: 1, minor: 0 },
    };
    relayPeer.openAckCapabilities = offersUpdate
      ? [SESSION_CAPABILITY_CREDENTIAL_UPDATE]
      : [];
    const transportOptions: CreateRemoteTransportOptions<
      typeof hostRpcRegistry,
      typeof hostStreamRpcRegistry
    > = {
      registration: undefined,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId: RELAY_HOST_ID,
      userId: USER_ID,
      relayAttachUrl: "wss://relay.test/attach",
      authnBaseUrl: AUTHN,
      hostPublicKey: relayPeer.hostPublicKey,
      hostPqPublicKey: relayPeer.hostPqPublicKeyWire,
      bearer: () => provider.current()?.credentials ?? null,
      hostTokens: tokens,
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: relayPeer.factory,
      requestId: () => "rotation-relay-request",
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      proactiveWakeEligible: false,
    };
    const remote = createRemoteHostTransport(transportOptions);
    if (remote === null) throw new Error("relay transport did not build");
    // The sign-in refresh is in flight for a while, as a refresh against
    // authn is, before it rotates the bearer the way the auth service does.
    const refreshes = createProactiveRefreshScheduler<NodeJS.Timeout>({
      getToken: () => currentSignIn,
      revalidate: async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        currentSignIn = incomingSignIn;
        provider.rotateCurrentBearer({
          userId: USER_ID,
          bearerToken: incomingSignIn,
        });
      },
      now: () => Date.now(),
      setTimer: (handler, ms) => setTimeout(handler, ms),
      clearTimer: (handle) => {
        clearTimeout(handle);
      },
      leadMs: DEFAULT_REFRESH_LEAD_MS,
      minDelayMs: DEFAULT_REFRESH_MIN_DELAY_MS,
      onDiagnostic: null,
    });

    try {
      runtime.start();
      remote.session.start();
      await vi.waitFor(() => expect(remote.session.isReady()).toBe(true));
      refreshes.start();

      await vi.advanceTimersByTimeAsync(130_000);
      // A token every host keeps over the held one: a later issue second.
      const minted = heldSecond
        ? [incomingSignIn, incomingSignIn]
        : [incomingSignIn];
      await vi.waitFor(() => expect(mints).toEqual(minted));
      const renewed = tokens.current(USER_ID, RELAY_HOST_ID)?.token ?? "";
      expect(readAccessTokenExpiryMs(renewed)).toBeGreaterThan(
        Date.now() + 50 * 60_000,
      );
      // A host that offers an update took the renewed token over the one the
      // session opened on; one that offers none holds that one until it ends.
      await vi.waitFor(() =>
        expect(relayPeer.credentialUpdates).toEqual(
          offersUpdate ? [{ bearer: renewed }] : [],
        ),
      );
      expect(relayPeer.heldCredential).toBe(offersUpdate ? renewed : heldToken);
      // Issued a later second than the opening token, the renewal wins the
      // ordering used by hosts that accept live updates.
      expect(
        readHostTokenOrderClaims(renewed)?.issuedAtSeconds ?? 0,
      ).toBeGreaterThan(
        readHostTokenOrderClaims(heldToken)?.issuedAtSeconds ?? 0,
      );
      if (!offersUpdate) {
        // A host without updates admits the next session on its own grant.
        remote.session.close();
        retireAllRemoteSessions();
        const reopened = createRemoteHostTransport(transportOptions);
        if (reopened === null) throw new Error("relay transport did not build");
        reopened.session.start();
        await vi.waitFor(() => expect(reopened.session.isReady()).toBe(true));
        expect(relayPeer.openCount).toBe(2);
        expect(attachGrants).toHaveLength(2);
        expect(relayPeer.heldCredential).toBe(attachGrants[1]);
        expect(relayPeer.heldCredential).not.toBe(heldToken);
        expect(relayPeer.heldCredential).not.toBe(renewed);
        reopened.session.close();
        return;
      }

      // Past the outgoing sign-in's end, and short of the renewed token's
      // own due time, the host ends the session once the credential it holds
      // ends, and serves each request only on one still held: every request
      // is answered on the renewed token, on the one connection, and nothing
      // more is minted or pushed.
      const lease = provider.current()?.credentials;
      if (lease === undefined) throw new Error("signed out");
      const options: HostRequestOptions = {
        idempotencyKey: null,
        authority: {
          endpoint: {
            hostId: RELAY_HOST_ID,
            websocketUrl: "wss://relay.test/attach",
          },
          bearer: lease,
          abortSignal: new AbortController().signal,
        },
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      };
      const binding = { binding: null, missingWorktreePaths: [] };
      relayPeer.answerUnary = (method) =>
        method === "worktree.getBinding" ? binding : undefined;
      const pastOutgoingEnd = outgoingEnd * 1000 + 5 * 60_000;
      while (Date.now() < pastOutgoingEnd) {
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(
          remote.messenger.request(
            "worktree.getBinding",
            { epicId: "epic-1", ownerId: USER_ID, ownerKind: "chat" },
            options,
          ),
        ).resolves.toEqual(binding);
      }
      expect(relayPeer.servedOn.length).toBeGreaterThan(5);
      expect(new Set(relayPeer.servedOn)).toEqual(new Set([renewed]));
      expect(remote.session.isReady()).toBe(true);
      expect(mints).toEqual(minted);
      expect(relayPeer.credentialUpdates).toHaveLength(1);
      expect(relayPeer.openCount).toBe(1);
      expect(relayPeer.closeReasons).toEqual([]);
      expect(relayPeer.errors).toEqual([]);
    } finally {
      refreshes.stop();
      remote.session.close();
      runtime.dispose();
      retireAllRemoteSessions();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  }

  it("mints each live host once, with the new sign-in, when its renewal falls due as the sign-in refreshes, and the relay session carries the long token past the old end", async () => {
    await carriesTheRenewal(false, true);
  });

  it("mints once more, a second on, when authn issues the renewal in the held token's second, so a staging host that never orders by the end keeps the long token past the old end", async () => {
    await carriesTheRenewal(true, true);
  });

  it("retains the later-second renewal and mints a new grant for the next open when a production host offers no updates", async () => {
    await carriesTheRenewal(true, false);
  });
});
