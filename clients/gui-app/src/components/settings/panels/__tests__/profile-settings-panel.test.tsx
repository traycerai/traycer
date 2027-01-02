/**
 * App Store review guideline 5.1.1(v) is satisfied by what the deletion section
 * SAYS as much as by what it does: it has to state what is removed and how long
 * it takes, and must not claim the account is gone when the button is pressed.
 * A reviewer reads these sentences, so the copy is pinned here.
 */
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  createAuthenticatedUserFixture,
  AUTHENTICATED_USER_FIXTURE_ID,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenLink } from "@/lib/links/open-link";
import { useAuthStore } from "@/stores/auth/auth-store";

const mocks = vi.hoisted(() => ({
  data: undefined as AuthenticatedUser | null | undefined,
  isError: false,
  refetch: vi.fn(),
  openLink: vi.fn<OpenLink>(),
}));

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => mocks.openLink }));

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: mocks.data,
    isError: mocks.isError,
    isFetching: false,
    refetch: mocks.refetch,
  }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    signInUrl: "https://platform.traycer.invalid/sign-in",
  }),
}));

import { ProfileSettingsPanel } from "@/components/settings/panels/profile-settings-panel";

const IDENTITY = {
  userId: AUTHENTICATED_USER_FIXTURE_ID,
  username: "ada",
};

const PROFILE = {
  userId: AUTHENTICATED_USER_FIXTURE_ID,
  userName: "Ada Lovelace",
  email: "ada@example.com",
};

function answer(name: string | null, email: string | null): AuthenticatedUser {
  return createAuthenticatedUserFixture({
    user: {
      ...createAuthenticatedUserFixture(undefined).user,
      name,
      email,
      providerHandle: "ada",
      avatarUrl: null,
    },
  });
}

/** Presses through the deletion confirm and returns the form's address. */
function requestDeletion(): URL {
  fireEvent.click(screen.getByTestId("delete-account-request"));
  fireEvent.click(screen.getByTestId("confirm-action"));
  expect(mocks.openLink).toHaveBeenCalledTimes(1);
  return new URL(mocks.openLink.mock.calls[0][0]);
}

describe("<ProfileSettingsPanel />", () => {
  beforeEach(() => {
    mocks.data = answer("Ada Lovelace", "ada@example.com");
    mocks.isError = false;
    mocks.refetch.mockReset();
    mocks.openLink.mockReset();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.getState().setSignedIn(PROFILE, IDENTITY, []);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("shows the name, the handle, where they come from and the email", () => {
    render(<ProfileSettingsPanel />);

    const person = within(screen.getByTestId("profile-person"));
    expect(person.getByText("Ada Lovelace")).toBeDefined();
    expect(person.getByText("@ada")).toBeDefined();
    expect(
      person.getByText("Your name and picture come from the way you sign in."),
    ).toBeDefined();
    expect(
      within(screen.getByTestId("profile-email")).getByText("ada@example.com"),
    ).toBeDefined();
  });

  it("shows the handle once, in the name's place, for a person without one", () => {
    mocks.data = answer(null, "ada@example.com");
    render(<ProfileSettingsPanel />);

    expect(
      within(screen.getByTestId("profile-person")).getAllByText("@ada"),
    ).toHaveLength(1);
  });

  it.each([
    { title: "no email", email: null },
    { title: "a blank email", email: "   " },
  ])("says No email for $title", ({ email }) => {
    mocks.data = answer("Ada Lovelace", email);
    render(<ProfileSettingsPanel />);

    expect(
      within(screen.getByTestId("profile-email")).getByText("No email"),
    ).toBeDefined();
  });

  it("offers the sign-in and deletion sections before the first answer", () => {
    mocks.data = undefined;
    render(<ProfileSettingsPanel />);

    expect(screen.getByText("Loading your account…")).toBeDefined();
    expect(screen.queryByTestId("profile-email")).toBeNull();
    expect(screen.getByText("Ways to sign in")).toBeDefined();
    expect(screen.getByTestId("profile-delete-account")).toBeDefined();
  });

  it.each([
    { title: "a failed read", data: undefined, isError: true, verified: true },
    { title: "a null answer", data: null, isError: false, verified: true },
    {
      title: "an unverified session",
      data: undefined,
      isError: false,
      verified: false,
    },
  ])(
    "says $title couldn't be read, with a Retry",
    ({ data, isError, verified }) => {
      mocks.data = data;
      mocks.isError = isError;
      if (!verified) {
        useAuthStore.getState().setUnverifiedSession(PROFILE, IDENTITY);
      }
      render(<ProfileSettingsPanel />);

      expect(screen.getByRole("status").textContent).toBe(
        "Couldn't read your account.Retry",
      );
      expect(screen.queryByText("No email")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the person when a refresh fails", () => {
    mocks.isError = true;
    render(<ProfileSettingsPanel />);

    expect(screen.getByRole("status").textContent).toBe(
      "Couldn't refresh your account.Retry",
    );
    expect(
      within(screen.getByTestId("profile-person")).getByText("Ada Lovelace"),
    ).toBeDefined();
  });

  it("shows nothing of an answer that belongs to another sign-in", () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { ...PROFILE, userId: "user-other" },
        { ...IDENTITY, userId: "user-other" },
        [],
      );
    render(<ProfileSettingsPanel />);

    expect(screen.queryByText("Ada Lovelace")).toBeNull();
    expect(screen.queryByText("ada@example.com")).toBeNull();
    expect(requestDeletion().href).not.toContain("example.com");
  });

  it("asks a signed-out person to sign in, and offers no deletion", () => {
    useAuthStore.getState().setSignedOut();
    render(<ProfileSettingsPanel />);

    expect(screen.getByText("Sign in to see your profile.")).toBeDefined();
    expect(screen.queryByTestId("profile-delete-account")).toBeNull();
  });

  it("opens the website's settings as an account link", () => {
    render(<ProfileSettingsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Open website" }));

    expect(mocks.openLink).toHaveBeenCalledExactlyOnceWith(
      "https://platform.traycer.invalid/settings",
      "account",
      expect.anything(),
    );
  });

  it("states what is removed, that it is final, and how long it takes", () => {
    render(<ProfileSettingsPanel />);

    const section = within(screen.getByTestId("profile-delete-account"));
    expect(
      section.getByText(
        "Deleting your account removes your profile, sessions, tasks, agents and generated documents from Traycer. This cannot be undone.",
      ),
    ).toBeDefined();
    expect(
      section.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "Teams where you are the only member are deleted too.",
      "Credits you haven't used are lost.",
      "If you are the only admin of a team with other members, make someone else an admin first.",
    ]);
    expect(
      section.getByText(
        "Requests are processed by our team within 30 days. You will receive a confirmation email at the address on your account when the deletion is complete.",
      ),
    ).toBeDefined();
  });

  it("opens nothing until the confirm, which names the email, is accepted", () => {
    render(<ProfileSettingsPanel />);

    fireEvent.click(screen.getByTestId("delete-account-request"));

    expect(mocks.openLink).not.toHaveBeenCalled();
    expect(
      within(screen.getByTestId("confirm-destructive-dialog")).getByText(
        "We will open a short form to confirm your request for ada@example.com. Your account stays active until our team completes the deletion.",
      ),
    ).toBeDefined();
  });

  it("opens the prefilled form through the account link seam on Continue", () => {
    render(<ProfileSettingsPanel />);

    fireEvent.click(screen.getByTestId("delete-account-request"));
    const confirm = screen.getByTestId("confirm-action");
    expect(confirm.textContent).toBe("Continue");
    fireEvent.click(confirm);

    expect(mocks.openLink).toHaveBeenCalledTimes(1);
    const [url, kind, event] = mocks.openLink.mock.calls[0];
    // `account` is hard-external, so the in-app link preference never applies.
    expect(kind).toBe("account");
    expect(event).toBeNull();
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://docs.google.com");
    // Both address branches are prefilled; the sign-in method is left to the
    // person.
    expect(parsed.searchParams.get("entry.833738174")).toBe("ada@example.com");
    expect(parsed.searchParams.get("entry.671973110")).toBe("ada@example.com");
    expect(parsed.searchParams.has("entry.1825201942")).toBe(false);
  });

  it("opens nothing on Cancel", () => {
    render(<ProfileSettingsPanel />);

    fireEvent.click(screen.getByTestId("delete-account-request"));
    fireEvent.click(screen.getByTestId("confirm-cancel"));

    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it("leaves the address out of the confirm and the form without a saved email", () => {
    mocks.data = answer("Ada Lovelace", "   ");
    render(<ProfileSettingsPanel />);

    fireEvent.click(screen.getByTestId("delete-account-request"));
    expect(
      screen.getByText(
        "We will open a short form to confirm your request. Your account stays active until our team completes the deletion.",
      ),
    ).toBeDefined();
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(mocks.openLink).toHaveBeenCalledTimes(1);
    const parsed = new URL(mocks.openLink.mock.calls[0][0]);
    expect(parsed.origin).toBe("https://docs.google.com");
    expect(parsed.searchParams.has("entry.833738174")).toBe(false);
    expect(parsed.searchParams.has("entry.671973110")).toBe(false);
  });
});
