import "./team-provider-profiles-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  teamAwaitLoginSignInRequestAnswer,
  teamLoginStartedAnswer,
  teamProfileRecord,
  type TeamAwaitLoginWireAnswer,
} from "./team-configuration-test-support";
import {
  claudeLoginProviderRow,
  teamProviderProfile,
} from "./team-providers-test-support";
import { teamOpenLink } from "./team-provider-profiles-test-support";
import { mountTeamProviders } from "./team-provider-sign-in-test-support";

const REFUSAL = {
  reason: "Verify your account first.",
  actionUrl: "https://accounts.google.com/signin/continue",
} as const;

/** `providers.startLogin` mints this id; the legacy answer is read against it. */
const MINTED_PROFILE_ID = "team-created-profile";

const OLD_ACCOUNT = teamProfileRecord({
  profileId: MINTED_PROFILE_ID,
  harnessId: "claude",
  name: "Old account",
  readerLabel: "live",
  kind: "oauth_code",
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function legacyAnswer(
  changes: Pick<TeamAwaitLoginWireAnswer, "refusal" | "codeRejected" | "state">,
): TeamAwaitLoginWireAnswer {
  return {
    ...teamAwaitLoginSignInRequestAnswer(),
    ...changes,
    signInRequest: null,
    profileOutcome: null,
  };
}

async function startAddSignIn(answer: TeamAwaitLoginWireAnswer) {
  const harness = await mountTeamProviders({
    records: [OLD_ACCOUNT],
    revision: () => "10",
    answerAfterRequest: () => answer,
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Add a profile" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Sign in" }),
  );
  return { harness, dialog };
}

describe("a team sign-in answered by an older host", () => {
  it("shows the retry sentence when the host says sign-in is not available yet", async () => {
    const harness = await mountTeamProviders({
      records: [OLD_ACCOUNT],
      revision: () => "10",
      answerAfterRequest: () => teamAwaitLoginSignInRequestAnswer(),
      startAnswer: {
        ...teamLoginStartedAnswer(),
        started: false,
        url: null,
        profileId: null,
        targetRefusal: "not-available-yet",
      },
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );

    expect(
      await within(dialog).findByText(
        "Sign-in did not start. Try again when ready.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Use another computer/)).toBeNull();
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(0);
  });

  it("shows the provider's refusal with its reason, Verify account, Try another account and Done", async () => {
    const { harness, dialog } = await startAddSignIn(
      legacyAnswer({ refusal: REFUSAL, codeRejected: false, state: null }),
    );

    expect(
      await within(dialog).findByText(/turned down this sign-in\./),
    ).toBeTruthy();
    expect(within(dialog).getByText(REFUSAL.reason)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Verify account" }),
    );
    expect(teamOpenLink).toHaveBeenCalledTimes(1);
    expect(teamOpenLink).toHaveBeenCalledWith(
      REFUSAL.actionUrl,
      "auth",
      expect.anything(),
    );

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Try another account" }),
    );
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(2);
    });
  });

  it("offers no Verify account when the refusal has no link", async () => {
    const { dialog } = await startAddSignIn(
      legacyAnswer({
        refusal: { reason: REFUSAL.reason, actionUrl: null },
        codeRejected: false,
        state: null,
      }),
    );

    expect(await within(dialog).findByText(REFUSAL.reason)).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Verify account" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Try another account" }),
    ).toBeTruthy();
  });

  it("does not call a rejected code a sign-in when the old account's row is still authenticated", async () => {
    const { dialog } = await startAddSignIn(
      legacyAnswer({
        refusal: null,
        codeRejected: true,
        state: {
          ...claudeLoginProviderRow(),
          profiles: [
            teamProviderProfile({
              profileId: MINTED_PROFILE_ID,
              label: "Old account",
              authStatus: "authenticated",
              personNotice: null,
              apiKeyConfigured: false,
            }),
          ],
        },
      }),
    );

    expect(
      await within(dialog).findByText(
        "Sign-in did not finish. Retry when you are ready.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Signed in as/)).toBeNull();
    expect(within(dialog).queryByText(/Already signed in as/)).toBeNull();
  });

  it("restarts after a rejected code and holds the distinct fresh attempt at the host boundary", async () => {
    let releaseSecondAwait!: (answer: TeamAwaitLoginWireAnswer) => void;
    const secondAwait = new Promise<TeamAwaitLoginWireAnswer>((resolve) => {
      releaseSecondAwait = resolve;
    });
    const harness = await mountTeamProviders({
      records: [OLD_ACCOUNT],
      revision: () => "10",
      answerAfterRequest: () =>
        legacyAnswer({
          refusal: null,
          codeRejected: true,
          state: {
            ...claudeLoginProviderRow(),
            profiles: [
              teamProviderProfile({
                profileId: MINTED_PROFILE_ID,
                label: "Old account",
                authStatus: "authenticated",
                personNotice: null,
                apiKeyConfigured: false,
              }),
            ],
          },
        }),
      startAnswerAt: (startIndex) => ({
        ...teamLoginStartedAnswer(),
        url:
          startIndex === 1
            ? "https://auth.example/first"
            : "https://auth.example/fresh",
        userCode: startIndex === 2 ? "FRESH-42" : null,
      }),
      answerAfterStart: () => secondAwait,
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );
    await waitFor(() =>
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(2),
    );

    expect(harness.paramsOf("providers.startLogin")).toHaveLength(2);
    expect(within(dialog).getByText("FRESH-42")).toBeTruthy();
    expect(within(dialog).queryByText(/Signed in as/)).toBeNull();
    expect(within(dialog).queryByText(/Already signed in as/)).toBeNull();
    releaseSecondAwait(teamAwaitLoginSignInRequestAnswer());
  });
});
