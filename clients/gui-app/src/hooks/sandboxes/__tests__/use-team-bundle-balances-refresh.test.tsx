import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useRefreshPickerBalances } from "@/hooks/sandboxes/use-refresh-picker-balances";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useRefreshPickerBalances", () => {
  it("refreshes balances on mount, desktop focus, and visible document change", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const key = sandboxQueryKeys.teamBalance(null, null, "team-alpha");
    const seed = (balance: number) => queryClient.setQueryData(key, balance);
    const wasInvalidated = () =>
      queryClient.getQueryState(key)?.isInvalidated ?? false;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    seed(0);
    renderHook(() => useRefreshPickerBalances(), { wrapper });
    expect(wasInvalidated()).toBe(true);

    seed(100);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(wasInvalidated()).toBe(true);

    seed(100);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(wasInvalidated()).toBe(true);

    queryClient.clear();
  });
});
