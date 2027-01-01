import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
}));

import { CreditsSettingsPanel } from "../credits-settings-panel";

beforeEach(() => {
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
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
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(2);
  });
});
