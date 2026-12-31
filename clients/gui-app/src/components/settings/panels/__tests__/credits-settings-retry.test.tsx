import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

import { authQueryKeys } from "@/lib/query-keys";
import {
  legacyUser,
  trialLine,
} from "@/lib/auth/__tests__/credit-left-fixture";

// The read goes through the real query and the real auth-user hook; only the
// service that fetches the user is faked.
const auth = vi.hoisted(() => ({
  fetchAuthenticatedUser: vi.fn<() => Promise<AuthenticatedUser | null>>(),
}));

vi.mock("@/hooks/sandboxes/use-team-billing-admin", () => ({
  useTeamBillingAdmin: () => false,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => auth,
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));
vi.mock("@/hooks/auth/use-platform-billing-url", () => ({
  usePlatformBillingUrl: () => "https://traycer.ai/billing",
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
}));

import { CreditsSettingsPanel } from "../credits-settings-panel";

beforeEach(() => {
  auth.fetchAuthenticatedUser.mockReset();
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("CreditsSettingsPanel read failure", () => {
  it("reads the user again on Retry and shows the balance once it answers", async () => {
    auth.fetchAuthenticatedUser
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(
        userWith(
          userSubscription({
            totalPlanCredits: 100,
            consumedFromPlan: 30,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 0,
          }),
          [],
        ),
      );
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/Couldn't read your credits\./),
    ).toBeTruthy();
    expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByTestId("credits-remaining").textContent).toBe(
        "$70.00 left outside offers",
      );
    });
    expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2);
  });
});

it("refetches through the user cache until a listed claim is funded", async () => {
  vi.useFakeTimers();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      [],
    );
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const offer = {
    id: "trial",
    name: "Trial",
    grantCredits: 2,
    remainingCredits: 2,
    claim: "active",
    description: null,
    startsAt: "2020-01-01T00:00:00Z",
    endsAt: "2999-01-01T00:00:00Z",
  };
  const old = { ...legacyUser, creditLeft: { total: 0, lines: [] } };
  const funded = {
    ...old,
    creditLeft: { total: 2, lines: [trialLine] },
    campaignCredits: [{ ...offer, campaignId: offer.id }],
  };
  const key = authQueryKeys.user(auth);
  client.setQueryData(key, old);
  client.setQueryData(authQueryKeys.creditOffers(auth, "u1"), [offer]);
  auth.fetchAuthenticatedUser
    .mockResolvedValueOnce(old)
    .mockResolvedValue(funded);
  render(
    <QueryClientProvider client={client}>
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(999);
  });
  expect(screen.getByText("Updating…")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(key)).toEqual(funded);
  expect(screen.getByText("Only for model use")).toBeTruthy();
  expect(screen.queryByTestId("credits-offer-remaining")).toBeNull();
});
