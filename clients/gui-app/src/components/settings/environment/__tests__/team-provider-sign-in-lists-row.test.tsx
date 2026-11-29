import "./team-provider-profiles-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import { TeamProviders } from "@/components/settings/environment/team-providers";
import { AMBIENT_AUTH_PENDING_REPOLL_CAP } from "@/lib/providers/provider-ambient-auth";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountTeamPageThroughBoundary,
  teamAwaitLoginOutcomeAnswer,
  teamAwaitLoginSignInRequestAnswer,
  teamLoginStartedAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamAwaitLoginWireAnswer,
  type TeamBoundaryPageHarness,
  type TeamProfileRecordWireRow,
} from "./team-configuration-test-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
} from "./team-providers-test-support";

const POLL_MS = 5_000;
const REASK_MS = 2_000;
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

function colourWrites() {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) =>
      call.url.endsWith("/api/v3/environments/env-a/items/managed_profile") &&
      call.method === "PUT",
  );
}

/** The team Providers page, with the sign-in's second answer chosen by the test. */
async function mountTeamProviders(options: {
  readonly records: readonly TeamProfileRecordWireRow[];
  readonly revision: () => string;
  readonly answerAfterRequest: () => TeamAwaitLoginWireAnswer;
}): Promise<TeamBoundaryPageHarness> {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([...options.records]),
  };
  let awaits = 0;
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "environment.configuration.revision": () => ({
        revision: options.revision(),
      }),
      "providers.list": () => ({
        providers: [claudeLoginProviderRow()],
        native: null,
        offersSignIns: true,
      }),
      "providers.startLogin": () => {
        awaits = 0;
        return teamLoginStartedAnswer();
      },
      "providers.awaitLogin": () => {
        awaits += 1;
        return awaits === 1
          ? teamAwaitLoginSignInRequestAnswer()
          : options.answerAfterRequest();
      },
    },
    "providers",
  );
  negotiateMethods({
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 5 },
  });
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  render(<TeamProviders />, { wrapper: harness.Wrapper });
  return harness;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("a team sign-in that closes before its row is listed", () => {
  it("lists the row on the configuration revision's own poll, with no focus, and writes the picked colour", async () => {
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
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${PICKED_COLOR}` }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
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
    await waitFor(() => {
      expect(colourWrites()).toHaveLength(1);
    });
    const written = colourWrites()[0]?.body;
    expect(typeof written === "string" ? written : null).toContain(
      `"color":"${PICKED_COLOR}"`,
    );
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
  });

  it.each(["Add a profile", "Sign in again"] as const)(
    "settles %s as a completed sign-in once the host keeps answering with no profile past the re-ask cap",
    async (entry) => {
      const harness = await mountTeamProviders({
        records: entry === "Sign in again" ? [EXISTING] : [],
        revision: () => "10",
        answerAfterRequest: () =>
          teamAwaitLoginOutcomeAnswer({ kind: "waiting-for-profile" }),
      });
      await userEvent.click(await screen.findByRole("button", { name: entry }));
      const dialog = await screen.findByRole("dialog", { name: entry });
      if (entry === "Add a profile")
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Sign in" }),
        );

      await advance(REASK_MS * (AMBIENT_AUTH_PENDING_REPOLL_CAP + 1));

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(
        AMBIENT_AUTH_PENDING_REPOLL_CAP + 2,
      );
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
  it("closes on a new sign-in and selects the switched profile when its row arrives", async () => {
    const { harness, showDestination } =
      await startSwitchBeforeDestinationIsListed("signed-in");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);

    await showDestination();

    expect(
      await screen.findByRole("button", {
        name: "Claude Code profile: Zelda's team account",
      }),
    ).toBeTruthy();
  });

  it("waits for the confirmed existing account and lets the person use it", async () => {
    const { harness, showDestination } =
      await startSwitchBeforeDestinationIsListed("already-signed-in");
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
    });
    await advance(REASK_MS);
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBeTruthy();
    expect(screen.queryByText(/Sign-in did not finish/)).toBeNull();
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

  it("saves both colors when two switched profiles arrive after sign-in", async () => {
    let revision = "10";
    let profileId = SWITCHED.profileId;
    const other = {
      ...SWITCHED,
      profileId: "second-team-profile",
      name: "Second team account",
    };
    const otherColor = PROVIDER_PROFILE_ACCENT_COLORS[3];
    await mountTeamProviders({
      records: [EXISTING],
      revision: () => revision,
      answerAfterRequest: () =>
        teamAwaitLoginOutcomeAnswer({ kind: "signed-in", profileId }),
    });

    await submitTeamSwitch(PICKED_COLOR);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    profileId = other.profileId;
    await submitTeamSwitch(otherColor);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(colourWrites()).toEqual([]);

    const planned = [
      [SWITCHED, PICKED_COLOR],
      [other, otherColor],
    ] as const;
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: planned.map(([profile]) =>
          configurationItem({
            kind: "managed_profile",
            key: `claude:${profile.profileId}`,
            value: {
              name: profile.name,
              color: null,
              harnessId: "claude",
              accountIdentity: null,
              needsLink: false,
              enabled: true,
            },
            revision: 1,
          }),
        ),
      },
    };
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([EXISTING, SWITCHED, other]),
    };
    revision = "11";
    await advance(POLL_MS);

    await waitFor(() => {
      expect(colourWrites()).toHaveLength(2);
    });
    const written = colourWrites().map((write) => write.body);
    for (const [profile, color] of planned) {
      expect(written).toContainEqual(
        expect.stringMatching(
          new RegExp(`"key":"claude:${profile.profileId}".*"color":"${color}"`),
        ),
      );
    }
  });
});
