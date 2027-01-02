import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  CREDITS_INITIAL_SHAREABLE_TEAMS,
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "./credits-auth-fixture";
import { resetEnvironmentPick } from "./credits-environment-fixture";

import { authQueryKeys } from "@/lib/query-keys";
import {
  legacyUser,
  trialLine,
} from "@/lib/auth/__tests__/credit-left-fixture";

// The read goes through the real query and the real auth-user hook; only the
// service that fetches the user is faked.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://traycer.ai/sign-in",
    appStorefront: null,
  }),
}));

import { CreditsSettingsPanel } from "../credits-settings-panel";

beforeEach(() => {
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      CREDITS_INITIAL_SHAREABLE_TEAMS,
    );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("CreditsSettingsPanel read failure", () => {
  it("reads the user again on Retry and shows the balance once it answers", async () => {
    creditsAuth.fetchAuthenticatedUser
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
      <QueryClientProvider client={makeCreditsQueryClient()}>
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/Couldn't read your credits\./),
    ).toBeTruthy();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByTestId("credits-remaining").textContent).toBe(
        "Personal · $70.00 left",
      );
    });
    // The failed read, the retry, and one more after the offers were read.
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(3),
    );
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
  const client = makeCreditsQueryClient();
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
  const key = authQueryKeys.user(creditsAuth);
  client.setQueryData(authQueryKeys.creditOffers(creditsAuth, "u1"), [offer]);
  creditsAuth.fetchAuthenticatedUser
    .mockResolvedValueOnce(old)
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
  expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(3);
  expect(client.getQueryData(key)).toEqual(funded);
  expect(screen.getByText("Only for model use")).toBeTruthy();
  expect(screen.queryByTestId("credits-offer-remaining")).toBeNull();
});
