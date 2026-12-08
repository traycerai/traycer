import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { BatchDeleteResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  createKeyedLostAnswerHost,
  type KeyedLostAnswerHost,
} from "@/lib/host/test-support/keyed-lost-answer-host";

/**
 * A confirmed delete runs on the real `useEpicBatchDelete`, a real
 * `HostClient` and the real retrying messenger, against a host that records
 * each request and answers a repeated key with the first answer. Faked at their
 * boundaries: the router, the worktree cleanup stream and `sonner`.
 */
interface ClientHolder {
  current: HostClient<HostRpcRegistry> | null;
}

const mocks = vi.hoisted(() => {
  const client: ClientHolder = { current: null };
  return {
    toast: vi.fn<(message: unknown, options: unknown) => string>(),
    navigate: vi.fn<(destination: unknown) => Promise<void>>(),
    client,
  };
});

vi.mock("sonner", () => ({
  toast: Object.assign(mocks.toast, {
    message: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
    getToasts: () => [],
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => mocks.client.current,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => vi.fn(),
}));

import { useEpicBatchDelete } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";

let host: KeyedLostAnswerHost | null;
let deletedIds: string[];

beforeEach(() => {
  deletedIds = [];
  host = null;
  mocks.toast.mockReset();
  mocks.navigate.mockReset();
  mocks.navigate.mockResolvedValue(undefined);
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  host?.dispose();
  mocks.client.current = null;
});

describe("a delete is applied once", () => {
  it("a batch delete whose answer was lost is re-sent with the same key", async () => {
    const opened = createKeyedLostAnswerHost("local", (keyed) => ({
      "epic.batchDelete": keyed(
        "epic.batchDelete",
        (params: { readonly ids: readonly string[] }): BatchDeleteResponse => {
          deletedIds.push(...params.ids);
          return {
            results: params.ids.map((taskId) => ({
              taskId,
              success: true,
              home: "cloud" as const,
            })),
          };
        },
      ),
    }));
    host = opened;
    mocks.client.current = opened.requester;
    opened.fates.push("dropped-keyed");
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const wrapper = ({
      children,
    }: {
      readonly children: ReactNode;
    }): ReactNode =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useEpicBatchDelete(), { wrapper });

    await act(() =>
      result.current.mutateAsync({
        ids: ["epic-a"],
        isLocalHomedNow: () => false,
        boundUserId: opened.requester.getRequestContextUserId(),
        worktreeCleanup: null,
      }),
    );

    expect(opened.arrivals.map((arrival) => arrival.method)).toEqual([
      "epic.batchDelete",
      "epic.batchDelete",
    ]);
    const [first, second] = opened.arrivals.map((arrival) => arrival.key);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(deletedIds).toEqual(["epic-a"]);
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});
