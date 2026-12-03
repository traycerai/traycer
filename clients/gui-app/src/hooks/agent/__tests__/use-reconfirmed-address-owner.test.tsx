/**
 * The published copy a not-visible tile swaps in is read by owner, and a tile
 * opened by address has none to take one from: it takes the expectation's,
 * once `agent.resolveReference`, asked again, still names that agent at the
 * tile's address. The re-check runs for real over a stub host.
 */
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  STORAGE_CHAT_ID,
  createReferenceHost,
  createReferenceHostClient,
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
  readiness: { canExecute: true, listeners: new Set<() => void>() },
}));

function setHostCanExecute(canExecute: boolean): void {
  mocks.readiness.canExecute = canExecute;
  for (const listener of mocks.readiness.listeners) listener();
}

vi.mock("@/hooks/host/use-reactive-host-readiness", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useReactiveHostReadiness: () => {
      const canExecute = useSyncExternalStore(
        (listener) => {
          mocks.readiness.listeners.add(listener);
          return () => {
            mocks.readiness.listeners.delete(listener);
          };
        },
        () => mocks.readiness.canExecute,
      );
      return {
        hostId: "host-test",
        isReady: canExecute,
        hasRpcEndpoint: true,
        canExecute,
        requestContextUserId: "user-test",
      };
    },
  };
});

const { reference, answerReference } = createReferenceHost(mocks.request);

const client = createReferenceHostClient(mocks.request, HOST_ID);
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
  mocks.readiness.canExecute = true;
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
        () => false,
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

describe("an owner already answered, once the question is no longer to be asked", () => {
  /** Renders the hook, enabled, and returns once it has answered the owner. */
  async function renderAnswered() {
    setChatOpenExpectation(
      ADDRESS,
      { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      PUBLIC_ID,
      () => false,
    );
    const entry = readChatOpenExpectation(ADDRESS);
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: STORAGE_CHAT_ID,
        publicId: PUBLIC_ID,
      }),
      {},
    );
    const view = renderHook(
      (props: { readonly enabled: boolean }) =>
        useReconfirmedAddressOwner({
          client,
          hostId: HOST_ID,
          entry,
          address: ADDRESS,
          enabled: props.enabled,
        }),
      { wrapper: Providers, initialProps: { enabled: true } },
    );
    await waitFor(() => {
      expect(view.result.current).toBe(OWNER_KEY);
    });
    return view;
  }

  /** The status of each answer the client still holds. */
  function cachedAnswers(): ReadonlyArray<string> {
    return queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => query.state.data !== undefined)
      .map((query) => query.state.status);
  }

  it.each([
    [
      "the caller no longer wants it",
      (rerender: (props: { readonly enabled: boolean }) => void): void => {
        rerender({ enabled: false });
      },
    ],
    [
      "the host no longer has the method",
      (): void => {
        recordNegotiatedHostMethods(HOST_ID, []);
      },
    ],
    [
      "the same host can no longer run it",
      (): void => {
        setHostCanExecute(false);
      },
    ],
  ])("is none once %s, with the answer still cached", async (_when, stop) => {
    const { result, rerender } = await renderAnswered();

    act(() => {
      stop(rerender);
    });

    expect(result.current).toBeNull();
    expect(cachedAnswers()).toEqual(["success"]);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("is none once a later read of it fails, with the answer still cached", async () => {
    const { result } = await renderAnswered();
    reference.current = "unchecked";

    await act(() => queryClient.refetchQueries());

    await waitFor(() => {
      expect(result.current).toBeNull();
    });
    expect(cachedAnswers()).toEqual(["error"]);
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
});
