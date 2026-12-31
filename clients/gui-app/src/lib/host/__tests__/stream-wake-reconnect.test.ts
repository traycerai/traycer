import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";

// Register online, resume and network listeners in order. A failed setup
// returns no disposer, so roll back prior registrations. Dispose all on exit.
const mocks = vi.hoisted(() => ({
  onWakeReconnect: vi.fn(),
  offOnline: vi.fn(),
}));

vi.mock("@/lib/host/wake-reconnect", () => ({
  onWakeReconnect: mocks.onWakeReconnect,
}));

import {
  resetRemoteResumeSweepForTest,
  subscribeStreamWakeReconnect,
  wakeReconnectOptions,
} from "@/lib/host/stream-wake-reconnect";
import {
  RELAY_WAKE_PROBE_TIMEOUT_BACKGROUNDED_MS,
  WAKE_FORCE_RECONNECT_AFTER_BACKGROUND_MS,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  acquireHostConnection,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";

const LOCAL_TARGET: HostDirectoryEntry = {
  hostId: "host-a",
  label: "host-a",
  kind: "local",
  websocketUrl: null,
  version: null,
  transportDialability: "dialable",
};

function makeClient() {
  // Use the real factory to avoid a cast. A local client stays idle until
  // subscription.
  const client = buildHostStreamClient({
    target: LOCAL_TARGET,
    userId: "user-a",
    endpoint: () => null,
    bearer: () => null,
    // Local ignores remote mint, sweep and auto-start flags. Fail closed so
    // changing the fixture to remote cannot silently mint a grant.
    cloudAuthorized: () => false,
    authnBaseUrl: "http://localhost:5005",
    auth: null,
    hostTokens: inertHostTokenSource(),
    proactiveWakeEligible: true,
    autoStart: false,
    watchHostTokens: true,
  });
  if (client === null) {
    throw new Error("expected a local WsStreamClient, got null");
  }
  return client;
}

function makeRunnerHost() {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

beforeEach(() => {
  mocks.onWakeReconnect.mockReset();
  mocks.offOnline.mockReset();
  mocks.onWakeReconnect.mockReturnValue(mocks.offOnline);
  // Reset the module-wide flag so earlier tests cannot suppress registration.
  resetRemoteResumeSweepForTest();
});

describe("subscribeStreamWakeReconnect", () => {
  it("disposes the 'online' listener if onSystemResumed throws, then rethrows", () => {
    const runnerHost = makeRunnerHost();
    const resumeError = new Error("resume wiring failed");
    vi.spyOn(runnerHost, "onSystemResumed").mockImplementation(() => {
      throw resumeError;
    });

    expect(() =>
      subscribeStreamWakeReconnect(makeClient(), runnerHost),
    ).toThrow(resumeError);
    expect(mocks.offOnline).toHaveBeenCalledTimes(1);
  });

  it("rolls back the 'online' AND resume listeners if onNetworkPathChanged throws, then rethrows", () => {
    const runnerHost = makeRunnerHost();
    const resumeDispose = vi.fn();
    vi.spyOn(runnerHost, "onSystemResumed").mockReturnValue({
      dispose: resumeDispose,
    });
    const networkError = new Error("network wiring failed");
    vi.spyOn(runnerHost, "onNetworkPathChanged").mockImplementation(() => {
      throw networkError;
    });

    expect(() =>
      subscribeStreamWakeReconnect(makeClient(), runnerHost),
    ).toThrow(networkError);
    expect(mocks.offOnline).toHaveBeenCalledTimes(1);
    expect(resumeDispose).toHaveBeenCalledTimes(1);
  });

  it("tears down all three subscriptions via the returned disposer on the happy path", () => {
    const runnerHost = makeRunnerHost();
    const resumeDispose = vi.fn();
    vi.spyOn(runnerHost, "onSystemResumed").mockReturnValue({
      dispose: resumeDispose,
    });
    const networkDispose = vi.fn();
    vi.spyOn(runnerHost, "onNetworkPathChanged").mockReturnValue({
      dispose: networkDispose,
    });

    const dispose = subscribeStreamWakeReconnect(makeClient(), runnerHost);
    expect(mocks.offOnline).not.toHaveBeenCalled();
    expect(resumeDispose).not.toHaveBeenCalled();
    expect(networkDispose).not.toHaveBeenCalled();

    dispose();
    expect(mocks.offOnline).toHaveBeenCalledTimes(1);
    expect(resumeDispose).toHaveBeenCalledTimes(1);
    expect(networkDispose).toHaveBeenCalledTimes(1);
  });

  it("maps a brief measured background to the short probe and a long one to a forced redial", () => {
    const client = makeClient();
    const reconnectAll = vi
      .spyOn(client, "reconnectAll")
      .mockImplementation(() => undefined);
    const runnerHost = makeRunnerHost();
    subscribeStreamWakeReconnect(client, runnerHost);

    // Brief background: probe, but on the mobile deadline, and a failed
    // probe redials immediately.
    runnerHost.emitSystemResumed({
      backgroundedForMs: WAKE_FORCE_RECONNECT_AFTER_BACKGROUND_MS - 1,
      screenLocked: false,
    });
    expect(reconnectAll).toHaveBeenLastCalledWith("wake-resume", {
      probeFirst: true,
      wakeProbe: {
        timeoutMs: RELAY_WAKE_PROBE_TIMEOUT_BACKGROUNDED_MS,
        immediateRedialOnFailure: true,
      },
    });

    // At the threshold skip probing and assume the socket was lost.
    runnerHost.emitSystemResumed({
      backgroundedForMs: WAKE_FORCE_RECONNECT_AFTER_BACKGROUND_MS,
      screenLocked: false,
    });
    expect(reconnectAll).toHaveBeenLastCalledWith("wake-resume", {
      probeFirst: false,
      wakeProbe: null,
    });
  });

  it("keeps the default probe for a resume that cannot state its dwell, and forces on a network-path change", () => {
    const client = makeClient();
    const reconnectAll = vi
      .spyOn(client, "reconnectAll")
      .mockImplementation(() => undefined);
    const runnerHost = makeRunnerHost();
    subscribeStreamWakeReconnect(client, runnerHost);

    runnerHost.emitSystemResumed({
      backgroundedForMs: null,
      screenLocked: false,
    });
    expect(reconnectAll).toHaveBeenLastCalledWith("wake-resume", {
      probeFirst: true,
      wakeProbe: null,
    });

    // The network moved under live sockets: no probe answer can vouch for
    // the old path, so replace.
    runnerHost.emitNetworkPathChanged();
    expect(reconnectAll).toHaveBeenLastCalledWith("wake-network", {
      probeFirst: false,
      wakeProbe: null,
    });
  });

  it("maps wake-online to the default probe - the network returning says nothing about a measured background", () => {
    expect(wakeReconnectOptions("wake-online", null)).toEqual({
      probeFirst: true,
      wakeProbe: null,
    });
  });

  it("installs the process-wide resume sweep once, however many clients subscribe", () => {
    const runnerHost = makeRunnerHost();
    const resumeSpy = vi
      .spyOn(runnerHost, "onSystemResumed")
      .mockReturnValue({ dispose: vi.fn() });

    subscribeStreamWakeReconnect(makeClient(), runnerHost);
    // One per-client subscription, plus the sweep on its first install.
    expect(resumeSpy).toHaveBeenCalledTimes(2);

    subscribeStreamWakeReconnect(makeClient(), runnerHost);
    // Each client owns its local redial. Two clients share one process-wide
    // sweep, giving three registrations.
    expect(resumeSpy).toHaveBeenCalledTimes(3);
  });

  it("reopens a host stream waiting out its reopen backoff once per app resume", () => {
    vi.useFakeTimers();
    const runnerHost = makeRunnerHost();
    const connection = acquireHostConnection("host-a");
    const reopen = vi.fn();
    const lane = connection.reconnect.openReopenLane(
      reopen,
      isReopenableHostStreamClose,
    );
    const closed: StreamCloseReason = {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: "INTERNAL",
        reason: "test close",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    };
    const resumed = {
      backgroundedForMs: WAKE_FORCE_RECONNECT_AFTER_BACKGROUND_MS,
      screenLocked: false,
    };
    lane.scheduleAfterClose(closed);
    subscribeStreamWakeReconnect(makeClient(), runnerHost);

    runnerHost.emitSystemResumed(resumed);
    expect(reopen).toHaveBeenCalledTimes(1);

    // The reopen is refused again; a second pulse of the same wake leaves it
    // to its backoff.
    lane.scheduleAfterClose(closed);
    runnerHost.emitSystemResumed(resumed);
    expect(reopen).toHaveBeenCalledTimes(1);

    connection.release();
    resetHostConnectionRegistryForTest();
    vi.useRealTimers();
  });
});
