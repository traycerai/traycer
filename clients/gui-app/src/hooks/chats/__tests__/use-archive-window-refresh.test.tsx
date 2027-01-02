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
  useArchiveWindowRefresh,
} from "@/hooks/chats/use-archive-window-refresh";

afterEach(cleanup);

it("replaces a first count held across a removal and keeps the replacement when the old count arrives", async () => {
  const group = { kind: "bots" } as const;
  const params: ArchivedChatPagesRequest = {
    kind: "counts",
    epicId: "task",
    hasDocReplica: false,
    groups: [group],
  };
  const count = (value: number): ArchivedChatPagesResponse => ({
    kind: "counts",
    counts: [{ kind: "count", group, count: value }],
  });
  const old = Promise.withResolvers<ArchivedChatPagesResponse>();
  const current = Promise.withResolvers<ArchivedChatPagesResponse>();
  const queryClient = createAppQueryClient();
  let reads = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {
      "epic.listArchivedChatRecords": () =>
        ++reads === 1 ? old.promise : current.promise,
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
