import "./team-provider-profiles-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
import { AMBIENT_AUTH_PENDING_REPOLL_CAP } from "@/lib/providers/provider-ambient-auth";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import {
  configurationItem,
  deferTeamProfileRecordAnswer,
  teamAwaitLoginOutcomeAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamBoundaryPageHarness,
} from "./team-configuration-test-support";
import {
  advance,
  colourWrites,
  mountTeamProviders,
  POLL_MS,
  REASK_MS,
} from "./team-provider-sign-in-test-support";

const PICKED_COLOR = PROVIDER_PROFILE_ACCENT_COLORS[2];

const EXISTING = teamProfileRecord({
  profileId: "team-login-profile",
  harnessId: "claude",
  name: "Team login profile",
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

describe("a team sign-in whose row is not listed yet", () => {
  it.each([
    { picks: "the picked colour", picked: PICKED_COLOR },
    // The environment gave the profile its colour: the preview is not saved.
    { picks: "no colour when none was picked", picked: null },
  ])(
    "waits for the row before selecting it and writing $picks",
    async ({ picked }) => {
      let revision = "10";
      const harness = await mountTeamProviders({
        records: [],
        revision: () => revision,
        answerAfterRequest: () =>
          teamAwaitLoginOutcomeAnswer({
            kind: "signed-in",
            profileId: "team-completed-profile",
          }),
      });
      await userEvent.click(
        await screen.findByRole("button", { name: "Add a profile" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Add a profile",
      });
      if (picked !== null)
        await userEvent.click(
          within(dialog).getByRole("button", { name: `Use color ${picked}` }),
        );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Sign in" }),
      );

      expect(
        await within(dialog).findByText("Couldn't confirm sign-in."),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Retry" }),
      ).toBeTruthy();
      expect(colourWrites()).toEqual([]);

      // The record lands in the cloud and moves the environment's revision.
      teamProfileRecordHttpBoundary.items = {
        status: 200,
        body: {
          items: [
            configurationItem({
              kind: "managed_profile",
              key: "claude:team-completed-profile",
              value: {
                name: "Team account ready",
                color: null,
                harnessId: "claude",
                accountIdentity: null,
                needsLink: false,
                enabled: true,
              },
              revision: 1,
            }),
          ],
        },
      };
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: teamProfileRecordsBody([
          teamProfileRecord({
            profileId: "team-completed-profile",
            harnessId: "claude",
            name: "Team account ready",
            readerLabel: "live",
            kind: "oauth_code",
          }),
        ]),
      };
      revision = "11";
      await advance(POLL_MS);

      expect(
        await screen.findByRole("button", {
          name: "Claude Code profile: Team account ready",
        }),
      ).toBeTruthy();
      // The dialog closes once the sign-in is confirmed, after any colour write.
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(colourWrites().map(({ body }) => body)).toEqual(
        picked === null ? [] : [expect.stringContaining(`"color":"${picked}"`)],
      );
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
    },
  );

  it.each(["Add a profile", "Sign in again"] as const)(
    "keeps %s on Not ready yet while the host answers with no profile past the old re-ask cap, and Done cancels nothing",
    async (entry) => {
      const harness = await mountTeamProviders({
        records: entry === "Sign in again" ? [EXISTING] : [],
        revision: () => "10",
        answerAfterRequest: () =>
          teamAwaitLoginOutcomeAnswer({ kind: "waiting-for-profile" }),
      });
      await userEvent.click(await screen.findByRole("button", { name: entry }));
      const dialog = await screen.findByRole("dialog", {
        name: entry === "Add a profile" ? entry : /^Sign in to /,
      });
      if (entry === "Add a profile")
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Sign in" }),
        );
      const asks = () => harness.paramsOf("providers.awaitLogin").length;
      const pastTheOldCap = AMBIENT_AUTH_PENDING_REPOLL_CAP + 4;
      for (let step = 0; step < 20 && asks() < pastTheOldCap; step += 1) {
        await advance(REASK_MS);
      }

      expect(asks()).toBeGreaterThanOrEqual(pastTheOldCap);
      expect(within(dialog).getByText(PERSON_NOTICE_TEXT.waiting)).toBeTruthy();
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Done" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      const asked = asks();
      await advance(REASK_MS * 5);
      expect(asks()).toBe(asked);
      expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
    },
  );
});

const SWITCHED = teamProfileRecord({
  profileId: "team-switched-profile",
  harnessId: "claude",
  name: "Zelda's team account",
  readerLabel: "live",
  kind: "oauth_code",
});

async function submitTeamSwitch(
  color: ProviderProfileAccentColor | null,
): Promise<void> {
  await userEvent.click(await screen.findByRole("button", { name: "Manage" }));
  await userEvent.click(
    await screen.findByRole("button", { name: "Switch account" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
  if (color !== null)
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${color}` }),
    );
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Sign in" }),
  );
}

async function startSwitchBeforeDestinationIsListed(
  kind: "signed-in" | "already-signed-in",
): Promise<{
  readonly harness: TeamBoundaryPageHarness;
  readonly showDestination: () => Promise<void>;
}> {
  let revision = "10";
  const harness = await mountTeamProviders({
    records: [EXISTING],
    revision: () => revision,
    answerAfterRequest: () =>
      teamAwaitLoginOutcomeAnswer({ kind, profileId: SWITCHED.profileId }),
  });
  await submitTeamSwitch(null);
  return {
    harness,
    showDestination: async () => {
      teamProfileRecordHttpBoundary.list = {
        status: 200,
        body: teamProfileRecordsBody([EXISTING, SWITCHED]),
      };
      revision = "11";
      await advance(POLL_MS);
    },
  };
}

describe("a team Switch account whose destination is not listed yet", () => {
  it("keeps an unresolved Switch open without selecting or writing a color", async () => {
    const { harness } = await startSwitchBeforeDestinationIsListed("signed-in");
    const dialog = screen.getByRole("dialog", { name: "Add a profile" });
    expect(
      await within(dialog).findByText("Couldn't confirm sign-in."),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Claude Code profile: Team login profile",
        hidden: true,
      }),
    ).toBeTruthy();
    expect(colourWrites()).toEqual([]);
    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);

    const held = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = held;
    const readsBefore = teamProfileRecordHttpBoundary.calls.filter(
      (call) => call.method === "GET" && call.url.endsWith("/profile-records"),
    ).length;
    const retry = within(dialog).getByRole("button", { name: "Retry" });
    await userEvent.click(retry);
    await waitFor(() => expect(retry).toHaveProperty("disabled", true));
    expect(
      within(retry).getByTestId("team-sign-in-retry-spinner"),
    ).toBeTruthy();
    await userEvent.click(retry);
    expect(
      teamProfileRecordHttpBoundary.calls.filter(
        (call) =>
          call.method === "GET" && call.url.endsWith("/profile-records"),
      ),
    ).toHaveLength(readsBefore + 1);
    held.resolve({ status: 200, body: teamProfileRecordsBody([EXISTING]) });
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Retry" }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      within(dialog).queryByTestId("team-sign-in-retry-spinner"),
    ).toBeNull();

    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Claude Code profile: Team login profile",
      }),
    ).toBeTruthy();
    expect(colourWrites()).toEqual([]);
  });

  it("waits for the confirmed existing account and lets the person use it", async () => {
    const { harness, showDestination } =
      await startSwitchBeforeDestinationIsListed("already-signed-in");
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
    });
    await advance(REASK_MS);
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBeTruthy();
    expect(screen.getByText("Couldn't confirm sign-in.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use$/ })).toBeNull();

    await showDestination();

    const dialog = screen.getByRole("dialog", { name: "Add a profile" });
    expect(
      await within(dialog).findByText(
        "Already signed in as Zelda's team account",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Sign in with another" }),
    ).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Use" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Claude Code profile: Zelda's team account",
      }),
    ).toBeTruthy();
    expect(colourWrites()).toEqual([]);
  });

  it("lets the person retry when the list fails while waiting for the existing account", async () => {
    const { harness } =
      await startSwitchBeforeDestinationIsListed("already-signed-in");
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
    });
    await advance(REASK_MS);

    teamProfileRecordHttpBoundary.list = { status: 503, body: null };
    await advance(POLL_MS);
    const dialog = screen.getByRole("dialog", { name: "Add a profile" });
    expect(
      await within(dialog).findByText(PROVIDER_STATE_UNREADABLE_COPY),
    ).toBeTruthy();

    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([EXISTING, SWITCHED]),
    };
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Retry" }),
    );
    await userEvent.click(
      await within(dialog).findByRole("button", { name: "Use" }),
    );
    expect(
      screen.getByRole("button", {
        name: "Claude Code profile: Zelda's team account",
      }),
    ).toBeTruthy();
  });
});

describe("the team's Add a profile dialog", () => {
  it("keeps one dialog and its form from the press until the account is confirmed", async () => {
    const harness = await mountTeamProviders({
      records: [EXISTING],
      revision: () => "10",
      answerAfterRequest: () =>
        teamAwaitLoginOutcomeAnswer({
          kind: "signed-in",
          profileId: SWITCHED.profileId,
        }),
    });
    const preflight = deferTeamProfileRecordAnswer();
    const add = await screen.findByRole("button", { name: "Add a profile" });
    teamProfileRecordHttpBoundary.nextListAnswer = preflight;
    await userEvent.click(add);

    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    const name = within(dialog).getByRole("textbox", { name: "Profile name" });
    const signIn = within(dialog).getByRole("button", { name: "Sign in" });
    await userEvent.clear(name);
    await userEvent.type(name, "Research");
    expect(signIn).toHaveProperty("disabled", true);

    preflight.resolve({
      status: 200,
      body: teamProfileRecordsBody([EXISTING]),
    });
    await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
    const confirmation = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = confirmation;
    await userEvent.click(signIn);

    expect(
      await within(dialog).findByText("Finishing profile setup"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBe(dialog);
    expect(name.isConnected).toBe(true);
    expect(name).toHaveProperty("value", "Research");
    expect(harness.paramsOf("providers.startLogin")).toMatchObject([
      { createProfile: { label: "Research" } },
    ]);

    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([EXISTING, SWITCHED]),
    };
    confirmation.resolve({
      status: 200,
      body: teamProfileRecordsBody([EXISTING, SWITCHED]),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("previews the first color the team's profiles leave free", async () => {
    const [first, second] = PROVIDER_PROFILE_ACCENT_COLORS;
    // The computer it signs in on lists none of the team's profiles.
    await mountTeamProviders({
      records: [{ ...EXISTING, color: first }],
      revision: () => "10",
      answerAfterRequest: () =>
        teamAwaitLoginOutcomeAnswer({ kind: "waiting-for-profile" }),
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });

    expect(
      within(dialog)
        .getByRole("button", { name: `Use color ${second}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
