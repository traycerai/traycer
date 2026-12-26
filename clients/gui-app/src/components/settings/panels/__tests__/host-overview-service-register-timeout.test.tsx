const toastMocks = vi.hoisted(() => ({
  base: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  message: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(toastMocks.base, {
    success: toastMocks.success,
    error: toastMocks.error,
    info: toastMocks.info,
    message: toastMocks.message,
  }),
}));

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  type MutationCacheNotifyEvent,
} from "@tanstack/react-query";
import type { JSX, ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostTransportFailureError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { markMayHaveReachedHost } from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  HostServiceRegisterResponse,
  HostServiceStatusResponse,
} from "@traycer/protocol/host/maintenance/index";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/host-service-register-response-timeout";
import { useOverviewOsService } from "@/components/settings/panels/host-overview-os-service";
import type { OsServiceSectionProps } from "@/components/settings/panels/host-overview-os-service-section";
import {
  resetHostServiceWriteLatchesForTest,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";

const HOST_ID = mockLocalHostEntry.hostId;
const HOST_NAME = "Mac mini";
const REGISTER_RESTART_LATCH_MS =
  HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS + 15_000;

const RUNNING_STATUS: HostServiceStatusResponse = {
  outcome: "ok",
  state: "running",
  label: "ai.traycer.host",
  manifestPath: "/tmp/ai.traycer.host.plist",
};

function buildHostClient(
  register: () =>
    | Promise<HostServiceRegisterResponse>
    | HostServiceRegisterResponse,
): {
  readonly requester: HostClient<HostRpcRegistry>;
  readonly messenger: IHostMessenger<HostRpcRegistry>;
} {
  const mockMessenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "service-register-req",
    handlers: { "host.service.register": register },
  });
  // Thin forwarding surface so spying on `messenger.request` observes only
  // `HostClient`'s own entry-point choice rather than `MockHostMessenger`'s
  // internal `requestWithResponseTimeout -> this.request` self-delegation.
  const messenger: IHostMessenger<HostRpcRegistry> = {
    request: (method, params, options) =>
      mockMessenger.request(method, params, options),
    requestWithResponseTimeout: (method, params, responseTimeoutMs, options) =>
      mockMessenger.requestWithResponseTimeout(
        method,
        params,
        responseTimeoutMs,
        options,
      ),
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-service-register",
    }),
  );
  return { requester: spine.createRequester(mockLocalHostEntry), messenger };
}

function droppedRegisterConnection(): HostTransportFailureError {
  const error = new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "WebSocket closed before response frame",
    requestId: "service-register-req",
    method: "host.service.register",
    fatalDetails: null,
  });
  markMayHaveReachedHost(error);
  return error;
}

function registerRestartLikelyAt(): number | null {
  return (
    useHostServiceWriteLatchStore.getState().byHost[HOST_ID]
      ?.registerRestartLikelyAt ?? null
  );
}

interface ServiceHookProps {
  readonly scopeUsable: boolean;
}

interface MountedOverviewOsService {
  readonly hook: RenderHookResult<OsServiceSectionProps, ServiceHookProps>;
  readonly queryClient: QueryClient;
}

function mountOverviewOsService(options: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly scopeUsable: boolean;
  readonly refetchStatus: () => void;
}): MountedOverviewOsService {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const Wrapper = (props: { readonly children: ReactNode }): JSX.Element => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  const hook = renderHook(
    (hookProps: ServiceHookProps): OsServiceSectionProps =>
      useOverviewOsService({
        client: options.client,
        hostName: HOST_NAME,
        status: RUNNING_STATUS,
        loading: false,
        statusFailed: false,
        statusDegrade: null,
        registerDegrade: null,
        deregisterDegrade: null,
        busy: false,
        foregroundRun: false,
        hostId: HOST_ID,
        scopeUsable: hookProps.scopeUsable,
        refetchStatus: options.refetchStatus,
        settledBusy: false,
        settledBusySessionCount: null,
        settledBusyBreakdown: null,
      }),
    {
      initialProps: { scopeUsable: options.scopeUsable },
      wrapper: Wrapper,
    },
  );
  return { hook, queryClient };
}

function nextRegisterSettle(queryClient: QueryClient): Promise<void> {
  const settled = Promise.withResolvers<void>();
  const unsubscribe = queryClient.getMutationCache().subscribe(
    notifyManager.batchCalls((event: MutationCacheNotifyEvent) => {
      if (event.type !== "updated") return;
      const status = event.mutation.state.status;
      if (status !== "success" && status !== "error") return;
      unsubscribe();
      settled.resolve();
    }),
  );
  return settled.promise;
}

function installFakeClockWithMicrotaskQueryNotify(): void {
  vi.useFakeTimers();
  notifyManager.setScheduler(queueMicrotask);
  onTestFinished(() => {
    notifyManager.setScheduler(defaultScheduler);
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  resetHostServiceWriteLatchesForTest();
});

describe("host.service.register response budget and restart latch", () => {
  it("dispatches host.service.register with the declared 126 s response budget, not plain request", async () => {
    const { requester, messenger } = buildHostClient(() => ({ outcome: "ok" }));
    const messengerTimeoutSpy = vi.spyOn(
      messenger,
      "requestWithResponseTimeout",
    );
    const messengerPlainRequestSpy = vi.spyOn(messenger, "request");
    const { hook } = mountOverviewOsService({
      client: requester,
      scopeUsable: true,
      refetchStatus: vi.fn(),
    });

    act(() => {
      hook.result.current.onRegister();
    });

    await waitFor(() => {
      expect(toastMocks.success).toHaveBeenCalledWith(
        `Re-registered ${HOST_NAME}'s service`,
      );
    });
    expect(messengerPlainRequestSpy).not.toHaveBeenCalled();
    expect(messengerTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(messengerTimeoutSpy.mock.calls[0]?.slice(0, 3)).toEqual([
      "host.service.register",
      {},
      HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS,
    ]);
  });

  it("unlocks immediately when the host answers ok quickly instead of staying locked for 141 s", async () => {
    installFakeClockWithMicrotaskQueryNotify();
    const dispatched = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<HostServiceRegisterResponse>();
    const { requester } = buildHostClient(() => {
      dispatched.resolve();
      return answer.promise;
    });
    const refetchStatus = vi.fn();
    const { hook, queryClient } = mountOverviewOsService({
      client: requester,
      scopeUsable: true,
      refetchStatus,
    });

    expect(hook.result.current.registerPending).toBe(false);
    expect(registerRestartLikelyAt()).toBeNull();

    const settled = nextRegisterSettle(queryClient);
    await act(async () => {
      hook.result.current.onRegister();
      await Promise.race([dispatched.promise, settled]);
    });

    expect(hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();

    await advance(1_000);
    expect(hook.result.current.registerPending).toBe(true);

    await act(async () => {
      answer.resolve({ outcome: "ok" });
      await settled;
    });

    expect(hook.result.current.registerPending).toBe(false);
    expect(registerRestartLikelyAt()).toBeNull();
    expect(toastMocks.success).toHaveBeenCalledWith(
      `Re-registered ${HOST_NAME}'s service`,
    );
    expect(toastMocks.info).not.toHaveBeenCalled();
    expect(refetchStatus).not.toHaveBeenCalled();
  });

  it("unlocks immediately and toasts the failure without Lost contact when an older host answers cli-failed at 60 s", async () => {
    installFakeClockWithMicrotaskQueryNotify();
    const dispatched = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<HostServiceRegisterResponse>();
    const { requester } = buildHostClient(() => {
      dispatched.resolve();
      return answer.promise;
    });
    const { hook, queryClient } = mountOverviewOsService({
      client: requester,
      scopeUsable: true,
      refetchStatus: vi.fn(),
    });

    const settled = nextRegisterSettle(queryClient);
    await act(async () => {
      hook.result.current.onRegister();
      await Promise.race([dispatched.promise, settled]);
    });
    await advance(60_000);
    expect(hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();

    await act(async () => {
      answer.resolve({ outcome: "cli-failed", message: null });
      await settled;
    });

    expect(hook.result.current.registerPending).toBe(false);
    expect(registerRestartLikelyAt()).toBeNull();
    expect(toastMocks.error).toHaveBeenCalledTimes(1);
    expect(toastMocks.error).toHaveBeenCalledWith(
      `${HOST_NAME} couldn't register its OS service.`,
    );
    expect(toastMocks.info).not.toHaveBeenCalled();
  });

  it("holds the restart latch for 141 s (budget + 15 s) after a dropped connection and refetches status on release", async () => {
    installFakeClockWithMicrotaskQueryNotify();
    const { requester } = buildHostClient(() =>
      Promise.reject(droppedRegisterConnection()),
    );
    const refetchStatus = vi.fn();
    const { hook, queryClient } = mountOverviewOsService({
      client: requester,
      scopeUsable: true,
      refetchStatus,
    });

    const settled = nextRegisterSettle(queryClient);
    await act(async () => {
      hook.result.current.onRegister();
      await settled;
    });

    expect(toastMocks.info).toHaveBeenCalledWith(
      `Lost contact with ${HOST_NAME} while re-registering — it is probably restarting.`,
    );
    expect(hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();

    await advance(45_000);
    expect(hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();
    expect(refetchStatus).not.toHaveBeenCalled();

    await advance(REGISTER_RESTART_LATCH_MS - 1 - 45_000);
    expect(hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();
    expect(refetchStatus).not.toHaveBeenCalled();

    await advance(1);
    expect(hook.result.current.registerPending).toBe(false);
    expect(registerRestartLikelyAt()).toBeNull();
    expect(refetchStatus).toHaveBeenCalledTimes(1);
  });

  it("releases the armed 141 s latch immediately when scopeUsable flips true to false or false to true", async () => {
    installFakeClockWithMicrotaskQueryNotify();
    const { requester } = buildHostClient(() =>
      Promise.reject(droppedRegisterConnection()),
    );
    const refetchStatus = vi.fn();
    const firstMount = mountOverviewOsService({
      client: requester,
      scopeUsable: true,
      refetchStatus,
    });

    const firstSettled = nextRegisterSettle(firstMount.queryClient);
    await act(async () => {
      firstMount.hook.result.current.onRegister();
      await firstSettled;
    });
    expect(firstMount.hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();

    act(() => {
      firstMount.hook.rerender({ scopeUsable: false });
    });
    expect(firstMount.hook.result.current.registerPending).toBe(false);
    expect(registerRestartLikelyAt()).toBeNull();
    firstMount.hook.unmount();

    const secondMount = mountOverviewOsService({
      client: requester,
      scopeUsable: false,
      refetchStatus,
    });
    const secondSettled = nextRegisterSettle(secondMount.queryClient);
    await act(async () => {
      secondMount.hook.result.current.onRegister();
      await secondSettled;
    });
    expect(secondMount.hook.result.current.registerPending).toBe(true);
    expect(registerRestartLikelyAt()).not.toBeNull();

    act(() => {
      secondMount.hook.rerender({ scopeUsable: true });
    });
    expect(secondMount.hook.result.current.registerPending).toBe(false);
    expect(registerRestartLikelyAt()).toBeNull();
    expect(refetchStatus).not.toHaveBeenCalled();
  });
});
