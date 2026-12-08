import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

// Only the network boundary is replaced: the shared `(hostId, userId)` session
// a pool or remote target would ride on.
const mocks = vi.hoisted(() => ({
  createRemoteHostTransport: vi.fn(),
  createPoolHostTransport: vi.fn(),
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      createRemoteHostTransport: mocks.createRemoteHostTransport,
      createPoolHostTransport: mocks.createPoolHostTransport,
    };
  },
);

import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  FakeNativeWebSocket,
  liveBearer,
  newProvider,
  signIn,
  USER_A,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import type { FatalErrorDetails } from "@traycer/protocol/framework/index";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";
import {
  settleSharedSessionAttempt,
  type HostStreamClientBuildParams,
} from "@/hooks/host/use-host-stream-client-for";

interface FakeSession {
  readonly start: () => void;
  readonly isClosed: () => boolean;
  readonly isReady: () => boolean;
  readonly terminalFatal: () => FatalErrorDetails | null;
  /** The parked request, which a test answers or fails when the attempt ends. */
  readonly sendUnary: (...args: readonly unknown[]) => Promise<unknown>;
  readonly subscribeAvailabilityRecovered: (listener: () => void) => () => void;
  readonly close: () => void;
}

interface FakeAttach {
  readonly session: FakeSession;
  readonly started: () => number;
  readonly released: () => number;
  /** What `sendUnary` was handed, one entry per call. */
  readonly unaryCalls: Array<readonly unknown[]>;
  /** The signal the parked request of call `index` carries. */
  requestSignal(index: number): AbortSignal;
  /** How many ready-boundary listeners are attached right now. */
  readonly readyListeners: () => number;
  /** Ends the attempt as a handshake that went through, the response held back. */
  readonly becomeReady: () => void;
  /** Ends the attempt as the parked request answered. */
  readonly answer: () => void;
  /** Ends the attempt as a connection that was dropped. */
  readonly drop: () => void;
  setClosed(closed: boolean): void;
  setReady(ready: boolean): void;
  setTerminalFatal(fatal: FatalErrorDetails | null): void;
}

function fakeAttach(): FakeAttach {
  let started = 0;
  let released = 0;
  let closed = false;
  let ready = false;
  let fatal: FatalErrorDetails | null = null;
  const unaryCalls: Array<readonly unknown[]> = [];
  const readyListeners = new Set<() => void>();
  const pending: Array<{
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
  }> = [];
  return {
    session: {
      start: () => {
        started += 1;
      },
      isClosed: () => closed,
      isReady: () => ready,
      terminalFatal: () => fatal,
      sendUnary: (...args) => {
        unaryCalls.push(args);
        const signal = args[3];
        return new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
          if (signal instanceof AbortSignal) {
            signal.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          }
        });
      },
      subscribeAvailabilityRecovered: (listener) => {
        readyListeners.add(listener);
        return () => {
          readyListeners.delete(listener);
        };
      },
      close: () => {
        released += 1;
      },
    },
    started: () => started,
    released: () => released,
    unaryCalls,
    requestSignal: (index) => {
      const signal = unaryCalls[index]?.[3];
      if (!(signal instanceof AbortSignal)) {
        throw new Error("the request carried no signal");
      }
      return signal;
    },
    readyListeners: () => readyListeners.size,
    becomeReady: () => {
      ready = true;
      for (const listener of [...readyListeners]) listener();
    },
    answer: () => {
      for (const parked of pending) parked.resolve({});
    },
    drop: () => {
      for (const parked of pending) {
        parked.reject(
          new Error("dropConnection: the connection attempt ended"),
        );
      }
    },
    setClosed: (value) => {
      closed = value;
    },
    setReady: (value) => {
      ready = value;
    },
    setTerminalFatal: (value) => {
      fatal = value;
    },
  };
}

function transportOf(attach: FakeAttach) {
  return {
    session: attach.session,
    streamClient: { close: () => attach.session.close() },
  };
}

function paramsFor(
  target: HostStreamClientBuildParams["target"],
): HostStreamClientBuildParams {
  const provider = newProvider();
  signIn(provider, USER_A, "token-a");
  return {
    target,
    endpoint: () => ({
      hostId: target.hostId,
      websocketUrl: target.websocketUrl,
    }),
    bearer: liveBearer(provider),
    cloudAuthorized: () => true,
    authnBaseUrl: "http://localhost:5005",
    auth: null,
    hostTokens: inertHostTokenSource(),
    userId: USER_A,
    proactiveWakeEligible: true,
    autoStart: false,
    watchHostTokens: true,
  };
}

/** Lets what the attempt has queued run, without waiting on any timer. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

/** The outcome of a settle, and whether it has finished yet. */
function track(attempt: Promise<"settled" | "not-shared">) {
  const outcome: { done: boolean; value: "settled" | "not-shared" | null } = {
    done: false,
    value: null,
  };
  void attempt.then((value) => {
    outcome.done = true;
    outcome.value = value;
  });
  return outcome;
}

const REMOTE_BASE = remoteEntry("remote-1", null);
const REMOTE: RemoteHostDirectoryEntry = {
  ...REMOTE_BASE,
  version: "9.9.9",
  remoteStatus: { ...REMOTE_BASE.remoteStatus, appVersion: "2.0.0" },
};

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeNativeWebSocket);
  FakeNativeWebSocket.instances.length = 0;
});

afterEach(() => {
  mocks.createRemoteHostTransport.mockReset();
  mocks.createPoolHostTransport.mockReset();
  vi.unstubAllGlobals();
});

describe("settling the attach attempt of a shared session", () => {
  describe.each([
    ["a remote target", () => REMOTE, mocks.createRemoteHostTransport],
    ["the server pool", () => poolEntry, mocks.createPoolHostTransport],
  ] as const)("for %s", (_title, target, factory) => {
    it("parks one host.status on the session, starts it, and settles when the handshake answers, releasing the session once", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const controller = new AbortController();

      const outcome = track(
        settleSharedSessionAttempt(paramsFor(target()), controller.signal),
      );
      await flush();

      expect(outcome.done).toBe(false);
      expect(attach.started()).toBe(1);
      expect(attach.unaryCalls).toHaveLength(1);
      expect(attach.unaryCalls[0]?.[0]).toBe("host.status");
      // Its own signal, so it can be cancelled once the attempt has ended.
      expect(attach.requestSignal(0)).not.toBe(controller.signal);
      expect(attach.requestSignal(0).aborted).toBe(false);
      expect(attach.released()).toBe(0);

      attach.answer();
      await flush();

      expect(outcome).toEqual({ done: true, value: "settled" });
      expect(attach.unaryCalls).toHaveLength(1);
      expect(attach.released()).toBe(1);
      expect(attach.readyListeners()).toBe(0);
    });

    it("settles at the ready boundary without waiting for the parked request, cancelling it and releasing the session once", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const controller = new AbortController();

      const outcome = track(
        settleSharedSessionAttempt(paramsFor(target()), controller.signal),
      );
      await flush();
      expect(outcome.done).toBe(false);
      expect(attach.readyListeners()).toBe(1);

      attach.becomeReady();
      await flush();

      expect(outcome).toEqual({ done: true, value: "settled" });
      expect(attach.unaryCalls).toHaveLength(1);
      expect(attach.requestSignal(0).aborted).toBe(true);
      expect(attach.readyListeners()).toBe(0);
      expect(attach.released()).toBe(1);
      // Aborting the caller afterwards touches nothing more.
      controller.abort();
      await flush();
      expect(attach.released()).toBe(1);
    });

    it("settles at once, sending nothing, for a session that is already ready", async () => {
      const attach = fakeAttach();
      attach.setReady(true);
      factory.mockReturnValue(transportOf(attach));

      const outcome = await settleSharedSessionAttempt(
        paramsFor(target()),
        new AbortController().signal,
      );

      expect(outcome).toBe("settled");
      expect(attach.unaryCalls).toHaveLength(0);
      expect(attach.readyListeners()).toBe(0);
      expect(attach.released()).toBe(1);
    });

    it("settles at once, sending nothing, for a caller already aborted", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const controller = new AbortController();
      controller.abort();

      const outcome = await settleSharedSessionAttempt(
        paramsFor(target()),
        controller.signal,
      );

      expect(outcome).toBe("settled");
      expect(attach.unaryCalls).toHaveLength(0);
      expect(attach.readyListeners()).toBe(0);
      expect(attach.released()).toBe(1);
    });

    it("cancels a parked request, and settles, when the caller aborts after it was sent", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const controller = new AbortController();

      const outcome = track(
        settleSharedSessionAttempt(paramsFor(target()), controller.signal),
      );
      await flush();
      expect(attach.requestSignal(0).aborted).toBe(false);

      controller.abort();
      await flush();

      expect(outcome).toEqual({ done: true, value: "settled" });
      expect(attach.requestSignal(0).aborted).toBe(true);
      expect(attach.readyListeners()).toBe(0);
      expect(attach.released()).toBe(1);
    });

    it("settles, leaving no pending work, when the attempt is dropped: one request, never retried, the session released", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));

      const outcome = track(
        settleSharedSessionAttempt(
          paramsFor(target()),
          new AbortController().signal,
        ),
      );
      await flush();
      attach.drop();
      await flush();

      expect(outcome).toEqual({ done: true, value: "settled" });
      expect(attach.unaryCalls).toHaveLength(1);
      expect(attach.readyListeners()).toBe(0);
      expect(attach.released()).toBe(1);
    });

    it("leaves no rejection unhandled when the parked request is dropped", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const unhandled: unknown[] = [];
      const collect = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", collect);
      try {
        const outcome = track(
          settleSharedSessionAttempt(
            paramsFor(target()),
            new AbortController().signal,
          ),
        );
        await flush();
        attach.drop();
        await flush();
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });

        expect(outcome).toEqual({ done: true, value: "settled" });
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", collect);
      }
    });

    it("stops listening to the caller's signal once it has settled", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const controller = new AbortController();
      const added = vi.spyOn(controller.signal, "addEventListener");
      const removed = vi.spyOn(controller.signal, "removeEventListener");

      const outcome = track(
        settleSharedSessionAttempt(paramsFor(target()), controller.signal),
      );
      await flush();
      attach.answer();
      await flush();

      expect(outcome).toEqual({ done: true, value: "settled" });
      const listened = added.mock.calls.filter(([type]) => type === "abort");
      expect(listened).toHaveLength(1);
      expect(removed.mock.calls.filter(([type]) => type === "abort")).toEqual(
        listened,
      );
    });

    it("settles and releases the session when the caller aborts, without waiting on the attempt", async () => {
      const attach = fakeAttach();
      factory.mockReturnValue(transportOf(attach));
      const controller = new AbortController();

      const outcome = track(
        settleSharedSessionAttempt(paramsFor(target()), controller.signal),
      );
      await flush();
      controller.abort();
      await flush();

      expect(outcome).toEqual({ done: true, value: "settled" });
      expect(attach.released()).toBe(1);
    });

    it.each([
      ["closed", (attach: FakeAttach) => attach.setClosed(true)],
      [
        "terminally fatal",
        (attach: FakeAttach) => {
          attach.setTerminalFatal({
            code: "SANDBOX_FROZEN",
            reason: "paused",
            incompatibleMethods: null,
            upgradeGuidance: null,
          });
        },
      ],
    ])(
      "settles at once, sending nothing, for a session that is already %s",
      async (_state, end) => {
        const attach = fakeAttach();
        end(attach);
        factory.mockReturnValue(transportOf(attach));

        const outcome = await settleSharedSessionAttempt(
          paramsFor(target()),
          new AbortController().signal,
        );

        expect(outcome).toBe("settled");
        expect(attach.unaryCalls).toHaveLength(0);
        expect(attach.released()).toBe(1);
      },
    );

    it("settles, and sends nothing, when the transport is refused before any dial", async () => {
      factory.mockReturnValue(null);

      const outcome = await settleSharedSessionAttempt(
        paramsFor(target()),
        new AbortController().signal,
      );

      expect(outcome).toBe("settled");
    });
  });

  it("runs for a remote target that reports itself offline, and settles when the peer answers", async () => {
    const attach = fakeAttach();
    mocks.createRemoteHostTransport.mockReturnValue(transportOf(attach));
    const offline: RemoteHostDirectoryEntry = {
      ...REMOTE,
      remoteStatus: { ...REMOTE.remoteStatus, connectivity: "offline" },
    };

    const outcome = track(
      settleSharedSessionAttempt(
        paramsFor(offline),
        new AbortController().signal,
      ),
    );
    await flush();

    expect(attach.unaryCalls).toHaveLength(1);
    attach.answer();
    await flush();

    expect(outcome).toEqual({ done: true, value: "settled" });
  });

  it("opens nothing for a local target: it is not shared, and no socket is made", async () => {
    const outcome = await settleSharedSessionAttempt(
      paramsFor(mockLocalHostEntry),
      new AbortController().signal,
    );

    expect(outcome).toBe("not-shared");
    expect(mocks.createRemoteHostTransport).not.toHaveBeenCalled();
    expect(mocks.createPoolHostTransport).not.toHaveBeenCalled();
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("builds nothing for a host below the version floor", async () => {
    const below: RemoteHostDirectoryEntry = {
      ...REMOTE,
      version: "1.0.0",
      remoteStatus: { ...REMOTE.remoteStatus, appVersion: "1.0.0" },
    };

    const outcome = await settleSharedSessionAttempt(
      paramsFor(below),
      new AbortController().signal,
    );

    expect(outcome).toBe("settled");
    expect(mocks.createRemoteHostTransport).not.toHaveBeenCalled();
  });

  it("starts the session even when the caller built its params without autoStart", async () => {
    const attach = fakeAttach();
    mocks.createRemoteHostTransport.mockReturnValue(transportOf(attach));
    const params = { ...paramsFor(REMOTE), autoStart: false };

    void settleSharedSessionAttempt(params, new AbortController().signal);
    await flush();

    expect(attach.started()).toBe(1);
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
  });
});
