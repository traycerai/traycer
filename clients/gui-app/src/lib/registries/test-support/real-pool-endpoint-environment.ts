import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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

export interface RealPoolEndpointRig {
  readonly transports: PoolTransportForTest[];
  readonly workers: InProcessEpicRuntimeWorker[];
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
  const bearerSource = {
    identity: { userId: "pool-t8-test-user" },
    getBearerToken: () => "pool-t8-test-bearer",
  };
  const openPoolTransport = (target: FakePoolEndpoint) =>
    target.openTransport("pool-t8-test-user", () => bearerSource);
  const openCurrentPoolTransport = (): PoolTransportForTest => {
    const currentEndpoint =
      typeof endpoint === "function" ? endpoint() : endpoint;
    const transport = openPoolTransport(currentEndpoint);
    transports.push(transport);
    return transport;
  };
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    resolveHostClient: resolveHostClient ?? (() => null),
    openTransport: (hostId) => {
      if (hostId !== POOL_HOST_ID) {
        return fakeDurableStreamTransports().opener(hostId);
      }
      return openCurrentPoolTransport().durableTransport;
    },
    // One real transport to the pool, up to the end of one attach and no further.
    attemptSharedSession: async (hostId: string, signal: AbortSignal) => {
      if (hostId !== POOL_HOST_ID) return "not-shared";
      const { remoteTransport } = openCurrentPoolTransport();
      const { session, streamClient } = remoteTransport;
      try {
        if (
          signal.aborted ||
          session.isClosed() ||
          session.terminalFatal() !== null ||
          session.isReady()
        ) {
          return "settled";
        }
        await new Promise<void>((resolve) => {
          const stopWatchingReady = session.subscribeAvailabilityRecovered(() =>
            resolve(),
          );
          signal.addEventListener("abort", () => {
            stopWatchingReady();
            resolve();
          });
          void session
            .sendUnary(
              "host.status",
              {},
              null,
              signal,
              null,
              undefined,
              false,
              null,
            )
            .catch(() => undefined)
            .finally(() => resolve());
        });
        return "settled";
      } finally {
        streamClient.close("pool-test-attempt-settled");
      }
    },
  });
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = createProxiedInProcessEpicRuntimeWorker();
    workers.push(worker);
    return worker.createWorker();
  });
  return { transports, workers, openPoolTransport };
}
