import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JSX, ReactNode } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

const HOST_ID = "host-add-custom-path";
const REFUSAL = "That file is not the Antigravity CLI (`agy`).";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  toastError: vi.fn(),
}));

// The toast library is the boundary: `toast` is callable as well as a
// namespace, as `host-error-toast.test.ts` mocks it.
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: mocks.toastError,
    success: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    request: mocks.request,
    getActiveHostId: () => HOST_ID,
  }),
}));

import { useProvidersAddCustomPath } from "@/hooks/providers/use-providers-add-custom-path-mutation";

function wrapper(
  queryClient: QueryClient,
): (props: { children: ReactNode }) => JSX.Element {
  return function Wrapper(props: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

beforeEach(() => {
  mocks.request.mockReset();
  mocks.toastError.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useProvidersAddCustomPath refusal toast", () => {
  it("toasts the host's refusal once, after the Settings section that sent it unmounted", async () => {
    const answer = Promise.withResolvers<never>();
    mocks.request.mockReturnValue(answer.promise);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const { result, unmount } = renderHook(() => useProvidersAddCustomPath(), {
      wrapper: wrapper(queryClient),
    });

    result.current.mutate({ providerId: "antigravity", path: "/tmp/fake/agy" });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    unmount();
    answer.reject(
      new HostRpcError({
        code: "RPC_ERROR",
        message: REFUSAL,
        requestId: "req-add-custom-path",
        method: "providers.addCustomPath",
        fatalDetails: null,
      }),
    );
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
        "error",
      ),
    );

    expect(mocks.toastError.mock.calls).toEqual([
      [`Couldn't add custom CLI path. ${REFUSAL}`],
    ]);
  });
});
