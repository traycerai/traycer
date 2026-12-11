import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { settleSharedSessionAttempt } from "@/hooks/host/use-host-stream-client-for";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { stubGlobalWebSocketToPoolEndpoint } from "@/lib/registries/test-support/fake-native-pool-websocket";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  poolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  createProxiedInProcessEpicRuntimeWorker,
  type InProcessEpicRuntimeWorker,
} from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import type {
  FakePoolEndpoint,
  PoolTransportForTest,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

/** The account every pool transport this environment opens is dialed as. */
export const POOL_TEST_USER_ID = "pool-t8-test-user";

export interface RealPoolEndpointRig {
  readonly transports: PoolTransportForTest[];
  readonly workers: InProcessEpicRuntimeWorker[];
  /** How many times the controller asked for a dial to the pool. */
  readonly attempts: { count: number };
  readonly openPoolTransport: (
    endpoint: FakePoolEndpoint,
  ) => PoolTransportForTest;
}

export function installRealPoolEndpointEnvironment(
  endpoint: FakePoolEndpoint | (() => FakePoolEndpoint),
  resolveHostClient:
    | ((hostId: string) => HostClient<HostRpcRegistry> | null)
    | null,
): RealPoolEndpointRig {
  const transports: PoolTransportForTest[] = [];
  const workers: InProcessEpicRuntimeWorker[] = [];
  const attempts = { count: 0 };
  const bearerSource = {
    identity: { userId: POOL_TEST_USER_ID },
    getBearerToken: () => "pool-t8-test-bearer",
  };
  const openPoolTransport = (target: FakePoolEndpoint) =>
    target.openTransport(POOL_TEST_USER_ID, () => bearerSource);
  const openCurrentPoolTransport = (): PoolTransportForTest => {
    const currentEndpoint =
      typeof endpoint === "function" ? endpoint() : endpoint;
    const transport = openPoolTransport(currentEndpoint);
    transports.push(transport);
    return transport;
  };
  const attemptRunnerHost = new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    resolveHostClient: resolveHostClient ?? (() => null),
    openTransport: (hostId) => {
      if (hostId !== POOL_HOST_ID) {
        return fakeDurableStreamTransports().opener(hostId);
      }
      return openCurrentPoolTransport().durableTransport;
    },
    // The app's own attach attempt, dialing through the stubbed native socket.
    attemptSharedSession: (hostId: string, signal: AbortSignal) => {
      if (hostId !== POOL_HOST_ID) return Promise.resolve("not-shared");
      attempts.count += 1;
      const currentEndpoint =
        typeof endpoint === "function" ? endpoint() : endpoint;
      stubGlobalWebSocketToPoolEndpoint(currentEndpoint);
      const target = poolHostDirectoryEntry(currentEndpoint.url);
      if (target === null) throw new Error("expected a pool directory entry");
      return settleSharedSessionAttempt(
        {
          target,
          endpoint: () => dialableHostEndpoint(target),
          bearer: () => bearerSource,
          cloudAuthorized: () => true,
          authnBaseUrl: "https://example.com",
          auth: null,
          hostTokens: attemptRunnerHost.hostTokens,
          userId: POOL_TEST_USER_ID,
          proactiveWakeEligible: true,
          autoStart: true,
          watchHostTokens: true,
        },
        signal,
      );
    },
  });
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = createProxiedInProcessEpicRuntimeWorker();
    workers.push(worker);
    return worker.createWorker();
  });
  return { transports, workers, attempts, openPoolTransport };
}
