import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostTransportFailureError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  mintIngestFenceIdentity,
  newestIngestFenceIdentity,
} from "@/stores/epics/open-epic/ingest-fence-identity";

const TASK_ID = "epic-restart";
type CloudListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listCloudChats"
>;

interface Fixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly requests: { value: number };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function transientListError(requestId: string): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "cloud list temporarily unavailable",
    requestId,
    method: "epic.listCloudChats",
    fatalDetails: null,
  });
}

function createFixture(
  succeedsOnRequest: number,
  successfulAnswer: () => Promise<CloudListResponse> = () =>
    Promise.resolve({ chats: [] }),
): Fixture {
  const requests = { value: 0 };
  const queryClient = createAppQueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `cloud-list-${String(requests.value + 1)}`,
      handlers: {
        "epic.listCloudChats": () => {
          requests.value += 1;
          if (requests.value < succeedsOnRequest) {
            return Promise.reject(
              transientListError(`cloud-list-${String(requests.value)}`),
            );
          }
          return successfulAnswer();
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, props.children);
  return { client, queryClient, requests, Wrapper };
}

describe("useCloudChatList recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Identity AND verdict: a cloud-chat read needs a viewer id and a
    // `signed-in` status, or the query is disabled and never recovers because
    // it never ran.
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "viewer-1", username: "viewer-1" },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("recovers from a transient startup failure without reopening the tab", async () => {
    const fixture = createFixture(4);
    const rendered = renderHook(
      () =>
        useCloudChatList({
          client: fixture.client,
          taskId: TASK_ID,
          enabled: true,
        }),
      { wrapper: fixture.Wrapper },
    );

    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (rendered.result.current.isSuccess) break;
      await flushTimers(30_000);
    }

    expect(fixture.requests.value).toBe(4);
    expect(rendered.result.current.data?.chats).toEqual([]);
  });

  it("refetches immediately when the host transport reports recovery", async () => {
    const fixture = createFixture(2);
    // `data` is read DURING render: the hook's own reads narrow the query's
    // tracked props (`isError`, and `data` while errored), so a result that
    // nothing reads in render is not re-rendered when the refetch succeeds.
    const rendered = renderHook(
      () => {
        const query = useCloudChatList({
          client: fixture.client,
          taskId: TASK_ID,
          enabled: true,
        });
        return { data: query.data };
      },
      { wrapper: fixture.Wrapper },
    );

    await flushTimers(0);
    expect(fixture.requests.value).toBe(1);

    // No retry-delay time passes. The HostClient's recovery signal invalidates
    // the active host scope and the list asks again immediately.
    fixture.client.notifyHostAvailabilityRecovered(
      mockLocalHostEntry.hostId,
      "reconnect",
    );
    await flushTimers(0);

    expect(fixture.requests.value).toBe(2);
    expect(rendered.result.current.data?.chats).toEqual([]);
  });

  it("keeps the identity captured when a successful retry was sent", async () => {
    let resolveAnswer = (): void => {
      throw new Error("the successful retry was not held");
    };
    const answer = new Promise<CloudListResponse>((resolve) => {
      resolveAnswer = () => resolve({ chats: [] });
    });
    const fixture = createFixture(2, () => answer);
    const askedIn = newestIngestFenceIdentity();
    const rendered = renderHook(
      () =>
        useCloudChatList({
          client: fixture.client,
          taskId: TASK_ID,
          enabled: true,
        }),
      { wrapper: fixture.Wrapper },
    );

    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (fixture.requests.value === 2) break;
      await flushTimers(30_000);
    }
    expect(fixture.requests.value).toBe(2);
    expect(rendered.result.current.isFetching).toBe(true);

    const nextSession = { value: 0 };
    await act(async () => {
      nextSession.value = mintIngestFenceIdentity();
      resolveAnswer();
      await answer;
    });

    expect(nextSession.value).toBeGreaterThan(askedIn);
    await waitFor(() =>
      expect(rendered.result.current.data?.lastRead?.askedIn).toBe(askedIn),
    );
    expect(rendered.result.current.data?.lastRead?.askedIn).not.toBe(
      nextSession.value,
    );
    expect(rendered.result.current.data?.chats).toEqual([]);
  });
});

async function flushTimers(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
