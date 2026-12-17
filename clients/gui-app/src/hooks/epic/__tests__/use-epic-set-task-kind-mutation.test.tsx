import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ListPinnedTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { AuthService } from "@/lib/auth/auth-service";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostQueryKeys } from "@/lib/query-keys";
import { LIST_PINNED_TASKS_REQUEST } from "@/lib/view-replica/pinned-replica";
import { taskLight } from "@/lib/view-replica/__tests__/replica-fixtures";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

const VIEWER = "user-1";
const OTHER_USER = "user-2";
const HOST_A = "host-a";

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: "Viewer", email: "viewer@example.com" },
      { userId: VIEWER, username: "viewer" },
      [],
    );
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

describe("useEpicSetTaskKind", () => {
  it("invalidates cached epic.listPinned entries for the signed-in viewer across any serving tier on success", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "set-kind-req-1",
      handlers: {
        "epic.setTaskKind": () => ({}),
      },
    });
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.example.invalid/sign-in",
      authnBaseUrl: "https://auth.example.invalid",
      localHost: {
        hostId: HOST_A,
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "2.0.0",
        pid: 1,
        systemHostName: "Workstation",
        displayName: "Workstation",
        availability: "available",
      },
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: true,
      traycerCli: undefined,
    });
    const auth = new AuthService({ runnerHost });
    const directory = new HostDirectoryService({
      runnerHost,
      remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      onRegistryPollTick: null,
      authContextId: null,
      credentialGeneration: null,
      localHostIdSeeder: null,
    });
    await directory.start();
    await directory.refresh();
    const runtime = new HostRuntime<HostRpcRegistry>({
      runnerHost,
      onHostTokenRenewal: () => undefined,
      registry: hostRpcRegistry,
      messenger,
      singleAttemptMessenger: null,
      requestContextProvider: auth.getRequestContextProvider(),
      directory,
      invalidator: createHostQueryInvalidator(queryClient),
      schedulingPolicy: hostRpcSchedulingPolicy,
      connectionRegistry: null,
      authorityRegistry: null,
      requestCoordinator: null,
      selectedHostId: () => HOST_A,
      servingDecision: () =>
        readHostServingDecision((hostId) => directory.findById(hostId)),
    });
    runtime.start();
    runtime.hostClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test",
        identity: { userId: VIEWER, username: VIEWER, providerHandle: VIEWER },
      }),
    );
    const binding: HostRuntimeBinding<HostRpcRegistry> = {
      runtime,
      hostClient: runtime.hostClient,
      directory,
      auth,
      hostId: null,
    };

    try {
      const poolPinnedKey = [
        ...hostQueryKeys.method(
          POOL_HOST_ID,
          "epic.listPinned",
          LIST_PINNED_TASKS_REQUEST,
        ),
        VIEWER,
      ];
      const hostPinnedKey = [
        ...hostQueryKeys.method(
          HOST_A,
          "epic.listPinned",
          LIST_PINNED_TASKS_REQUEST,
        ),
        VIEWER,
      ];
      const otherUserPinnedKey = [
        ...hostQueryKeys.method(
          POOL_HOST_ID,
          "epic.listPinned",
          LIST_PINNED_TASKS_REQUEST,
        ),
        OTHER_USER,
      ];
      const page: ListPinnedTasksResponse = {
        version: "5",
        tasks: [taskLight("epic-1", null)],
      };
      queryClient.setQueryData(poolPinnedKey, page);
      queryClient.setQueryData(hostPinnedKey, page);
      queryClient.setQueryData(otherUserPinnedKey, page);

      const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
        <HostRuntimeContext.Provider value={binding}>
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        </HostRuntimeContext.Provider>
      );

      const rendered = renderHook(() => useEpicSetTaskKind(), {
        wrapper: Wrapper,
      });

      await act(async () => {
        await rendered.result.current.mutateAsync({
          epicId: "epic-1",
          hostId: HOST_A,
          kind: "factory",
          appearance: { color: "green", mascot: null },
        });
      });

      expect(queryClient.getQueryState(poolPinnedKey)?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(hostPinnedKey)?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(otherUserPinnedKey)?.isInvalidated).toBe(
        false,
      );
    } finally {
      runtime.dispose();
      directory.dispose();
    }
  });
});
