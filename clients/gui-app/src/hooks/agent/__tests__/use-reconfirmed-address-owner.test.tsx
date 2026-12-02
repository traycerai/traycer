/**
 * The published copy a not-visible tile swaps in is read by owner, and a tile
 * opened by address has none to take one from: it takes the expectation's,
 * once `agent.resolveReference`, asked again, still names that agent at the
 * tile's address. The re-check runs for real over a stub host.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { resolveAgentReferenceResponseSchema } from "@traycer/protocol/host/agent/reference";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  STORAGE_CHAT_ID,
  createReferenceHost,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { useReconfirmedAddressOwner } from "@/hooks/agent/use-agent-reference-query";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
  setChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { useAuthStore } from "@/stores/auth/auth-store";

const PUBLIC_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_PUBLIC_ID = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const ADDRESS = {
  epicId: OPEN_TASK_ID,
  chatId: STORAGE_CHAT_ID,
  hostId: HOST_ID,
};

const mocks = vi.hoisted(() => ({
  request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: "host-test",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-test",
  }),
}));

const { answerReference } = createReferenceHost(mocks.request);

const HOST_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: HOST_ID,
};
const spine = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: (hostId) => (hostId === HOST_ID ? HOST_ENTRY : null),
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "reconfirm",
    handlers: {
      "agent.resolveReference": async (params) =>
        resolveAgentReferenceResponseSchema.parse(
          await mocks.request("agent.resolveReference", params),
        ),
    },
  }),
});
spine.setRequestContext(
  createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
);
const client = spine.createRequester(HOST_ENTRY);
let queryClient: QueryClient;

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  __resetChatOpenExpectationsForTests();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  mocks.request.mockReset();
  resetNegotiatedManifests();
  __resetChatOpenExpectationsForTests();
  useAuthStore.getState().setSignedOut();
});

describe("the owner a copy opened by address takes once the re-check still names the agent", () => {
  it.each([
    ["the same public id", PUBLIC_ID, PUBLIC_ID, OWNER_KEY],
    ["a lost public id", PUBLIC_ID, null, null],
    ["another public id", PUBLIC_ID, OTHER_PUBLIC_ID, null],
    ["no public id stated and none answered", null, null, OWNER_KEY],
    ["no public id stated and one answered", null, PUBLIC_ID, OWNER_KEY],
  ])(
    "with an expectation stating %s",
    async (_name, stated, answered, expectedOwner) => {
      setChatOpenExpectation(
        ADDRESS,
        { ownerUserId: OWNER_KEY, publicId: stated },
        PUBLIC_ID,
      );
      const entry = readChatOpenExpectation(ADDRESS);
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: STORAGE_CHAT_ID,
          publicId: answered,
        }),
        {},
      );

      const { result } = renderHook(
        () =>
          useReconfirmedAddressOwner({
            client,
            hostId: HOST_ID,
            entry,
            address: ADDRESS,
            enabled: true,
          }),
        { wrapper: Providers },
      );

      await waitFor(() => {
        expect(mocks.request).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(result.current).toBe(expectedOwner);
    },
  );
});
