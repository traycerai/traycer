import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  HOST_RESTARTING_FATAL_CODE,
  type FatalErrorDetails,
  type HostRestartCause,
} from "@traycer/protocol/framework/ws-protocol";
import {
  HostAuthoritySupersededError,
  HostMethodVersionUnsatisfiedError,
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  type HostRequestAuthority,
  type HostRequestOptions,
  RetryableTransportError,
  type IHostMessenger,
} from "../host-messenger";
import { processReleasedHosts } from "../released-sign-on";
import {
  createDoorAwareRetryingMessenger,
  createRetryingMessenger,
  HostUpdateRestartError,
  NO_RETRY_TRANSPORT_POLICY,
  RetryEpisodeOutcomeUnknownError,
  type TransportRetryPolicy,
} from "../retrying-messenger";
import { jitteredBackoffFor } from "../backoff";
import { asHostAnswer } from "../host-door-state";
import { TransportEvidenceRelay } from "../../host-selection/transport-evidence";
import type {
  UpdateRestartConnection,
  UpdateRestartWatch,
} from "@traycer/protocol/host-transport/remote/rpc-types";

const echoV10 = defineRpcContract({
  method: "host.echo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ message: z.string() }),
  responseSchema: z.object({ echoed: z.string() }),
});

const updateResponseSchema = z.object({
  outcome: z.enum(["accepted", "already-updating"]),
});
const updateRequestSchema = z.object({ message: z.string() });
const updateInstallV10 = defineRpcContract({
  method: "host.update.install",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateRequestSchema,
  responseSchema: updateResponseSchema,
});
const updateContinueV10 = defineRpcContract({
  method: "host.update.continue",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateRequestSchema,
  responseSchema: updateResponseSchema,
});
const updateActivateV10 = defineRpcContract({
  method: "host.update.activate",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: updateRequestSchema,
  responseSchema: updateResponseSchema,
});

const testRegistry = defineVersionedRpcRegistry({
  "host.echo": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: echoV10, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
  "host.update.install": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: updateInstallV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.update.continue": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: updateContinueV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.update.activate": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: updateActivateV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
});

function retryableError(): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: false,
    code: "RPC_ERROR",
    message: "WebSocket dial timed out after 10000ms",
    requestId: "req",
    method: "host.echo",
    fatalDetails: null,
  });
}

/**
 * The other ground for the same class: a POST-SEND failure that is retryable
 * only because the connection negotiated the idempotency key. Distinct from
 * `retryableError`'s pre-dispatch ground in exactly the field the wrapper
 * latches on.
 */
function keyEarnedRetryableError(): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: true,
    code: "RPC_ERROR",
    message: "connection dropped after dispatch",
    requestId: "req",
    method: "host.echo",
    fatalDetails: null,
  });
}

function fatalError(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "host rejected",
    requestId: "req",
    method: "host.echo",
    fatalDetails: null,
  });
}

/**
 * Inner messenger that throws the queued outcomes (in order) then resolves with
 * `{ echoed }`. Records how many times `request` was called.
 */
function fakeInner(
  outcomes: ReadonlyArray<HostRpcError | HostAuthoritySupersededError>,
): {
  readonly messenger: IHostMessenger<typeof testRegistry>;
  calls: () => number;
  /** `options.replayMustBeKeyed` as each attempt actually received it. */
  replayRequirements: () => ReadonlyArray<boolean>;
} {
  let call = 0;
  const replayRequirements: boolean[] = [];
  // Written as a `vi.fn()` rather than a hand-rolled `request<Method>(…)`
  // method: the interface promises `ResponseOfMethod<Registry, Method>` for an
  // unresolved `Method`, which a concrete `{ echoed }` literal cannot satisfy
  // (the real wrapper only type-checks because it *delegates*, preserving the
  // type parameter). The mock stays loosely typed and assignable.
  const request = vi
    .fn()
    .mockImplementation(
      (
        method: string,
        params: { message: string },
        options: HostRequestOptions,
      ) => {
        const index = call;
        call += 1;
        replayRequirements.push(options.replayMustBeKeyed);
        const outcome = outcomes[index];
        if (outcome !== undefined) {
          return Promise.reject(outcome);
        }
        void method;
        return Promise.resolve({ echoed: params.message.toUpperCase() });
      },
    );
  const requestWithResponseTimeout = vi
    .fn()
    .mockImplementation(
      (
        method: string,
        params: { message: string },
        responseTimeoutMs: number,
        options: HostRequestOptions,
      ) => {
        void responseTimeoutMs;
        return request(method, params, options);
      },
    );
  const messenger: IHostMessenger<typeof testRegistry> = {
    request,
    requestWithResponseTimeout,
  };
  return {
    messenger,
    calls: () => call,
    replayRequirements: () => replayRequirements,
  };
}

function makeRecordingPolicy(
  maxRetries: number,
  initialDelayMs: number,
  maxDelayMs: number,
  random: () => number,
): {
  readonly policy: TransportRetryPolicy;
  readonly delays: number[];
} {
  const delays: number[] = [];
  const policy: TransportRetryPolicy = {
    maxRetries,
    initialDelayMs,
    maxDelayMs,
    sleep: (ms: number) => {
      delays.push(ms);
      return Promise.resolve();
    },
    random,
  };
  return { policy, delays };
}

function authority(): HostRequestAuthority {
  return {
    endpoint: { hostId: "test-host", websocketUrl: "ws://test-host/rpc" },
    bearer: {
      identity: { userId: "u1" },
      getBearerToken: () => "token",
    },
    abortSignal: new AbortController().signal,
  };
}

describe("createRetryingMessenger", () => {
  it("returns the first success without sleeping", async () => {
    const { messenger, calls } = fakeInner([]);
    const { policy, delays } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const result = await createRetryingMessenger(messenger, policy).request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        authority: authority(),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );

    expect(result).toEqual({ echoed: "HI" });
    expect(calls()).toBe(1);
    expect(delays).toEqual([]);
  });

  it("retries a RetryableTransportError and resolves on the next attempt", async () => {
    const { messenger, calls } = fakeInner([retryableError()]);
    const { policy, delays } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const result = await createRetryingMessenger(messenger, policy).request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        authority: authority(),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );

    expect(result).toEqual({ echoed: "HI" });
    expect(calls()).toBe(2);
    expect(delays).toHaveLength(1);
  });

  it("gives up after the retry budget and rejects with the last error", async () => {
    // maxRetries=2 → 3 total attempts, all retryable.
    const { messenger, calls } = fakeInner([
      retryableError(),
      retryableError(),
      retryableError(),
    ]);
    const { policy, delays } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    await expect(
      createRetryingMessenger(messenger, policy).request(
        "host.echo",
        {
          message: "hi",
        },
        {
          idempotencyKey: null,
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      ),
    ).rejects.toBeInstanceOf(RetryableTransportError);
    expect(calls()).toBe(3);
    expect(delays).toHaveLength(2);
  });

  it("does NOT retry a plain HostRpcError", async () => {
    const { messenger, calls } = fakeInner([fatalError()]);
    const { policy, delays } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    await expect(
      createRetryingMessenger(messenger, policy).request(
        "host.echo",
        {
          message: "hi",
        },
        {
          idempotencyKey: null,
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        !(error instanceof RetryableTransportError),
    );
    expect(calls()).toBe(1);
    expect(delays).toEqual([]);
  });

  it("NO_RETRY_TRANSPORT_POLICY makes exactly one attempt on a retryable error", async () => {
    const { messenger, calls } = fakeInner([retryableError()]);

    await expect(
      createRetryingMessenger(messenger, NO_RETRY_TRANSPORT_POLICY).request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      ),
    ).rejects.toBeInstanceOf(RetryableTransportError);
    expect(calls()).toBe(1);
  });

  it("latches the replay-must-be-keyed requirement once a key earns a retry, and a later pre-dispatch failure does not clear it", async () => {
    // Three attempts, and the MIDDLE one is the discriminator. Attempt 2's
    // failure is pre-dispatch (`replaySafetyFromKey: false`), so a wrapper that
    // recomputed the requirement per attempt - rather than latching it - would
    // hand attempt 3 a `false` and license exactly the unkeyed replay of a call
    // that attempt 1 may already have committed. Two attempts could not tell
    // the two implementations apart: both would report `[false, true]`.
    const { messenger, calls, replayRequirements } = fakeInner([
      keyEarnedRetryableError(),
      retryableError(),
    ]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const result = await createRetryingMessenger(messenger, policy).request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: "k-1",
        authority: authority(),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );

    expect(result).toEqual({ echoed: "HI" });
    expect(calls()).toBe(3);
    expect(replayRequirements()).toEqual([false, true, true]);
  });

  it("leaves the requirement off when every failure is pre-dispatch", async () => {
    // The negative half of the pin above: `true` must be EARNED. Without this,
    // an implementation that latched on any `RetryableTransportError` at all
    // would pass the test above and quietly refuse legitimate first-send
    // downgrades against hosts that predate the capability.
    const { messenger, replayRequirements } = fakeInner([
      retryableError(),
      retryableError(),
    ]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    await createRetryingMessenger(messenger, policy).request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: "k-1",
        authority: authority(),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );

    expect(replayRequirements()).toEqual([false, false, false]);
  });

  it("marks the final pre-send error as replay-unsafe once an earlier attempt was sent and dropped", async () => {
    // Attempt 1 was sent and its answer lost, so the host may have run it. The
    // budget then runs out on pre-send failures. What the caller receives has
    // to keep saying "this may have been applied": a bare pre-send error would
    // read as "the host never saw it".
    const { messenger } = fakeInner([
      keyEarnedRetryableError(),
      retryableError(),
      retryableError(),
    ]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(RetryableTransportError);
    expect((failure as RetryableTransportError).replaySafetyFromKey).toBe(true);
    expect((failure as RetryableTransportError).message).toBe(
      "WebSocket dial timed out after 10000ms",
    );
  });

  it("a door that starts refusing for good ends the episode with the earlier send restored on the pre-send failure", async () => {
    const { messenger, calls } = fakeInner([
      keyEarnedRetryableError(),
      retryableError(),
      retryableError(),
    ]);
    const door = { refuses: false };
    // The refusal arrives in the first backoff.
    const policy: TransportRetryPolicy = {
      maxRetries: 2,
      initialDelayMs: 100,
      maxDelayMs: 1_000,
      sleep: () => {
        door.refuses = true;
        return Promise.resolve();
      },
      random: () => 0.5,
    };

    const failure = await createDoorAwareRetryingMessenger(
      messenger,
      policy,
      () => door.refuses,
    )
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: null,
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (cause: unknown) => cause,
      );

    // The third attempt of the budget is never made.
    expect(calls()).toBe(2);
    expect(failure).toBeInstanceOf(RetryableTransportError);
    expect((failure as RetryableTransportError).replaySafetyFromKey).toBe(true);
  });

  it("an abort in the backoff after a sent-and-dropped attempt says the request may have reached the host", async () => {
    // Attempt 1 was sent and its answer lost. Cancelling while waiting to
    // retry stops the caller from waiting; it does not recall attempt 1.
    const controller = new AbortController();
    const { messenger } = fakeInner([keyEarnedRetryableError()]);
    const policy: TransportRetryPolicy = {
      maxRetries: 2,
      initialDelayMs: 100,
      maxDelayMs: 1_000,
      sleep: () => {
        controller.abort();
        return new Promise<void>(() => undefined);
      },
      random: () => 0.5,
    };

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: { ...authority(), abortSignal: controller.signal },
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(HostRequestAbortedError);
    expect(
      failure instanceof HostRequestAbortedError && failure.mayHaveDispatched,
    ).toBe(true);
  });

  it("an abort in the backoff after only pre-send failures says the request never left", async () => {
    const controller = new AbortController();
    const { messenger } = fakeInner([retryableError()]);
    const policy: TransportRetryPolicy = {
      maxRetries: 2,
      initialDelayMs: 100,
      maxDelayMs: 1_000,
      sleep: () => {
        controller.abort();
        return new Promise<void>(() => undefined);
      },
      random: () => 0.5,
    };

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: { ...authority(), abortSignal: controller.signal },
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(HostRequestAbortedError);
    expect(
      failure instanceof HostRequestAbortedError && failure.mayHaveDispatched,
    ).toBe(false);
  });

  it("a later attempt's pre-send abort keeps the episode's earlier send", async () => {
    const { messenger } = fakeInner([
      keyEarnedRetryableError(),
      new HostRequestAbortedError({
        message: "aborted before dispatch",
        requestId: "req",
        method: "host.echo",
        mayHaveDispatched: false,
      }),
    ]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(
      failure instanceof HostRequestAbortedError && failure.mayHaveDispatched,
    ).toBe(true);
  });

  // traycerai/traycer thread TEUc: a later refusal speaks for the later
  // attempt only. A reconnect to a host below the call's method floor is
  // refused before dispatch, after the earlier keyed send may have committed.
  it("a refusal of a later attempt, after a sent-and-dropped one, keeps the outcome unknown", async () => {
    const floorRefusal = new HostMethodVersionUnsatisfiedError({
      requirement: {
        method: "host.echo",
        version: { major: 1, minor: 2 },
      },
      negotiated: { major: 1, minor: 0 },
      requestId: "req-2",
      method: "host.echo",
      hostId: "test-host",
    });
    const { messenger } = fakeInner([keyEarnedRetryableError(), floorRefusal]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(RetryEpisodeOutcomeUnknownError);
    expect(failure).toBeInstanceOf(HostTransportFailureError);
    expect(failure).not.toBeInstanceOf(RetryableTransportError);
    if (!(failure instanceof RetryEpisodeOutcomeUnknownError)) return;
    expect(failure.fatalDetails).toBeNull();
    expect(failure.finalRefusal).toBe(floorRefusal);
  });

  // traycerai/traycer thread taE6-: a replay refused UNAUTHORIZED whose
  // session is replaced during auth recovery ends in the auth layer's
  // superseded error, which is no `HostRpcError`. After a sent-and-dropped
  // attempt it must still read as an unknown outcome, or the create flow
  // reports a definite failure for a create that may have committed.
  it("a superseded auth recovery after a sent-and-dropped attempt keeps the outcome unknown", async () => {
    const { messenger } = fakeInner([
      keyEarnedRetryableError(),
      new HostAuthoritySupersededError(),
    ]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(HostTransportFailureError);
    expect(failure).not.toBeInstanceOf(RetryableTransportError);
    if (!(failure instanceof HostTransportFailureError)) return;
    expect(failure.fatalDetails).toBeNull();
    expect(failure.method).toBe("host.echo");
  });

  it("a superseded auth recovery with no earlier send is passed on as it is", async () => {
    const superseded = new HostAuthoritySupersededError();
    const { messenger } = fakeInner([retryableError(), superseded]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    await expect(
      createRetryingMessenger(messenger, policy).request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      ),
    ).rejects.toBe(superseded);
  });

  it("a refusal with no earlier send is the refusal itself", async () => {
    const refusal = new HostRpcError({
      code: "FORBIDDEN",
      message: "no",
      requestId: "req-1",
      method: "host.echo",
      fatalDetails: null,
    });
    const { messenger } = fakeInner([retryableError(), refusal]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    await expect(
      createRetryingMessenger(messenger, policy).request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      ),
    ).rejects.toBe(refusal);
  });

  it("leaves the final error pre-send when no attempt was ever sent", async () => {
    const { messenger } = fakeInner([
      retryableError(),
      retryableError(),
      retryableError(),
    ]);
    const { policy } = makeRecordingPolicy(2, 100, 1_000, () => 0.5);

    const failure = await createRetryingMessenger(messenger, policy)
      .request(
        "host.echo",
        { message: "hi" },
        {
          idempotencyKey: "k-1",
          authority: authority(),
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect((failure as RetryableTransportError).replaySafetyFromKey).toBe(
      false,
    );
  });

  it("backs off on the shared jittered schedule", async () => {
    const { messenger } = fakeInner([retryableError(), retryableError()]);
    const random = () => 0.5;
    const { policy, delays } = makeRecordingPolicy(2, 100, 1_000, random);

    await createRetryingMessenger(messenger, policy).request(
      "host.echo",
      {
        message: "hi",
      },
      {
        idempotencyKey: null,
        authority: authority(),
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      },
    );

    expect(delays).toEqual([
      jitteredBackoffFor(0, 100, 1_000, random),
      jitteredBackoffFor(1, 100, 1_000, random),
    ]);
  });
});

type UpdateMethod =
  | "host.update.install"
  | "host.update.continue"
  | "host.update.activate";

interface HeldEvent {
  readonly promise: Promise<void>;
  readonly entered: Promise<void>;
  markEntered(): void;
  release(): void;
}

function heldEvent(): HeldEvent {
  let releasePromise = (): void => undefined;
  let signalEntered = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    releasePromise = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  return {
    promise,
    entered,
    markEntered: signalEntered,
    release: releasePromise,
  };
}

function releasedEvent(): HeldEvent {
  const event = heldEvent();
  event.release();
  return event;
}

function fakeUpdateInner(
  outcomes: ReadonlyArray<HostRpcError>,
  ready: HeldEvent,
  response: HeldEvent,
): {
  readonly messenger: IHostMessenger<typeof testRegistry>;
  readonly sentMethods: () => ReadonlyArray<string>;
} {
  let attempt = 0;
  const sentMethods: string[] = [];
  const request = vi
    .fn()
    .mockImplementation(
      async (
        method: string,
        params: { message: string },
        options: HostRequestOptions,
      ) => {
        const index = attempt;
        attempt += 1;
        ready.markEntered();
        await ready.promise;
        options.beforeDispatch?.(`update-request-${index}`);
        sentMethods.push(method);
        response.markEntered();
        await response.promise;
        const outcome = outcomes[index];
        if (outcome !== undefined) throw outcome;
        void params;
        return { outcome: "accepted" as const };
      },
    );
  const requestWithResponseTimeout = vi
    .fn()
    .mockImplementation(
      (
        method: string,
        params: { message: string },
        responseTimeoutMs: number,
        options: HostRequestOptions,
      ) => {
        void responseTimeoutMs;
        return request(method, params, options);
      },
    );
  const messenger: IHostMessenger<typeof testRegistry> = {
    request,
    requestWithResponseTimeout,
  };
  return { messenger, sentMethods: () => [...sentMethods] };
}

function updateOptions(
  hostId: string,
  signal: AbortSignal,
  watchUpdateRestart: UpdateRestartWatch | undefined,
): HostRequestOptions {
  return {
    idempotencyKey: null,
    authority: {
      endpoint: { hostId, websocketUrl: `ws://${hostId}/rpc` },
      bearer: {
        identity: { userId: "u1" },
        getBearerToken: () => "token",
      },
      abortSignal: signal,
    },
    replayMustBeKeyed: false,
    requiredHostMethodVersion: null,
    ...(watchUpdateRestart === undefined ? {} : { watchUpdateRestart }),
  };
}

function trackedWait(
  relay: TransportEvidenceRelay,
  hostId: string,
): {
  readonly watch: UpdateRestartWatch;
  readonly entered: HeldEvent;
  readonly connection: UpdateRestartConnection;
} {
  const owner = processReleasedHosts.currentInstance(hostId);
  const connection = relay.trackUpdateRestartConnection(
    hostId,
    owner,
    "local-ws",
  );
  const original = relay.watchUpdateRestart(hostId);
  original.bindIncarnation?.(owner, () => true);
  const wait = original.waitForEvidence;
  if (wait === undefined) throw new Error("the relay has no evidence waiter");
  const entered = heldEvent();
  const watch: UpdateRestartWatch = Object.assign(original, {
    waitForEvidence: (signal: AbortSignal): Promise<boolean> => {
      const pending = wait(signal);
      entered.markEntered();
      return pending;
    },
  });
  return { watch, entered, connection };
}

function updateError(
  method: UpdateMethod,
  cause: HostRestartCause | undefined,
  doorReason: "token_expired" | null,
): HostRpcError {
  const fatalDetails: FatalErrorDetails = {
    code: HOST_RESTARTING_FATAL_CODE,
    reason: "The host is restarting",
    incompatibleMethods: null,
    upgradeGuidance: null,
    retryable: true,
    restartIntent: {
      tombstoneId: `${method}-tombstone`,
      expiresAt: null,
      ...(cause === undefined ? {} : { cause }),
    },
    ...(doorReason === null ? {} : { doorReason }),
  };
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The host is restarting",
    requestId: "update-request",
    method,
    fatalDetails,
  });
}

function updateDrop(method: UpdateMethod): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: true,
    code: "RPC_ERROR",
    message: "The update request was sent and its answer was lost",
    requestId: "update-request",
    method,
    fatalDetails: null,
  });
}

function updateTimeout(method: UpdateMethod): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "The host did not answer before the request deadline",
    requestId: "update-request",
    method,
    fatalDetails: null,
  });
}

function updatePolicy(
  relay: TransportEvidenceRelay,
  sleep: HeldEvent,
  maxRetries: number,
): TransportRetryPolicy {
  return {
    maxRetries,
    initialDelayMs: 100,
    maxDelayMs: 1_000,
    sleep: () => {
      sleep.markEntered();
      return sleep.promise;
    },
    random: () => 0.5,
    watchUpdateRestart: (hostId) => relay.watchUpdateRestart(hostId),
  };
}

function dispatchUpdatePick(
  inner: IHostMessenger<typeof testRegistry>,
  method: UpdateMethod,
  policy: TransportRetryPolicy,
  options: HostRequestOptions,
) {
  return createDoorAwareRetryingMessenger(inner, policy, () => false).request(
    method,
    { message: "pick" },
    options,
  );
}

describe("update restart episodes around a Settings pick", () => {
  it("checks the captured update episode after readiness and before the first send", async () => {
    const relay = new TransportEvidenceRelay();
    const hostId = "pick-before-send";
    const watcher = relay.watchUpdateRestart(hostId);
    watcher.bindIncarnation?.(
      processReleasedHosts.currentInstance(hostId),
      () => true,
    );
    const ready = heldEvent();
    const response = releasedEvent();
    const inner = fakeUpdateInner([], ready, response);
    const sleep = releasedEvent();
    const result = dispatchUpdatePick(
      inner.messenger,
      "host.update.install",
      updatePolicy(relay, sleep, 2),
      updateOptions(hostId, new AbortController().signal, watcher),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    await ready.entered;
    relay.reportUpdateRestartIntent({
      hostId,
      owner: processReleasedHosts.currentInstance(hostId),
      tombstoneId: "before-send-update",
      expiresAt: null,
      localOrigin: null,
    });
    relay.sessionEstablished(hostId, "successor-session", "local-ws");
    ready.release();

    const failure = await result;
    expect(failure).toBeInstanceOf(HostUpdateRestartError);
    expect(inner.sentMethods()).toEqual([]);
    expect(relay.watchUpdateRestart(hostId)()).toBe(false);
  });

  it("turns a terminal timeout into the update result when a tracked sibling reports during the evidence wait", async () => {
    const relay = new TransportEvidenceRelay();
    const hostId = "pick-timeout-with-update-evidence";
    const wait = trackedWait(relay, hostId);
    const inner = fakeUpdateInner(
      [updateTimeout("host.update.continue")],
      releasedEvent(),
      releasedEvent(),
    );
    const result = dispatchUpdatePick(
      inner.messenger,
      "host.update.continue",
      updatePolicy(relay, releasedEvent(), 2),
      updateOptions(hostId, new AbortController().signal, wait.watch),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    await wait.entered.entered;
    relay.reportUpdateRestartIntent({
      hostId,
      owner: processReleasedHosts.currentInstance(hostId),
      tombstoneId: "timeout-update",
      expiresAt: null,
      localOrigin: null,
    });
    wait.connection.terminal();

    expect(await result).toBeInstanceOf(HostUpdateRestartError);
    expect(inner.sentMethods()).toEqual(["host.update.continue"]);
  });

  it("preserves a terminal timeout when the tracked sibling closes without update evidence", async () => {
    const relay = new TransportEvidenceRelay();
    const hostId = "pick-timeout-without-evidence";
    const wait = trackedWait(relay, hostId);
    const timeout = updateTimeout("host.update.activate");
    const inner = fakeUpdateInner([timeout], releasedEvent(), releasedEvent());
    const result = dispatchUpdatePick(
      inner.messenger,
      "host.update.activate",
      updatePolicy(relay, releasedEvent(), 2),
      updateOptions(hostId, new AbortController().signal, wait.watch),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    await wait.entered.entered;
    wait.connection.terminal();

    expect(await result).toBe(timeout);
    expect(inner.sentMethods()).toEqual(["host.update.activate"]);
  });

  it("recognizes an update-cause door refusal directly and keeps a credential refusal carrying that cause", async () => {
    const method = "host.update.install";
    const relay = new TransportEvidenceRelay();
    const updateRefusal = updateError(method, "update", null);
    const updateInner = fakeUpdateInner(
      [updateRefusal],
      releasedEvent(),
      releasedEvent(),
    );
    const updateResult = dispatchUpdatePick(
      updateInner.messenger,
      method,
      updatePolicy(relay, releasedEvent(), 2),
      updateOptions(
        "pick-update-refusal",
        new AbortController().signal,
        undefined,
      ),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(await updateResult).toBeInstanceOf(HostUpdateRestartError);
    expect(updateInner.sentMethods()).toEqual([method]);

    const credentialRefusal = updateError(method, "update", "token_expired");
    const credentialInner = fakeUpdateInner(
      [credentialRefusal],
      releasedEvent(),
      releasedEvent(),
    );
    const credentialResult = dispatchUpdatePick(
      credentialInner.messenger,
      method,
      updatePolicy(relay, releasedEvent(), 2),
      updateOptions(
        "pick-credential-refusal",
        new AbortController().signal,
        undefined,
      ),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(await credentialResult).toBe(credentialRefusal);
    expect(credentialInner.sentMethods()).toEqual([method]);
  });

  it("lets an admitted typed host answer win if the update announcement arrives after its request was sent", async () => {
    const relay = new TransportEvidenceRelay();
    const hostId = "pick-answer-before-update-tombstone";
    const answer = asHostAnswer(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "The host answered with its own refusal",
        requestId: "update-request",
        method: "host.update.install",
        fatalDetails: null,
      }),
      "UPDATE_ALREADY_PARKED",
    );
    const response = heldEvent();
    const watcher = relay.watchUpdateRestart(hostId);
    watcher.bindIncarnation?.(
      processReleasedHosts.currentInstance(hostId),
      () => true,
    );
    const inner = fakeUpdateInner([answer], releasedEvent(), response);
    const result = dispatchUpdatePick(
      inner.messenger,
      "host.update.install",
      updatePolicy(relay, releasedEvent(), 2),
      updateOptions(hostId, new AbortController().signal, watcher),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    await response.entered;
    relay.reportUpdateRestartIntent({
      hostId,
      owner: processReleasedHosts.currentInstance(hostId),
      tombstoneId: "answer-raced-update",
      expiresAt: null,
      localOrigin: null,
    });
    response.release();

    expect(await result).toBe(answer);
    expect(inner.sentMethods()).toEqual(["host.update.install"]);
  });

  it("preserves stop, crash, parked-update, and no-cause restart answers and lets caller cancellation win over update evidence", async () => {
    const method = "host.update.continue";
    const stop = new HostRpcError({
      code: "RPC_ERROR",
      message: "The host is stopping",
      requestId: "update-request",
      method,
      fatalDetails: null,
    });
    const crash = updateTimeout(method);
    const parked = new HostRpcError({
      code: "RPC_ERROR",
      message: "The update is parked until work finishes",
      requestId: "update-request",
      method,
      fatalDetails: null,
    });
    const scenarios: ReadonlyArray<HostRpcError> = [
      updateError(method, undefined, null),
      stop,
      crash,
      parked,
    ];

    for (const expected of scenarios) {
      const relay = new TransportEvidenceRelay();
      const inner = fakeUpdateInner(
        [expected],
        releasedEvent(),
        releasedEvent(),
      );
      const result = dispatchUpdatePick(
        inner.messenger,
        method,
        updatePolicy(relay, releasedEvent(), 1),
        updateOptions(
          "pick-legacy-answer",
          new AbortController().signal,
          undefined,
        ),
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(await result).toBe(expected);
      expect(inner.sentMethods()).toEqual([method]);
    }

    const relay = new TransportEvidenceRelay();
    const hostId = "pick-cancel-during-update-restart";
    const wait = trackedWait(relay, hostId);
    const controller = new AbortController();
    const inner = fakeUpdateInner(
      [updateDrop(method)],
      releasedEvent(),
      releasedEvent(),
    );
    const result = dispatchUpdatePick(
      inner.messenger,
      method,
      updatePolicy(relay, releasedEvent(), 2),
      updateOptions(hostId, controller.signal, wait.watch),
    ).then(
      () => null,
      (error: unknown) => error,
    );

    await wait.entered.entered;
    controller.abort();

    const failure = await result;
    expect(failure).toBeInstanceOf(HostRequestAbortedError);
    expect(
      failure instanceof HostRequestAbortedError && failure.mayHaveDispatched,
    ).toBe(true);
    expect(inner.sentMethods()).toEqual([method]);
    wait.connection.terminal();
  });
});
