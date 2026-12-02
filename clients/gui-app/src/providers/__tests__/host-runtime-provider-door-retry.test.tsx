import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEffect, type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  RetryableTransportError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markUpdateRestartRefusedBeforeEntry } from "@traycer/protocol/host-transport/remote/rpc-types";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearHostDoorState,
  hostDoorStateFor,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { installAuthValidationFetch } from "../../../__tests__/test-browser-apis";

/**
 * The unary messenger `HostRuntimeProvider` composes, with only the transport
 * under it scripted: every send of `environment.status` fails retryably.
 */
const HOST_ID = mockLocalHostEntry.hostId;
const sends = { count: 0 };

function failingTransport(): IHostMessenger<HostRpcRegistry> {
  const fail = (method: string): Promise<never> => {
    if (method === "environment.status") sends.count += 1;
    return Promise.reject(
      new RetryableTransportError({
        replaySafetyFromKey: false,
        code: "RPC_ERROR",
        message: "dial failed",
        requestId: "req-provider-door",
        method,
        fatalDetails: null,
      }),
    );
  };
  return {
    request: (method) => fail(method),
    requestWithResponseTimeout: (method) => fail(method),
  };
}

/** Rendered only once the provider has started: hands out its binding. */
function StartedRuntime(props: {
  readonly onStarted: (binding: HostRuntimeBinding<HostRpcRegistry>) => void;
}): ReactNode {
  const binding = useHostBinding();
  const { onStarted } = props;
  useEffect(() => {
    if (binding !== null) onStarted(binding);
  }, [binding, onStarted]);
  return null;
}

/**
 * The provider, signed in and started. A door state noted any earlier is
 * dropped: startup writes the auth store while it still reads signed out.
 */
async function startProvider(
  messengerFactory: () => IHostMessenger<HostRpcRegistry>,
): Promise<HostRuntimeBinding<HostRpcRegistry>> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  await runnerHost.tokenStore.signIn(
    { token: "user-token", refreshToken: "user-token-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  const started = Promise.withResolvers<HostRuntimeBinding<HostRpcRegistry>>();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() =>
            Promise.resolve({ kind: "hosts", entries: [mockLocalHostEntry] })
          }
          fallback={null}
        >
          <StartedRuntime onStarted={started.resolve} />
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  const binding = await started.promise;
  expect(useAuthStore.getState().status).toBe("signed-in");
  return binding;
}

/** One status read of the computer through the runtime's own client, to its end. */
async function readStatusToItsEnd(
  binding: HostRuntimeBinding<HostRpcRegistry>,
): Promise<unknown> {
  return binding.hostClient
    .createRequesterForHostId(HOST_ID)
    .requestWithSignal("environment.status", {}, new AbortController().signal)
    .then(
      () => null,
      (cause: unknown) => cause,
    );
}

describe("the unary messenger HostRuntimeProvider composes", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    sends.count = 0;
    restoreFetch = installAuthValidationFetch();
  });

  afterEach(() => {
    cleanup();
    clearHostDoorState(HOST_ID);
    useAuthStore.getState().setSignedOut();
    restoreFetch();
  });

  it("sends a call once to a computer nobody is signed in on", async () => {
    const binding = await startProvider(failingTransport);
    noteHostDoorState({
      hostId: HOST_ID,
      kind: "nobody-signed-in",
      detail: null,
    });

    const failure = await readStatusToItsEnd(binding);

    expect(failure).toBeInstanceOf(RetryableTransportError);
    expect(hostDoorStateFor(HOST_ID)?.kind).toBe("nobody-signed-in");
    expect(sends.count).toBe(1);
  });

  it.each([null, "host-claimed"] as const)(
    "control: makes every attempt of the app's budget when the computer's door state is %s",
    async (kind) => {
      const binding = await startProvider(failingTransport);
      if (kind !== null)
        noteHostDoorState({ hostId: HOST_ID, kind, detail: null });

      const failure = await readStatusToItsEnd(binding);

      expect(failure).toBeInstanceOf(RetryableTransportError);
      expect(hostDoorStateFor(HOST_ID)?.kind ?? null).toBe(kind);
      expect(sends.count).toBe(DEFAULT_TRANSPORT_RETRY_POLICY.maxRetries + 1);
    },
  );

  it.each([
    ["host.update.install", 1],
    ["host.update.continue", 1],
    ["host.update.activate", 1],
    ["environment.status", DEFAULT_TRANSPORT_RETRY_POLICY.maxRetries + 1],
  ] as const)(
    "routes %s through its production retry policy",
    async (method, attempts) => {
      const refusal = markUpdateRestartRefusedBeforeEntry(
        new RetryableTransportError({
          code: "RPC_ERROR",
          method,
          message: "installing an update",
          requestId: "provider-refusal",
          fatalDetails: null,
          replaySafetyFromKey: false,
        }),
      );
      const calls: string[] = [];
      const fail = (sentMethod: string): Promise<never> => {
        if (sentMethod === method) calls.push(sentMethod);
        return Promise.reject(refusal);
      };
      const binding = await startProvider(() => ({
        request: fail,
        requestWithResponseTimeout: fail,
      }));
      const requester = binding.hostClient.createRequesterForHostId(HOST_ID);
      let pending: Promise<unknown>;
      if (method === "host.update.install") {
        pending = requester.request(method, {
          version: "1.6.0",
          force: false,
          acceptStoreFormatLoss: false,
        });
      } else if (method === "environment.status") {
        pending = requester.request(method, {});
      } else {
        pending = requester.request(method, {
          attemptId: "attempt-1",
          force: false,
        });
      }
      await expect(pending).rejects.toBe(refusal);
      expect(calls).toHaveLength(attempts);
    },
  );
});
