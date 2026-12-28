import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { FloorEnforcingMessenger } from "@/hooks/config/__tests__/floor-enforcing-messenger";
import {
  useEpicCreateChatForHostClient,
  useThreadPlacement,
  type CreateChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";

const session = vi.hoisted(() => vi.fn<() => HostClient<HostRpcRegistry>>());
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: session,
}));
vi.mock("@/hooks/epic/use-epic-record-mutation-client", () => ({
  useEpicRecordMutationClient: () => session,
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    message: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  }),
}));

/**
 * A request that carries a `thread` is sent only on a connection whose
 * handshake read `epic.createChat@1.6`: an older host's schema strips the key
 * and would make a plain chat. The floor is enforced the way the transports
 * enforce it, against the dispatching connection's handshake, not the cached
 * manifest.
 */

const HOST_ID = mockLocalHostEntry.hostId;
const USER_ID = "user-1";

const THREAD_REQUEST: CreateChatMutationInput = {
  hostId: HOST_ID,
  epicId: "epic-1",
  chatId: "thread-1",
  parentId: "bot-1",
  title: "",
  initialMessage: null,
  thread: { botChatId: "bot-1", anchorMessageId: null, anchorAt: null },
};
const PLAIN_REQUEST: CreateChatMutationInput = {
  hostId: HOST_ID,
  epicId: "epic-1",
  chatId: "chat-1",
  parentId: null,
  title: "",
  initialMessage: null,
};

function fixtureAt(minor: number): {
  readonly messenger: FloorEnforcingMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly client: HostClient<HostRpcRegistry>;
} {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const handshake = new Map<string, SchemaVersion>([
    ["epic.createChat", { major: 1, minor }],
    ["epic.reparentChat", { major: 1, minor }],
  ]);
  const messenger = new FloorEnforcingMessenger<HostRpcRegistry>(
    {
      registry: hostRpcRegistry,
      requestId: () => "req-thread-floor",
      handlers: {
        "epic.reparentChat": () => ({ updated: true }),
        "epic.createChat": (request: { readonly chatId: string }) => ({
          chatId: request.chatId,
        }),
      },
    },
    handshake,
  );
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER_ID, username: USER_ID, providerHandle: null },
      origin: "renderer",
    }),
  );
  return {
    messenger,
    client: spine.createRequester(mockLocalHostEntry),
    Wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  };
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: USER_ID, email: "a@example.com" },
      { userId: USER_ID, username: USER_ID },
      [],
    );
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useEpicCreateChatForHostClient with a thread", () => {
  it("sends nothing to a connection at 1.5 and says the computer is older", async () => {
    const fixture = fixtureAt(5);
    const { result } = renderHook(
      () => useEpicCreateChatForHostClient(fixture.client),
      { wrapper: fixture.Wrapper },
    );

    let failure: unknown = null;
    await act(async () => {
      failure = await result.current.mutateAsync(THREAD_REQUEST).then(
        () => null,
        (error: unknown) => error,
      );
    });

    expect(failure).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
    expect(fixture.messenger.dispatched).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.",
    ]);
  });

  it("sends it at 1.6", async () => {
    const fixture = fixtureAt(6);
    const { result } = renderHook(
      () => useEpicCreateChatForHostClient(fixture.client),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await result.current.mutateAsync(THREAD_REQUEST);
    });

    expect(fixture.messenger.dispatched).toEqual(["epic.createChat"]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it("still sends a request with no thread at 1.5", async () => {
    const fixture = fixtureAt(5);
    const { result } = renderHook(
      () => useEpicCreateChatForHostClient(fixture.client),
      { wrapper: fixture.Wrapper },
    );

    await act(async () => {
      await result.current.mutateAsync(PLAIN_REQUEST);
    });

    expect(fixture.messenger.dispatched).toEqual(["epic.createChat"]);
  });
});

it("refuses a thread move when the dispatch connection only supports generic reparenting", async () => {
  const fixture = fixtureAt(0);
  session.mockReturnValue(fixture.client);
  const { result } = renderHook(() => useThreadPlacement(), {
    wrapper: fixture.Wrapper,
  });
  await act(async () => {
    await expect(
      result.current.mutateAsync({
        hostId: HOST_ID,
        epicId: "epic-1",
        chatId: "thread-1",
        newParentId: "bot-2",
        threadAction: "move",
      }),
    ).rejects.toBeInstanceOf(HostMethodVersionUnsatisfiedError);
  });
  expect(fixture.messenger.dispatched).toEqual([]);
});
