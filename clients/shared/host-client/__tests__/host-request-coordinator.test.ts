import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  defineRpcContract,
  defineUpgradePath,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type {
  HostRequestAuthority,
  RequestOfMethod,
  ResponseOfMethod,
} from "../../host-transport/host-messenger";
import {
  HostRequestControlFlowError,
  HostRequestCoordinator,
  type HostRequestAuthorityDomain,
} from "../host-request-coordinator";
import type { RpcSchedulingPolicy } from "../rpc-scheduling-policy";
import { HostClient, type IHostQueryInvalidator } from "../host-client";
import { MockHostMessenger } from "../mock/mock-host-messenger";
import { mockLocalHostEntry } from "../mock/mock-host-directory";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";

const latestRead = defineRpcContract({
  method: "latest.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({
    path: z.string().transform((value) => value.trim()),
    optional: z.string().optional(),
    values: z.array(z.string().nullable().optional()).optional(),
  }),
  responseSchema: z.object({ value: z.string() }),
});

const fifoCommand = defineRpcContract({
  method: "fifo.command",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ value: z.number() }),
  responseSchema: z.object({ value: z.string() }),
});

const joinAwait = defineRpcContract({
  method: "join.await",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ session: z.string() }),
  responseSchema: z.object({ value: z.string() }),
});

const rawRead = defineRpcContract({
  method: "raw.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ payload: z.unknown() }),
  responseSchema: z.object({ value: z.string() }),
});

const callerReadV10 = defineRpcContract({
  method: "caller.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ id: z.string() }),
  responseSchema: z.object({ value: z.string() }),
});

const callerReadV11 = defineRpcContract({
  method: "caller.read",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: z.object({ id: z.string() }),
  responseSchema: z.object({
    value: z.string(),
    detail: z.string().optional(),
  }),
});

const callerReadUpgradeV10ToV11 = defineUpgradePath<
  typeof callerReadV10,
  typeof callerReadV11
>({
  from: callerReadV10.schemaVersion,
  to: callerReadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

const registry = defineVersionedRpcRegistry({
  "latest.read": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: latestRead, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "fifo.command": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: fifoCommand, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "join.await": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: joinAwait, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "raw.read": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: rawRead, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
  "caller.read": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: callerReadV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: callerReadV11,
          upgradeFromPreviousVersion: callerReadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
});

const schedulingPolicy: RpcSchedulingPolicy<typeof registry> = {
  modeFor: (method) => {
    if (method === "fifo.command") return "fifo";
    if (method === "join.await") return "join";
    return "latest";
  },
  joinResponseTimeoutMs: (method) => (method === "join.await" ? 1_000 : null),
};

type Deferred<Value> = {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
  reject(reason: unknown): void;
};

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: (value: Value) => void = () => undefined;
  let rejectPromise: (reason: unknown) => void = () => undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve: resolvePromise,
    reject: rejectPromise,
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function authority(hostId: string, userId: string): HostRequestAuthority {
  return {
    endpoint: { hostId, websocketUrl: `ws://${hostId}.invalid/rpc` },
    bearer: {
      getBearerToken: () => "bearer",
      identity: { userId },
    },
    abortSignal: new AbortController().signal,
  };
}

function domain(label: string): HostRequestAuthorityDomain {
  return { bindingToken: { label }, requestContext: { label } };
}

function submit<Method extends keyof typeof registry & string>(
  coordinator: HostRequestCoordinator<typeof registry>,
  method: Method,
  params: RequestOfMethod<typeof registry, Method>,
  requestAuthority: HostRequestAuthority,
  authorityDomain: HostRequestAuthorityDomain,
  execute: (
    requestAuthority: HostRequestAuthority,
  ) => Promise<ResponseOfMethod<typeof registry, Method>>,
): Promise<ResponseOfMethod<typeof registry, Method>> {
  return coordinator.request({
    hostId: requestAuthority.endpoint.hostId,
    userId: requestAuthority.bearer.identity.userId,
    method,
    params,
    authority: requestAuthority,
    authorityDomain,
    signal: undefined,
    execute,
  });
}

function makeCoordinator(): HostRequestCoordinator<typeof registry> {
  return new HostRequestCoordinator({ registry, schedulingPolicy });
}

describe("HostRequestCoordinator", () => {
  it.each([false, true])(
    "preserves providers.list scheduling with forced auth refresh %s",
    async (forceAuthRefresh) => {
      const coordinator = new HostRequestCoordinator({
        registry: hostRpcRegistry,
        schedulingPolicy: {
          modeFor: () => (forceAuthRefresh ? "fifo" : "latest"),
          joinResponseTimeoutMs: () => null,
        },
      });
      const requestAuthority = authority("host-a", "user-a");
      const authorityDomain = domain("same");
      const started: string[] = [];

      const send = (id: string) => {
        const reached = Promise.withResolvers<void>();
        const answer =
          Promise.withResolvers<
            ResponseOfMethod<typeof hostRpcRegistry, "providers.list">
          >();
        const result = coordinator.request({
          hostId: "host-a",
          userId: "user-a",
          method: "providers.list",
          params: { native: null, forceAuthRefresh },
          copyReadRetryId: forceAuthRefresh ? id : undefined,
          authority: requestAuthority,
          authorityDomain,
          signal: undefined,
          execute: () => {
            started.push(id);
            reached.resolve();
            return answer.promise;
          },
        });
        return { result, reached: reached.promise, answer };
      };

      const first = send("first");
      const second = send("second");
      const third = send("third");
      expect(started).toEqual(["first"]);
      first.answer.resolve({ providers: [], native: null });
      await second.reached;
      expect(started).toEqual(["first", "second"]);
      const secondAnswer = { providers: [], native: null };
      second.answer.resolve(secondAnswer);
      if (forceAuthRefresh) {
        await third.reached;
        third.answer.resolve({ providers: [], native: null });
        expect(started).toEqual(["first", "second", "third"]);
      } else {
        expect(await third.result).toBe(secondAnswer);
        expect(started).toEqual(["first", "second"]);
      }
      await Promise.all([first.result, second.result, third.result]);
      coordinator.dispose();
    },
  );

  it("isolates latest reads selected with different caller contracts", async () => {
    const coordinator = makeCoordinator();
    const legacy = deferred<{ value: string; detail?: string }>();
    const current = deferred<{ value: string; detail?: string }>();
    const started: string[] = [];
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");

    const legacyRequest = coordinator.request({
      hostId: "host-a",
      userId: "user-a",
      method: "caller.read",
      params: { id: "same" },
      callerContract: {
        fallbackWireVersions: [],
        callerVersion: { major: 1, minor: 0 },
        requiredHostMethodVersion: null,
      },
      authority: requestAuthority,
      authorityDomain: requestDomain,
      signal: undefined,
      execute: () => {
        started.push("1.0");
        return legacy.promise;
      },
    });
    const currentRequest = coordinator.request({
      hostId: "host-a",
      userId: "user-a",
      method: "caller.read",
      params: { id: "same" },
      callerContract: {
        fallbackWireVersions: [],
        callerVersion: { major: 1, minor: 1 },
        requiredHostMethodVersion: null,
      },
      authority: requestAuthority,
      authorityDomain: requestDomain,
      signal: undefined,
      execute: () => {
        started.push("1.1");
        return current.promise;
      },
    });

    try {
      expect(started).toEqual(["1.0", "1.1"]);
      legacy.resolve({ value: "legacy" });
      current.resolve({ value: "current", detail: "current-contract" });
      await expect(
        Promise.all([legacyRequest, currentRequest]),
      ).resolves.toEqual([
        { value: "legacy" },
        { value: "current", detail: "current-contract" },
      ]);
    } finally {
      coordinator.dispose();
    }
  });

  it("keeps raw latest concurrency at one and retains one sole tail during a storm", async () => {
    const coordinator = makeCoordinator();
    const first = deferred<{ value: string }>();
    const tail = deferred<{ value: string }>();
    const calls: Deferred<{ value: string }>[] = [];
    const execute = (): Promise<{ value: string }> => {
      const call = calls.length === 0 ? first : tail;
      calls.push(call);
      return call.promise;
    };
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");

    const p1 = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      requestAuthority,
      requestDomain,
      execute,
    );
    const p2 = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      requestAuthority,
      requestDomain,
      execute,
    );
    const p3 = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      requestAuthority,
      requestDomain,
      execute,
    );

    expect(calls).toHaveLength(1);
    first.resolve({ value: "first" });
    await flush();
    expect(calls).toHaveLength(2);
    tail.resolve({ value: "tail" });

    await expect(p1).resolves.toEqual({ value: "first" });
    await expect(p2).resolves.toEqual({ value: "tail" });
    await expect(p3).resolves.toEqual({ value: "tail" });
  });

  it("rejects every replaced latest tail waiter and starts only the replacement", async () => {
    const coordinator = makeCoordinator();
    const first = deferred<{ value: string }>();
    const replacement = deferred<{ value: string }>();
    const calls: Deferred<{ value: string }>[] = [];
    const execute = (): Promise<{ value: string }> => {
      const call = calls.length === 0 ? first : replacement;
      calls.push(call);
      return call.promise;
    };
    const oldAuthority = authority("host-a", "user-a");
    const oldDomain = domain("old");
    const newAuthority = authority("host-a", "user-a");
    const newDomain = domain("new");

    const active = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      oldAuthority,
      oldDomain,
      execute,
    );
    const oldTail1 = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      oldAuthority,
      oldDomain,
      execute,
    );
    const oldTail2 = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      oldAuthority,
      oldDomain,
      execute,
    );
    const newTail = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      newAuthority,
      newDomain,
      execute,
    );

    await expect(oldTail1).rejects.toMatchObject({
      reason: "authority-superseded",
    });
    await expect(oldTail2).rejects.toMatchObject({
      reason: "authority-superseded",
    });
    first.resolve({ value: "active" });
    await flush();
    expect(calls).toHaveLength(2);
    replacement.resolve({ value: "replacement" });

    await expect(active).resolves.toEqual({ value: "active" });
    await expect(newTail).resolves.toEqual({ value: "replacement" });
  });

  it("runs FIFO commands losslessly and in submission order", async () => {
    const coordinator = makeCoordinator();
    const results = [
      deferred<{ value: string }>(),
      deferred<{ value: string }>(),
      deferred<{ value: string }>(),
    ];
    const started: number[] = [];
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("fifo");

    const requests = [1, 2, 3].map((sequence) => {
      return submit(
        coordinator,
        "fifo.command",
        { value: 1 },
        requestAuthority,
        requestDomain,
        () => {
          started.push(sequence);
          return results[sequence - 1].promise;
        },
      );
    });

    expect(started).toEqual([1]);
    results[0].resolve({ value: "one" });
    await flush();
    expect(started).toEqual([1, 2]);
    results[1].resolve({ value: "two" });
    await flush();
    expect(started).toEqual([1, 2, 3]);
    results[2].resolve({ value: "three" });

    await expect(requests[0]).resolves.toEqual({ value: "one" });
    await expect(requests[1]).resolves.toEqual({ value: "two" });
    await expect(requests[2]).resolves.toEqual({ value: "three" });
    expect(started).toEqual([1, 2, 3]);
  });

  it("keeps an in-flight FIFO command running while aborting a superseded latest read", async () => {
    const coordinator = makeCoordinator();
    const fifoRaw = deferred<{ value: string }>();
    const latestRaw = deferred<{ value: string }>();
    const observed = {
      fifoAuthority: null as HostRequestAuthority | null,
      latestAuthority: null as HostRequestAuthority | null,
    };
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("transition-old");

    const fifoRequest = submit(
      coordinator,
      "fifo.command",
      { value: 1 },
      requestAuthority,
      requestDomain,
      (capturedAuthority) => {
        observed.fifoAuthority = capturedAuthority;
        return fifoRaw.promise;
      },
    );
    const latestRequest = submit(
      coordinator,
      "latest.read",
      { path: "/workspace" },
      requestAuthority,
      requestDomain,
      (capturedAuthority) => {
        observed.latestAuthority = capturedAuthority;
        return latestRaw.promise;
      },
    );

    coordinator.abortHost("host-a");

    expect(observed.fifoAuthority?.abortSignal.aborted).toBe(false);
    expect(observed.latestAuthority?.abortSignal.aborted).toBe(true);
    await expect(latestRequest).rejects.toMatchObject({
      reason: "authority-superseded",
    });

    fifoRaw.resolve({ value: "command-completed" });
    await expect(fifoRequest).resolves.toEqual({ value: "command-completed" });
    latestRaw.resolve({ value: "late" });
    await flush();
  });

  it("does not apply a delayed transition abort to a read submitted after its snapshot", async () => {
    const coordinator = makeCoordinator();
    const oldRaw = deferred<{ value: string }>();
    const currentRaw = deferred<{ value: string }>();
    const observed = {
      oldAuthority: null as HostRequestAuthority | null,
      currentAuthority: null as HostRequestAuthority | null,
    };
    const requestAuthority = authority("host-a", "user-a");
    const oldRequest = submit(
      coordinator,
      "latest.read",
      { path: "/before-transition" },
      requestAuthority,
      domain("old"),
      (capturedAuthority) => {
        observed.oldAuthority = capturedAuthority;
        return oldRaw.promise;
      },
    );

    const transition = coordinator.snapshotHostTransition("host-a");
    const currentRequest = submit(
      coordinator,
      "latest.read",
      { path: "/after-transition" },
      requestAuthority,
      domain("current"),
      (capturedAuthority) => {
        observed.currentAuthority = capturedAuthority;
        return currentRaw.promise;
      },
    );

    coordinator.abortHostTransition(transition);

    expect(observed.oldAuthority?.abortSignal.aborted).toBe(true);
    expect(observed.currentAuthority?.abortSignal.aborted).toBe(false);
    await expect(oldRequest).rejects.toMatchObject({
      reason: "authority-superseded",
    });

    currentRaw.resolve({ value: "current" });
    await expect(currentRequest).resolves.toEqual({ value: "current" });
    oldRaw.resolve({ value: "late" });
    await flush();
  });

  it("releases a cancelled active latest read so its held tail can fetch fresh data", async () => {
    const coordinator = makeCoordinator();
    const started: string[] = [];
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("query-cancellation");
    const active = submit(
      coordinator,
      "latest.read",
      { path: "/indicator" },
      requestAuthority,
      requestDomain,
      (capturedAuthority) => {
        started.push("active");
        return new Promise<{ value: string }>((_resolve, reject) => {
          capturedAuthority.abortSignal.addEventListener(
            "abort",
            () => reject(new Error("cancelled raw read")),
            { once: true },
          );
        });
      },
    );
    const tail = submit(
      coordinator,
      "latest.read",
      { path: "/indicator" },
      requestAuthority,
      requestDomain,
      () => {
        started.push("tail");
        return Promise.resolve({ value: "fresh" });
      },
    );

    coordinator.cancelActiveRead("host-a", "user-a", "latest.read", {
      path: "/indicator",
    });

    await flush();
    expect(started).toEqual(["active", "tail"]);
    await expect(active).rejects.toMatchObject({ reason: "waiter-cancelled" });
    await expect(tail).resolves.toEqual({ value: "fresh" });
  });

  it("cancels a floor-bearing latest read and starts its queued refresh", async () => {
    const coordinator = makeCoordinator();
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");
    const started: string[] = [];
    const base = {
      hostId: "host-a",
      userId: "user-a",
      method: "latest.read" as const,
      params: { path: "/indicator" },
      callerContract: {
        requiredHostMethodVersion: {
          method: "host.getRateLimitUsage",
          version: { major: 6, minor: 1 },
        },
      },
      authority: requestAuthority,
      authorityDomain: requestDomain,
      signal: undefined,
    };
    const active = coordinator.request({
      ...base,
      execute: (captured) => {
        started.push("active");
        return new Promise<{ value: string }>((_resolve, reject) => {
          captured.abortSignal.addEventListener(
            "abort",
            () => reject(new Error("cancelled raw read")),
            { once: true },
          );
        });
      },
    });
    const tail = coordinator.request({
      ...base,
      execute: () => {
        started.push("tail");
        return Promise.resolve({ value: "fresh" });
      },
    });
    coordinator.cancelActiveRead("host-a", "user-a", "latest.read", {
      path: "/indicator",
    });
    await flush();
    expect(started).toEqual(["active", "tail"]);
    await expect(active).rejects.toMatchObject({ reason: "waiter-cancelled" });
    await expect(tail).resolves.toEqual({ value: "fresh" });
    coordinator.dispose();
  });

  it("batches compatible join callers and keeps an incompatible authority behind the active job", async () => {
    const coordinator = makeCoordinator();
    const active = deferred<{ value: string }>();
    const queued = deferred<{ value: string }>();
    const calls: Deferred<{ value: string }>[] = [];
    const execute = (): Promise<{ value: string }> => {
      const call = calls.length === 0 ? active : queued;
      calls.push(call);
      return call.promise;
    };
    const oldAuthority = authority("host-a", "user-a");
    const oldDomain = domain("old");
    const newAuthority = authority("host-a", "user-a");
    const newDomain = domain("new");

    const activeWaiter = submit(
      coordinator,
      "join.await",
      { session: "login" },
      oldAuthority,
      oldDomain,
      execute,
    );
    const activeJoiner = submit(
      coordinator,
      "join.await",
      { session: "login" },
      oldAuthority,
      oldDomain,
      execute,
    );
    const queuedWaiter = submit(
      coordinator,
      "join.await",
      { session: "login" },
      newAuthority,
      newDomain,
      execute,
    );
    const queuedJoiner = submit(
      coordinator,
      "join.await",
      { session: "login" },
      newAuthority,
      newDomain,
      execute,
    );

    expect(calls).toHaveLength(1);
    active.resolve({ value: "active" });
    await flush();
    expect(calls).toHaveLength(2);
    queued.resolve({ value: "queued" });

    await expect(activeWaiter).resolves.toEqual({ value: "active" });
    await expect(activeJoiner).resolves.toEqual({ value: "active" });
    await expect(queuedWaiter).resolves.toEqual({ value: "queued" });
    await expect(queuedJoiner).resolves.toEqual({ value: "queued" });
  });

  it("aborts a join socket when its last cancelable waiter detaches", async () => {
    const coordinator = makeCoordinator();
    const call = deferred<{ value: string }>();
    const observed: { authority: HostRequestAuthority | null } = {
      authority: null,
    };
    const controller = new AbortController();
    const requestAuthority = authority("host-a", "user-a");
    const request = coordinator.request({
      hostId: requestAuthority.endpoint.hostId,
      userId: requestAuthority.bearer.identity.userId,
      method: "join.await",
      params: { session: "login" },
      authority: requestAuthority,
      authorityDomain: domain("join"),
      signal: controller.signal,
      execute: (capturedAuthority) => {
        observed.authority = capturedAuthority;
        return call.promise;
      },
    });

    controller.abort();
    await expect(request).rejects.toMatchObject({ reason: "waiter-cancelled" });
    expect(observed.authority?.abortSignal.aborted).toBe(true);
    call.resolve({ value: "late" });
    await flush();
  });

  it("validates join response timeout against the injected method policy", async () => {
    const invalidator: IHostQueryInvalidator = {
      invalidateHostScope: () => undefined,
    };
    const messenger = new MockHostMessenger<typeof registry>({
      registry,
      handlers: { "join.await": () => ({ value: "ok" }) },
      requestId: () => "request-1",
    });
    const spine = new HostClient({
      registry,
      messenger,
      invalidator,
      schedulingPolicy,
      requestCoordinator: null,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    });
    const fixture = createAuthenticatedUserFixture(undefined);
    const context = createRequestContext({
      identity: identityFromAuthenticatedUser(fixture),
      bearerToken: "bearer",
      origin: "test",
      connectionId: undefined,
      operationId: undefined,
      externalAbortSignal: undefined,
      cloudAuthorized: true,
    });
    spine.setRequestContext(context);
    const client = spine.createRequester(mockLocalHostEntry);

    await expect(
      client.requestWithResponseTimeout(
        "join.await",
        { session: "login" },
        999,
      ),
    ).rejects.toThrow("does not permit response timeout 999");
    await expect(
      client.requestWithResponseTimeout(
        "join.await",
        { session: "login" },
        1_000,
      ),
    ).resolves.toEqual({ value: "ok" });
    expect(messenger.calls).toHaveLength(1);
    spine.dispose();
  });

  it("uses the parsed stable wire value for structural keys and rejects non-wire values", () => {
    const coordinator = makeCoordinator();
    const transformed = coordinator.schedulingKeyFor(
      "host-a",
      "user-a",
      "latest.read",
      {
        path: " /tmp/a|b ",
        optional: undefined,
        values: [undefined, null, "x"],
      },
    );
    const canonical = coordinator.schedulingKeyFor(
      "host-a",
      "user-a",
      "latest.read",
      { path: "/tmp/a|b", values: [null, null, "x"] },
    );
    expect(transformed).toBe(canonical);

    const ordered = coordinator.schedulingKeyFor(
      "host/a",
      "user,b",
      "raw.read",
      { payload: { z: 1, a: 2, omitted: undefined } },
    );
    const reordered = coordinator.schedulingKeyFor(
      "host/a",
      "user,b",
      "raw.read",
      { payload: { a: 2, z: 1 } },
    );
    expect(ordered).toBe(reordered);
    expect(
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: [undefined],
      }),
    ).toBe(
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: [null],
      }),
    );

    expect(() =>
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: NaN,
      }),
    ).toThrow();
    expect(() =>
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: Infinity,
      }),
    ).toThrow();
    expect(() =>
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: BigInt(1),
      }),
    ).toThrow();
    expect(() =>
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: Symbol("x"),
      }),
    ).toThrow();
    expect(() =>
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: () => undefined,
      }),
    ).toThrow();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() =>
      coordinator.schedulingKeyFor("host-a", "user-a", "raw.read", {
        payload: cycle,
      }),
    ).toThrow();
  });

  it("settles cancellation and disposal exactly once, including late raw completion", async () => {
    const coordinator = makeCoordinator();
    const active = deferred<{ value: string }>();
    const requestAuthority = authority("host-a", "user-a");
    const controller = new AbortController();
    const cancelled = coordinator.request({
      hostId: requestAuthority.endpoint.hostId,
      userId: requestAuthority.bearer.identity.userId,
      method: "latest.read",
      params: { path: "/cancelled" },
      authority: requestAuthority,
      authorityDomain: domain("cancel"),
      signal: controller.signal,
      execute: () => active.promise,
    });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({
      reason: "waiter-cancelled",
    });
    active.resolve({ value: "late" });
    await flush();

    const disposeActive = deferred<{ value: string }>();
    const disposeQueued = deferred<{ value: string }>();
    const disposeCalls: Deferred<{ value: string }>[] = [];
    const disposeRequest = (value: string) =>
      coordinator.request({
        hostId: requestAuthority.endpoint.hostId,
        userId: requestAuthority.bearer.identity.userId,
        method: "latest.read",
        params: { path: value },
        authority: requestAuthority,
        authorityDomain: domain("dispose"),
        signal: undefined,
        execute: () => {
          const call =
            disposeCalls.length === 0 ? disposeActive : disposeQueued;
          disposeCalls.push(call);
          return call.promise;
        },
      });
    const activeRequest = disposeRequest("active");
    const queuedRequest = disposeRequest("queued");
    coordinator.dispose();

    await expect(activeRequest).rejects.toBeInstanceOf(
      HostRequestControlFlowError,
    );
    await expect(activeRequest).rejects.toMatchObject({
      reason: "coordinator-disposed",
    });
    await expect(queuedRequest).rejects.toMatchObject({
      reason: "coordinator-disposed",
    });
    disposeActive.resolve({ value: "late-active" });
    disposeQueued.resolve({ value: "late-queued" });
    await flush();
    await expect(
      coordinator.request({
        hostId: requestAuthority.endpoint.hostId,
        userId: requestAuthority.bearer.identity.userId,
        method: "latest.read",
        params: { path: "after-dispose" },
        authority: requestAuthority,
        authorityDomain: domain("after"),
        signal: undefined,
        execute: () => Promise.resolve({ value: "never" }),
      }),
    ).rejects.toMatchObject({ reason: "coordinator-disposed" });
  });
});

describe("a join request after the active job was aborted", () => {
  it("gets a job of its own when the aborted raw call is still pending", async () => {
    const coordinator = makeCoordinator();
    const executions = [
      deferred<{ value: string }>(),
      deferred<{ value: string }>(),
    ];
    const started: HostRequestAuthority[] = [];
    // A transport that cannot cancel a sent request: it never listens to the
    // abort signal, so the first call stays pending after the abort.
    const execute = (
      capturedAuthority: HostRequestAuthority,
    ): Promise<{ value: string }> => {
      started.push(capturedAuthority);
      return executions[started.length - 1].promise;
    };
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("join");
    const controller = new AbortController();

    const first = coordinator.request({
      hostId: requestAuthority.endpoint.hostId,
      userId: requestAuthority.bearer.identity.userId,
      method: "join.await",
      params: { session: "login" },
      authority: requestAuthority,
      authorityDomain: requestDomain,
      signal: controller.signal,
      execute,
    });
    controller.abort();

    await expect(first).rejects.toBeInstanceOf(HostRequestControlFlowError);
    await expect(first).rejects.toMatchObject({ reason: "waiter-cancelled" });
    expect(started[0].abortSignal.aborted).toBe(true);

    const second = submit(
      coordinator,
      "join.await",
      { session: "login" },
      requestAuthority,
      requestDomain,
      execute,
    );
    // Queued behind the aborted call, not dispatched beside it: one raw call
    // per key at a time still holds.
    await flush();
    expect(started).toHaveLength(1);
    executions[0].resolve({ value: "old" });
    await flush();

    expect(started).toHaveLength(2);
    executions[1].resolve({ value: "new" });
    await expect(second).resolves.toEqual({ value: "new" });
  });
});

describe("HostRequestCoordinator newest scheduling", () => {
  interface Sent {
    readonly signal: AbortSignal;
    readonly answer: Deferred<{ value: string }>;
  }

  /** A coordinator whose every request is `newest`, and what it has sent. */
  function newest() {
    const coordinator = new HostRequestCoordinator({
      registry,
      schedulingPolicy: {
        modeFor: () => "newest",
        joinResponseTimeoutMs: () => null,
      },
    });
    const sent: Sent[] = [];
    const send = (
      requestAuthority: HostRequestAuthority,
      authorityDomain: HostRequestAuthorityDomain,
    ) =>
      submit(
        coordinator,
        "fifo.command",
        { value: 1 },
        requestAuthority,
        authorityDomain,
        (captured) => {
          const answer = deferred<{ value: string }>();
          sent.push({ signal: captured.abortSignal, answer });
          return answer.promise;
        },
      );
    return { coordinator, sent, send };
  }

  const out = (sent: readonly Sent[]): boolean[] =>
    sent.map(({ signal }) => !signal.aborted);

  it("sends each request at once, keeps only the last out, and answers every caller with its answer", async () => {
    const { sent, send } = newest();
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");

    const requests = Array.from({ length: 20 }, (_, index) => {
      const request = send(requestAuthority, requestDomain);
      expect(sent).toHaveLength(index + 1);
      expect(out(sent).filter(Boolean)).toHaveLength(1);
      return request;
    });
    sent[19].answer.resolve({ value: "last" });

    await expect(Promise.all(requests)).resolves.toEqual(
      Array.from({ length: 20 }, () => ({ value: "last" })),
    );
  });

  it("takes one listener off a caller's signal per replacement", async () => {
    const { coordinator, sent, send } = newest();
    const caller = new AbortController();
    const removed = vi.spyOn(caller.signal, "removeEventListener");
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");
    const first = coordinator.request({
      hostId: "host-a",
      userId: "user-a",
      method: "fifo.command",
      params: { value: 1 },
      authority: requestAuthority,
      authorityDomain: requestDomain,
      signal: caller.signal,
      execute: () => deferred<{ value: string }>().promise,
    });
    const later = Array.from({ length: 20 }, () =>
      send(requestAuthority, requestDomain),
    );
    sent[19].answer.resolve({ value: "last" });
    await Promise.all([first, ...later]);

    // Once for each replacement, and once as the caller is answered.
    expect(removed).toHaveBeenCalledTimes(21);
  });

  it("aborts a request once its only caller leaves, though it was sent as the last one was answered", async () => {
    const { coordinator, sent, send } = newest();
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");
    const caller = new AbortController();
    let nextSignal: AbortSignal | null = null;
    // The next request goes out before the answered one has ended.
    const next = send(requestAuthority, requestDomain).then(() =>
      coordinator.request({
        hostId: "host-a",
        userId: "user-a",
        method: "fifo.command",
        params: { value: 1 },
        authority: requestAuthority,
        authorityDomain: requestDomain,
        signal: caller.signal,
        execute: ({ abortSignal }) => {
          nextSignal = abortSignal;
          return deferred<{ value: string }>().promise;
        },
      }),
    );
    sent[0].answer.resolve({ value: "first" });
    await flush();
    expect(nextSignal).toHaveProperty("aborted", false);

    caller.abort();

    await expect(next).rejects.toMatchObject({ reason: "waiter-cancelled" });
    expect(nextSignal).toHaveProperty("aborted", true);
  });

  it("ignores a replaced request's answer", async () => {
    const { sent, send } = newest();
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");
    const first = send(requestAuthority, requestDomain);
    const second = send(requestAuthority, requestDomain);

    sent[0].answer.resolve({ value: "old" });
    await flush();
    sent[1].answer.resolve({ value: "new" });

    await expect(Promise.all([first, second])).resolves.toEqual([
      { value: "new" },
      { value: "new" },
    ]);
  });

  it("fails every caller when the newest request fails", async () => {
    const { sent, send } = newest();
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");
    const first = send(requestAuthority, requestDomain);
    const second = send(requestAuthority, requestDomain);
    const failure = new Error("unreachable");

    sent[1].answer.reject(failure);

    await expect(first).rejects.toBe(failure);
    await expect(second).rejects.toBe(failure);
  });

  it("does not hand an earlier sign-in's callers to a new sign-in's request", async () => {
    const { sent, send } = newest();
    const old = send(authority("host-a", "user-a"), domain("old"));
    const current = send(authority("host-a", "user-a"), domain("new"));

    await expect(old).rejects.toMatchObject({
      reason: "authority-superseded",
    });
    sent[1].answer.resolve({ value: "current" });
    await expect(current).resolves.toEqual({ value: "current" });
  });

  it("aborts the request that is out with its computer", async () => {
    const { coordinator, sent, send } = newest();
    const requestAuthority = authority("host-a", "user-a");
    const requestDomain = domain("same");
    const first = send(requestAuthority, requestDomain);
    const second = send(requestAuthority, requestDomain);

    coordinator.abortHost("host-a");

    expect(out(sent)).toEqual([false, false]);
    await expect(first).rejects.toMatchObject({
      reason: "authority-superseded",
    });
    await expect(second).rejects.toMatchObject({
      reason: "authority-superseded",
    });
  });
});
