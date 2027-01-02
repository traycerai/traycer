import { afterEach, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  ArchivedChatPagesRequest,
  ArchivedChatPagesResponse,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  invalidateArchivedChatRecords,
  invalidateArchivedChatRecordsOnHost,
  useArchiveWindowRefresh,
} from "@/hooks/chats/use-archive-window-refresh";

afterEach(cleanup);

const group = { kind: "bots" } as const;

function count(value: number): ArchivedChatPagesResponse {
  return { kind: "counts", counts: [{ kind: "count", group, count: value }] };
}

function mountCounts() {
  const params: ArchivedChatPagesRequest = {
    kind: "counts",
    epicId: "task",
    hasDocReplica: false,
    groups: [group],
  };
  const replies = [
    Promise.withResolvers<ArchivedChatPagesResponse>(),
    Promise.withResolvers<ArchivedChatPagesResponse>(),
  ] as const;
  const queryClient = createAppQueryClient();
  let reads = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {
      "epic.listArchivedChatRecords": () =>
        replies[reads++]?.promise ?? count(0),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const { result } = renderHook(
    () =>
      useArchiveWindowRefresh({
        client,
        params,
        cacheKeyIdentity: ["viewer"],
        options: { enabled: true },
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  return { result, queryClient, messenger, params, replies };
}

it("replaces a first count held across a removal and keeps the replacement when the old count arrives", async () => {
  const {
    result,
    queryClient,
    messenger,
    params,
    replies: [old, current],
  } = mountCounts();
  await waitFor(() => expect(messenger.calls).toHaveLength(1));

  act(() => invalidateArchivedChatRecords(queryClient, params.epicId));
  await waitFor(() => expect(messenger.calls).toHaveLength(2));

  await act(async () => {
    current.resolve(count(0));
    await current.promise;
  });
  await waitFor(() => expect(result.current.data).toEqual(count(0)));
  await act(async () => {
    old.resolve(count(1));
    await old.promise;
  });
  expect(result.current.data).toEqual(count(0));
});

it("coalesces unreadable frames behind one held count", async () => {
  const {
    result,
    queryClient,
    messenger,
    replies: [old, current],
  } = mountCounts();
  await waitFor(() => expect(messenger.calls).toHaveLength(1));
  const loss = () =>
    invalidateArchivedChatRecordsOnHost(queryClient, mockLocalHostEntry.hostId);
  await act(async () => {
    loss();
    loss();
    loss();
    await Promise.resolve();
  });
  expect(messenger.calls).toHaveLength(1);

  await act(async () => {
    old.resolve(count(1));
    await old.promise;
  });
  await waitFor(() => expect(messenger.calls).toHaveLength(2));
  await act(async () => {
    current.resolve(count(0));
    await current.promise;
  });
  await waitFor(() => expect(result.current.data).toEqual(count(0)));
  expect(messenger.calls).toHaveLength(2);
});
