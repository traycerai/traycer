/**
 * App Store review guideline 5.1.1(v) is satisfied by what the deletion confirm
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
import {
  SettingsDensityContext,
  type SettingsDensity,
} from "@/providers/settings-density-context";
import { describedFacts } from "@/components/settings/__tests__/described-facts";
import { useAuthStore } from "@/stores/auth/auth-store";

const mocks = vi.hoisted(() => ({
  data: undefined as AuthenticatedUser | null | undefined,
  isError: false,
  refetch: vi.fn(),
  openLink: vi.fn<OpenLink>(),
}));

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => mocks.openLink }));

// The Email row asks the auth service whether this shell can change one.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({ canUpdateUserEmail: () => true }),
}));

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: mocks.data,
    isError: mocks.isError,
    isFetching: false,
    refetch: mocks.refetch,
  }),
  useAuthRereadUser: () => () => Promise.resolve(null),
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

const DELETION_FACTS = [
  "We delete your account within 30 days, then email you. This can't be undone.",
  "You lose access before the deletion is finished.",
  "Your tasks and agents are deleted.",
  "Your plan ends, and unused credits are lost.",
  "A team where you're the only member is deleted too, with its sandboxes. Claim any computer in it first.",
  "If you're the only admin of a team with other members, make someone else an admin first.",
  "Tasks that belong to a team stay. So do your comments in other people's tasks, without your name.",
];

function openDeletionConfirm(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: "Request deletion" }));
  return screen.getByRole("dialog", { name: "Request account deletion?" });
}

/** The side padding class an element carries. */
function sidePadding(element: HTMLElement): string[] {
  return element.className.split(" ").filter((name) => name.startsWith("px-"));
}

/** Presses through the deletion confirm and returns the form's address. */
function requestDeletion(): URL {
  openDeletionConfirm();
  fireEvent.click(screen.getByRole("button", { name: "Open the form" }));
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

  it("offers the sign-in and deletion rows before the first answer", () => {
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

  it("offers deletion as a row of the Account group, with no facts before the press", () => {
    render(<ProfileSettingsPanel />);

    const row = within(
      within(screen.getByTestId("profile-account")).getByTestId(
        "profile-delete-account",
      ),
    );
    expect(row.getByText("Delete account")).toBeDefined();
    expect(row.getByRole("button", { name: "Request deletion" })).toBeDefined();
    for (const fact of DELETION_FACTS) {
      expect(screen.queryByText(fact)).toBeNull();
    }
    expect(screen.queryByText(/You're asking to delete/)).toBeNull();
  });

  it("describes the confirm by the account's address and every fact, and opens nothing yet", () => {
    render(<ProfileSettingsPanel />);

    const dialog = openDeletionConfirm();

    expect(describedFacts(dialog)).toEqual([
      "You're asking to delete the account of ada@example.com.",
      ...DELETION_FACTS,
    ]);
    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it("opens the prefilled form through the account link seam on Open the form", () => {
    render(<ProfileSettingsPanel />);

    const dialog = openDeletionConfirm();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Open the form" }),
    );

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

    const dialog = openDeletionConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it("leaves the address out of the confirm and the form without a saved email", () => {
    mocks.data = answer("Ada Lovelace", "   ");
    render(<ProfileSettingsPanel />);

    expect(describedFacts(openDeletionConfirm())).toEqual(DELETION_FACTS);
    fireEvent.click(screen.getByRole("button", { name: "Open the form" }));

    expect(mocks.openLink).toHaveBeenCalledTimes(1);
    const parsed = new URL(mocks.openLink.mock.calls[0][0]);
    expect(parsed.origin).toBe("https://docs.google.com");
    expect(parsed.searchParams.has("entry.833738174")).toBe(false);
    expect(parsed.searchParams.has("entry.671973110")).toBe(false);
  });

  it.each<SettingsDensity>(["relaxed", "compact"])(
    "pads the sides of its cards like its rows when %s",
    (density) => {
      render(
        <SettingsDensityContext.Provider value={density}>
          <ProfileSettingsPanel />
        </SettingsDensityContext.Provider>,
      );

      const row = sidePadding(screen.getByTestId("profile-delete-account"));
      expect(row).toHaveLength(1);
      expect(sidePadding(screen.getByTestId("profile-person"))).toEqual(row);
    },
  );
});
