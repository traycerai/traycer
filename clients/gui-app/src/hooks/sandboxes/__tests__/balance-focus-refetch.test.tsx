/**
 * A top-up is paid in another tab. Coming back reads both balances again, even
 * while the cached ones are still fresh under the app's own query defaults.
 */
import { createElement, type ReactNode } from "react";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTeamBundleBalances } from "@/hooks/sandboxes/use-team-bundle-balances";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

const reads = vi.hoisted(() => ({
  user: vi.fn(() =>
    Promise.resolve({
      teamSubscriptions: [{ team: { id: "team-1", slug: "acme" } }],
    }),
  ),
  team: vi.fn(() => Promise.resolve(null)),
}));

const AUTH = vi.hoisted(() => ({
  fetchAuthenticatedUser: () => reads.user(),
  environmentCloud: () => ({}),
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => AUTH,
  useHostBinding: () => ({ auth: AUTH }),
}));
vi.mock("@traycer-clients/shared/environment/team-bundle-balance", () => ({
  readTeamBundleRemaining: reads.team,
}));

describe("coming back to the tab", () => {
  const before = useAuthStore.getState();

  afterEach(() => {
    cleanup();
    setWebApp(false);
    setMobileApp(false);
    vi.clearAllMocks();
    focusManager.setFocused(undefined);
    useAuthStore.setState(before, true);
  });

  it.each(["desktop", "phone", "website"])(
    "refreshes balances on return according to the %s policy",
    async (shell) => {
      setWebApp(shell === "website");
      setMobileApp(shell === "phone");
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-1", username: "ada" },
      });
      const client = createAppQueryClient();
      renderHook(() => useTeamBundleBalances(), {
        wrapper: ({ children }: { readonly children: ReactNode }) =>
          createElement(QueryClientProvider, { client }, children),
      });
      await waitFor(() => expect(client.isFetching()).toBe(0));
      await waitFor(() => expect(reads.team).toHaveBeenCalledTimes(1));
      expect(reads.user).toHaveBeenCalledTimes(1);

      focusManager.setFocused(false);
      focusManager.setFocused(true);
      if (shell === "website") {
        await waitFor(() => expect(reads.team).toHaveBeenCalledTimes(2));
        expect(reads.user).toHaveBeenCalledTimes(2);
      } else {
        expect(reads.user).toHaveBeenCalledTimes(1);
        expect(reads.team).toHaveBeenCalledTimes(1);
        await client.invalidateQueries({ refetchType: "none" });
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await waitFor(() => expect(reads.user).toHaveBeenCalledTimes(2));
        expect(reads.team).toHaveBeenCalledTimes(1);
      }
      client.clear();
    },
  );
});
