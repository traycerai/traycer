import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Referrals } from "@traycer/protocol/auth/referrals";
import type { ReadReferralsFetchResult } from "@traycer-clients/shared/auth/referrals";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "./credits-auth-fixture";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
}));

import { InviteFriendSettingsPanel } from "../invite-friend-settings-panel";

const LINK = "https://app.example.com/?ref=first";

const REFERRALS: Referrals = {
  referralLink: LINK,
  creditsPerReferral: 7,
  referredBy: null,
  stats: { totalReferrals: 2, convertedReferrals: 1, creditsEarned: 7 },
  referrals: [
    {
      handle: "paid-handle",
      status: "CONVERTED",
      appliedAt: "2025-03-12T12:00:00.000Z",
      creditsGranted: 7,
    },
    {
      handle: "pending-handle",
      status: "PENDING",
      appliedAt: "2025-03-11T12:00:00.000Z",
      creditsGranted: 0,
    },
  ],
};

const FAILED: ReadReferralsFetchResult = { kind: "network-error" };

function answer(referrals: Referrals): ReadReferralsFetchResult {
  return { kind: "ok", referrals };
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function mountPanel(): void {
  render(
    <QueryClientProvider client={makeCreditsQueryClient()}>
      <InviteFriendSettingsPanel />
    </QueryClientProvider>,
  );
}

function linkField(): Promise<HTMLElement> {
  return screen.findByRole("textbox", { name: "Your invite link" });
}

function rowOf(handle: string): string[] {
  const row = screen.getByRole("row", { name: new RegExp(`@${handle}`) });
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

beforeEach(() => {
  creditsAuth.readReferrals.mockReset();
  creditsAuth.readReferrals.mockResolvedValue(answer(REFERRALS));
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  signIn("u1");
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("InviteFriendSettingsPanel", () => {
  it("shows the link and copies it", async () => {
    const user = userEvent.setup();
    mountPanel();

    expect((await linkField()).getAttribute("value")).toBe(LINK);
    await user.click(
      screen.getByRole("button", { name: "Copy your invite link" }),
    );

    expect(await navigator.clipboard.readText()).toBe(LINK);
  });

  it("writes the amount the answer carries and a row for each person", async () => {
    mountPanel();
    await linkField();

    expect(
      screen.getByText("You both get 7 credits the first time they pay."),
    ).toBeTruthy();
    expect(screen.getByTestId("invite-friend-earned").textContent).toBe(
      "Joined2Paid1Credits you earned7",
    );
    expect(rowOf("paid-handle")).toEqual([
      "@paid-handle",
      "Paid",
      "12 Mar 2025",
      "7",
    ]);
    expect(rowOf("pending-handle")).toEqual([
      "@pending-handle",
      "Not paid yet",
      "11 Mar 2025",
      "",
    ]);
  });

  it("says nobody joined for an empty list", async () => {
    creditsAuth.readReferrals.mockResolvedValue(
      answer({ ...REFERRALS, referrals: [] }),
    );
    mountPanel();

    expect(await screen.findByText("Nobody yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it.each([
    { name: "Example Person", shown: "Example Person invited you." },
    { name: null, shown: "@inviter-handle invited you." },
  ])("says who invited you: $shown", async ({ name, shown }) => {
    creditsAuth.readReferrals.mockResolvedValue(
      answer({
        ...REFERRALS,
        referredBy: { handle: "inviter-handle", name },
      }),
    );
    mountPanel();

    expect(await screen.findByText(shown)).toBeTruthy();
  });

  it("shows no figure when the first read fails, and loads on Retry", async () => {
    creditsAuth.readReferrals.mockResolvedValueOnce(FAILED);
    mountPanel();

    expect(await screen.findByText("Couldn't read your invites.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("0");
    expect(screen.queryByTestId("invite-friend-earned")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect((await linkField()).getAttribute("value")).toBe(LINK);
    expect(screen.queryByText("Couldn't read your invites.")).toBeNull();
  });

  it("keeps the figures under a line when a refresh fails", async () => {
    mountPanel();
    await linkField();
    creditsAuth.readReferrals.mockResolvedValue(FAILED);

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(
      await screen.findByText("Couldn't refresh your invites."),
    ).toBeTruthy();
    expect((await linkField()).getAttribute("value")).toBe(LINK);
    expect(rowOf("paid-handle")).toContain("7");
  });

  it("shows one line and reads nothing when signed out", () => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    mountPanel();

    expect(screen.getByText("Sign in to see your invite link.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(creditsAuth.readReferrals).not.toHaveBeenCalled();
  });

  it("never shows a second person the first person's link", async () => {
    mountPanel();
    await linkField();
    const second = Promise.withResolvers<ReadReferralsFetchResult>();
    creditsAuth.readReferrals.mockReturnValue(second.promise);

    act(() => signIn("u2"));

    expect(screen.queryByDisplayValue(LINK)).toBeNull();
    const secondLink = "https://app.example.com/?ref=second";
    await act(async () => {
      second.resolve(answer({ ...REFERRALS, referralLink: secondLink }));
      await second.promise;
    });
    await waitFor(() => {
      expect(screen.getByDisplayValue(secondLink)).toBeTruthy();
    });
    expect(screen.queryByDisplayValue(LINK)).toBeNull();
  });
});
