import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  sandboxSetupOperationIds,
  sandboxSetupOriginChatFixtures,
  sandboxSetupStartResults,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { SandboxSetupStartRequest } from "@traycer/protocol/host/sandbox-setup";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useStartSandboxSetup } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";

type HttpAnswer = { readonly status: number; readonly text: string | null };
type HostCall = { readonly method: string; readonly params: unknown };

const state = vi.hoisted(() => ({
  httpCalls: [] as Array<{ readonly url: string; readonly method: string; readonly body: unknown }>,
  httpAnswer: { status: 200, text: '{"setupId":"33333333-3333-4333-8333-333333333333"}' } as HttpAnswer,
  hostCalls: [] as HostCall[],
  hostAnswer: null as unknown,
  hostFailure: null as unknown,
  hostGate: null as { readonly promise: Promise<unknown> } | null,
  hostStarted: null as (() => void) | null,
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupIdentity: () => ({
    auth: {
      environmentCloud: () => ({
        authnBaseUrl: "https://auth.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "sandbox-setup-test-token" },
        onOriginSignIn: () => true,
        transport: async (request: { readonly url: string; readonly method: string; readonly body: unknown }) => {
          state.httpCalls.push(request);
          const gate = state.httpAnswer;
          return gate;
        },
      }),
    },
    userId: "creator-user",
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: (args: { readonly method: string }) => ({
    mutateAsync: async (params: unknown) => {
      state.hostCalls.push({ method: args.method, params });
      state.hostStarted?.();
      const gate = state.hostGate;
      if (gate !== null) return await gate.promise;
      if (state.hostFailure !== null && state.hostCalls.length === 1)
        throw state.hostFailure;
      return state.hostAnswer;
    },
  }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function wrapper(queryClient: QueryClient) {
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function queryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function startInput(): Omit<SandboxSetupStartRequest, "setupId" | "operationId"> {
  const request = sandboxSetupOriginChatFixtures.linkedStartRequest;
  return {
    epicId: request.epicId,
    originChatId: request.originChatId,
    repository: request.repository,
    turnOnCount: request.turnOnCount,
    agent: request.agent,
    source: request.source,
  };
}

function startRequest() {
  return useStartSandboxSetup(
    "host-current",
    "env-1",
    sandboxSetupOriginChatFixtures.linkedStartRequest.repository,
    sandboxSetupOriginChatFixtures.linkedStartRequest.turnOnCount,
  );
}

beforeEach(() => {
  state.httpCalls.length = 0;
  state.httpAnswer = {
    status: 200,
    text: '{"setupId":"33333333-3333-4333-8333-333333333333"}',
  };
  state.hostCalls.length = 0;
  state.hostAnswer = sandboxSetupStartResults.accepted;
  state.hostFailure = null;
  state.hostGate = null;
  state.hostStarted = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("sandbox setup Start action concurrency", () => {
  it("ignores duplicate presses while the same-target host handover is outstanding", async () => {
    const client = queryClient();
    const hostGate = deferred<unknown>();
    const hostStarted = deferred<void>();
    state.hostGate = { promise: hostGate.promise };
    state.hostStarted = hostStarted.resolve;
    const { result } = renderHook(startRequest, { wrapper: wrapper(client) });
    const success = deferred<unknown>();

    act(() => result.current.mutate(startInput(), { onSuccess: success.resolve }));
    await hostStarted.promise;
    act(() => result.current.mutate(startInput(), { onSuccess: success.resolve }));
    expect(state.httpCalls).toHaveLength(1);
    expect(state.hostCalls).toHaveLength(1);

    await act(async () => hostGate.resolve(sandboxSetupStartResults.accepted));
    await success.promise;
    client.clear();
  });

  it("reuses one operationId and setupId after a lost host response", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(sandboxSetupOperationIds.offer);
    state.hostFailure = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "connection closed after the request was sent",
      requestId: "req-1",
      method: "sandboxSetup.start",
      fatalDetails: null,
    });
    const client = queryClient();
    const { result } = renderHook(startRequest, { wrapper: wrapper(client) });
    const success = deferred<unknown>();

    act(() => result.current.mutate(startInput(), { onSuccess: success.resolve }));
    await success.promise;

    expect(state.hostCalls).toHaveLength(2);
    expect(state.hostCalls[0]?.params).toEqual(state.hostCalls[1]?.params);
    expect(state.hostCalls[0]?.params).toMatchObject({
      setupId: "33333333-3333-4333-8333-333333333333",
      operationId: sandboxSetupOperationIds.offer,
    });
    client.clear();
  });
});
