import { describe, expect, it } from "vitest";
import { NO_SERVING_PEER_DECISION } from "../host-rpc-routing";
import { z } from "zod";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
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
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "../mock/mock-host-directory";
import { MockHostMessenger } from "../mock/mock-host-messenger";
import { MockRunnerHost } from "../mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";
import type { RpcSchedulingPolicy } from "../rpc-scheduling-policy";

/**
 * THE ACTIVATION FAN-OUT SEAM (redesign D17 / P2.1).
 *
 * Changing the effective host must leave pinned requests and query scopes
 * alone. Use the real runtime, request coordinator and binding registry
 * together so an abort crossing those boundaries is observable.
 */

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

/** The host a surface stays PINNED to across the activation. */
const HOST_A = mockLocalHostEntry;
/** The host the user activates. */
const HOST_B = mockRemoteHostEntry;

interface Deferred {
  readonly promise: Promise<{ pong: true }>;
  settle(): void;
}

function createDeferred(): Deferred {
  let settle: () => void = () => undefined;
  const promise = new Promise<{ pong: true }>((resolve) => {
    settle = () => {
      resolve({ pong: true });
    };
  });
  return { promise, settle };
}

class RecordingInvalidator implements IHostQueryInvalidator {
  readonly invalidateCalls: Array<{
    readonly hostId: string | null;
    readonly options: HostQueryInvalidationOptions;
  }> = [];
  readonly cancelCalls: Array<string | null> = [];

  invalidateHostScope(
    hostId: string | null,
    options: HostQueryInvalidationOptions,
  ): void {
    this.invalidateCalls.push({ hostId, options });
  }

  readonly cancelHostScope = (hostId: string | null): Promise<void> => {
    this.cancelCalls.push(hostId);
    return Promise.resolve();
  };
}

// A fake selection API would let tests drive events the runtime never sees.
class FanOutDirectory implements IHostDirectoryService {
  entries: HostDirectoryEntry[] = [HOST_A, HOST_B];

  async list(): Promise<readonly HostDirectoryEntry[]> {
    return this.entries;
  }

  findById(hostId: string): HostDirectoryEntry | null {
    return this.entries.find((entry) => entry.hostId === hostId) ?? null;
  }

  async refresh(): Promise<readonly HostDirectoryEntry[]> {
    return this.entries;
  }

  async refreshForEra(_era: AuthEra): Promise<readonly HostDirectoryEntry[]> {
    return this.entries;
  }

  invalidateInFlightRefresh(): void {
    return;
  }
}

interface FanOutFixture {
  readonly runtime: HostRuntime<typeof registry>;
  readonly directory: FanOutDirectory;
  readonly invalidator: RecordingInvalidator;
  readonly messenger: MockHostMessenger<typeof registry>;
  readonly pending: Deferred[];
  readonly hostTokenRenewals: Array<{
    readonly hostId: string;
    readonly delayed: boolean;
  }>;
}

function buildFanOutFixture(): FanOutFixture {
  const provider = new DefaultRequestContextProvider({ origin: "renderer" });
  const fixture = createAuthenticatedUserFixture(undefined);
  const user: AuthenticatedUser = {
    ...fixture,
    user: { ...fixture.user, id: "user-1" },
  };
  provider.setSignedIn({
    user,
    bearerToken: "tok-1",
    operationId: undefined,
    externalAbortSignal: undefined,
  });

  const directory = new FanOutDirectory();
  const invalidator = new RecordingInvalidator();
  const pending: Deferred[] = [];
  const messenger = new MockHostMessenger<typeof registry>({
    registry,
    // Every call parks until the test settles it, so a request is genuinely
    // IN FLIGHT while the activation lands - the only state in which an abort
    // is observable at all.
    handlers: {
      "host.ping": () => {
        const deferred = createDeferred();
        pending.push(deferred);
        return deferred.promise;
      },
    },
    requestId: () => "req-1",
  });
  const hostTokenRenewals: FanOutFixture["hostTokenRenewals"] = [];
  const runtime = new HostRuntime({
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: directory.entries,
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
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
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    // Use the real coordinator to catch any unintended abort of a pin.
    requestCoordinator: null,
    // These cases are about the activation seam itself; the registry's own
    // behavior is pinned next door in `host-connection-registry.test.ts`.
    connectionRegistry: null,
  });
  runtime.start();
  return {
    runtime,
    directory,
    invalidator,
    messenger,
    pending,
    hostTokenRenewals,
  };
}

/**
 * HOW AN ACTIVATION IS MODELLED HERE, after P4.2.
 *
 * The GUI owns selection and must test that switching hosts sweeps no
 * query scopes. Here we can test requester independence by resolving a
 * requester for B while a surface stays pinned to A.
 */
describe("activation fan-out", () => {
  it("leaves a pinned surface's in-flight request untouched when another host becomes effective", async () => {
    const { runtime, pending } = buildFanOutFixture();
    const pinnedToA = runtime.hostClient.createRequester(HOST_A);

    const inFlight = pinnedToA.request("host.ping", {});
    expect(pending).toHaveLength(1);

    expect(
      runtime.hostClient
        .createRequesterForHostId(HOST_B.hostId)
        .getActiveHostId(),
    ).toBe(HOST_B.hostId);

    pending[0]?.settle();
    await expect(inFlight).resolves.toEqual({ pong: true });
  });

  it("keeps serving a host nothing is pointing at: a NEW request still reaches it", async () => {
    const { runtime, messenger, pending } = buildFanOutFixture();
    const pinnedToA = runtime.hostClient.createRequester(HOST_A);

    const afterDeselect = pinnedToA.request("host.ping", {});
    pending[0]?.settle();
    await expect(afterDeselect).resolves.toEqual({ pong: true });
    expect(messenger.calls).toHaveLength(1);
    expect(messenger.calls[0]?.authority.endpoint.hostId).toBe(HOST_A.hostId);
    expect(messenger.calls[0]?.authority.endpoint.websocketUrl).toBe(
      HOST_A.websocketUrl,
    );
  });

  it("cancels a pinned surface's own read, not whichever host is effective", async () => {
    const { runtime, pending } = buildFanOutFixture();
    const pinnedToA = runtime.hostClient.createRequester(HOST_A);

    const inFlight = pinnedToA.request("host.ping", {});
    expect(pending).toHaveLength(1);

    // The coordinator keys cancellation on `(hostId, userId, method, params)`.
    // The host id must come from the pin even when the window selects B.
    pinnedToA.cancelActiveRead("host.ping", {});
    await expect(inFlight).rejects.toThrow();
  });

  it("resolves the window-global client from the effective host id, and pins what it resolved", async () => {
    const { runtime, messenger, pending } = buildFanOutFixture();

    // What a window-global consumer holds for one paint: the effective host
    // id, resolved through the same requester mechanism a pin uses.
    const whileAIsEffective = runtime.hostClient.createRequesterForHostId(
      HOST_A.hostId,
    );
    expect(whileAIsEffective.getActiveHostId()).toBe(HOST_A.hostId);

    // A retained requester still addresses A. A new render can resolve B
    // independently.
    const inFlight = whileAIsEffective.request("host.ping", {});
    pending[0]?.settle();
    await expect(inFlight).resolves.toEqual({ pong: true });
    expect(messenger.calls[0]?.authority.endpoint.hostId).toBe(HOST_A.hostId);

    expect(
      runtime.hostClient
        .createRequesterForHostId(HOST_B.hostId)
        .getActiveHostId(),
    ).toBe(HOST_B.hostId);
  });

  it("answers ∅ and an unresolved row exactly as an unbound client always did", async () => {
    const { runtime } = buildFanOutFixture();

    const empty = runtime.hostClient.createRequesterForHostId(null);
    expect(empty.getActiveHostId()).toBe(null);
    expect(empty.getActiveHost()).toBe(null);
    await expect(empty.request("host.ping", {})).rejects.toThrow(
      /without an active host/,
    );

    // Consumers see the same null host for an unresolved id and no selection.
    const unresolved =
      runtime.hostClient.createRequesterForHostId("nobody-here");
    expect(unresolved.getActiveHostId()).toBe(null);
    await expect(unresolved.request("host.ping", {})).rejects.toThrow(
      /without an active host/,
    );
  });
});
