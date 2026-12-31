import "./team-provider-profiles-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_PROFILE_ACCENT_COLORS } from "@traycer/protocol/host/provider-schemas";
import {
  configurationItem,
  deferTeamProfileItemWrite,
  deferTeamProfileRecordAnswer,
  teamAwaitLoginOutcomeAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBodyWithHistory,
  type TeamAwaitLoginWireAnswer,
  type TeamProfileRecordListBody,
} from "./team-configuration-test-support";
import {
  advance,
  colourWrites,
  mountTeamProviders,
  POLL_MS,
} from "./team-provider-sign-in-test-support";

const PICKED_COLOR = PROVIDER_PROFILE_ACCENT_COLORS[2];
const WRITE_COLOR = PROVIDER_PROFILE_ACCENT_COLORS[3];

const ACCOUNT_A = teamProfileRecord({
  profileId: "team-account-a",
  harnessId: "claude",
  name: "Account A",
  readerLabel: "live",
  kind: "oauth_code",
});
const ACCOUNT_B = teamProfileRecord({
  profileId: "team-account-b",
  harnessId: "claude",
  name: "Account B",
  readerLabel: "live",
  kind: "oauth_code",
});

let revision = "10";

beforeEach(() => {
  revision = "10";
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function removedRow(profileId: string) {
  return {
    profileId,
    harnessId: "claude",
    removedAt: 1_700_000_000,
    personIntentNumber: "1",
  };
}

/** B is the only live row and A is recorded as removed. */
function aRemoved(): TeamProfileRecordListBody {
  return teamProfileRecordsBodyWithHistory([ACCOUNT_B], {
    removed: [removedRow(ACCOUNT_A.profileId)],
    aliases: [],
  });
}

/** A is no longer a row: the list folds it into B. */
function aFoldedIntoB(): TeamProfileRecordListBody {
  return teamProfileRecordsBodyWithHistory([ACCOUNT_B], {
    removed: [],
    aliases: [
      {
        harnessId: "claude",
        sourceScope: "environment",
        oldProfileId: ACCOUNT_A.profileId,
        profileId: ACCOUNT_B.profileId,
      },
    ],
  });
}

function bRemoved(): TeamProfileRecordListBody {
  return teamProfileRecordsBodyWithHistory([ACCOUNT_A], {
    removed: [removedRow(ACCOUNT_B.profileId)],
    aliases: [],
  });
}

function showList(body: TeamProfileRecordListBody): void {
  teamProfileRecordHttpBoundary.list = { status: 200, body };
}

function httpWrites() {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) => call.method !== "GET",
  );
}

const SIGN_IN_ANSWER_NEVER: () => TeamAwaitLoginWireAnswer = () => {
  throw new Error("no sign-in is started in this test");
};

async function openEditorOnA() {
  const harness = await mountTeamProviders({
    records: [ACCOUNT_A, ACCOUNT_B],
    revision: () => revision,
    answerAfterRequest: SIGN_IN_ANSWER_NEVER,
  });
  await userEvent.click(await screen.findByRole("button", { name: "Manage" }));
  const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
  fireEvent.change(within(dialog).getByLabelText("Profile name"), {
    target: { value: "Draft name" },
  });
  return { harness, dialog };
}

describe("a team account being signed in when the list folds it", () => {
  it("keeps the agents switch, on the row it was folded into", async () => {
    await mountTeamProviders({
      records: [ACCOUNT_A, ACCOUNT_B],
      revision: () => revision,
      answerAfterRequest: () =>
        teamAwaitLoginOutcomeAnswer({ kind: "waiting-for-profile" }),
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to Account A",
    });
    expect(
      await within(dialog).findByRole("switch", {
        name: "Allow agents to use Account A",
      }),
    ).toBeTruthy();

    showList(aFoldedIntoB());
    revision = "11";
    await advance(POLL_MS);

    expect(
      await within(dialog).findByRole("switch", {
        name: "Allow agents to use Account B",
      }),
    ).toBeTruthy();
  });
});

describe("a team account whose editor is open when the list changes", () => {
  it("replaces the editor with Was removed and Done when the account is removed", async () => {
    await openEditorOnA();

    showList(aRemoved());
    revision = "11";
    await advance(POLL_MS);

    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    expect(await within(dialog).findByText("Was removed")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
    for (const name of ["Save changes", "Remove profile", "Switch account"])
      expect(within(dialog).queryByRole("button", { name })).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /^Sign out/ }),
    ).toBeNull();

    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(httpWrites()).toEqual([]);
  });

  it("keeps the editor open on the live row, with the typed draft, when the account is folded into another row", async () => {
    const { dialog } = await openEditorOnA();
    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: ACCOUNT_B.profileId,
        harnessId: "claude",
        recordRevision: "2",
        name: "Draft name",
      },
    };
    showList(aFoldedIntoB());
    revision = "11";
    await advance(POLL_MS);

    await waitFor(() => {
      expect(
        within(dialog).getByText(/^Update how Account B appears/),
      ).toBeTruthy();
    });
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBe(dialog);
    expect(within(dialog).queryByText("Was removed")).toBeNull();
    expect(
      within(dialog).getByLabelText<HTMLInputElement>("Profile name").value,
    ).toBe("Draft name");

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(httpWrites()).toHaveLength(1);
    });
    expect(httpWrites()[0]?.method).toBe("POST");
    expect(httpWrites()[0]?.url).toMatch(
      new RegExp(`/profile-records/${ACCOUNT_B.profileId}/name$`),
    );
    expect(httpWrites()[0]?.body).toContain("Draft name");
  });

  it("does not start the color write when the rename refresh records removal", async () => {
    const { dialog } = await openEditorOnA();
    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: ACCOUNT_A.profileId,
        harnessId: "claude",
        recordRevision: "2",
        name: "Draft name",
      },
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          configurationItem({
            kind: "managed_profile",
            key: `claude:${ACCOUNT_A.profileId}`,
            value: {
              name: ACCOUNT_A.name,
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
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${WRITE_COLOR}` }),
    );
    const heldAction = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextActionAnswer = heldAction;
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(teamProfileRecordHttpBoundary.nextActionAnswer).toBeNull();
    });
    const removalRead = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = removalRead;
    heldAction.resolve({
      status: 200,
      body: teamProfileRecordHttpBoundary.action.body,
    });
    await waitFor(() => {
      expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull();
    });
    removalRead.resolve({ status: 200, body: aRemoved() });

    expect(await screen.findByText("Was removed")).toBeTruthy();
    const removedDialog = screen.getByRole("dialog", { name: "Edit profile" });
    expect(
      within(removedDialog).getByRole("button", { name: "Done" }),
    ).toBeTruthy();
    expect(httpWrites().map((call) => call.method)).toEqual(["POST"]);
    expect(colourWrites()).toEqual([]);
  });
});

/** The sign-in's answer, once the test has put the list the fresh read must return. */
async function mountSignInThatReads(
  outcome: NonNullable<TeamAwaitLoginWireAnswer["profileOutcome"]>,
  listAtAnswer: TeamProfileRecordListBody,
) {
  return mountTeamProviders({
    records: [ACCOUNT_A, ACCOUNT_B],
    revision: () => revision,
    answerAfterRequest: () => {
      showList(listAtAnswer);
      return teamAwaitLoginOutcomeAnswer(outcome);
    },
  });
}

describe("a team sign-in result that names an account the list says was removed", () => {
  it("shows Was removed with Done, selects nothing and writes no colour", async () => {
    await mountSignInThatReads(
      { kind: "signed-in", profileId: ACCOUNT_A.profileId },
      aRemoved(),
    );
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

    expect(await within(dialog).findByText("Was removed")).toBeTruthy();
    await advance(POLL_MS);
    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBe(dialog);
    expect(within(dialog).queryByText(/Signed in as/)).toBeNull();
    expect(colourWrites()).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(colourWrites()).toEqual([]);
  });

  it("turns the Use confirmation into Was removed when a later poll removes the account", async () => {
    await mountSignInThatReads(
      { kind: "already-signed-in", profileId: ACCOUNT_B.profileId },
      teamProfileRecordsBodyWithHistory([ACCOUNT_A, ACCOUNT_B], {
        removed: [],
        aliases: [],
      }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Manage" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Switch account" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );
    expect(
      await within(dialog).findByText("Already signed in as Account B"),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Use" })).toBeTruthy();

    showList(bRemoved());
    revision = "11";
    await advance(POLL_MS);

    expect(await within(dialog).findByText("Was removed")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Use" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("uses the later removal read even when the computer clock moves backward", async () => {
    vi.setSystemTime(new Date("2026-12-05T12:00:00.000Z"));
    await mountSignInThatReads(
      { kind: "already-signed-in", profileId: ACCOUNT_B.profileId },
      teamProfileRecordsBodyWithHistory([ACCOUNT_A, ACCOUNT_B], {
        removed: [],
        aliases: [],
      }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Manage" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Switch account" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );
    expect(
      await within(dialog).findByRole("button", { name: "Use" }),
    ).toBeTruthy();

    vi.setSystemTime(new Date("2026-12-05T11:00:00.000Z"));
    showList(bRemoved());
    revision = "11";
    await advance(POLL_MS);

    expect(await within(dialog).findByText("Was removed")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Use" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("shows Was removed when the first fresh read already records the account as removed", async () => {
    await mountSignInThatReads(
      { kind: "already-signed-in", profileId: ACCOUNT_B.profileId },
      bRemoved(),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Manage" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Switch account" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );

    expect(await within(dialog).findByText("Was removed")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Use" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("keeps the removed result open when a held successful color write completes after removal", async () => {
    const harness = await mountSignInThatReads(
      { kind: "signed-in", profileId: ACCOUNT_A.profileId },
      teamProfileRecordsBodyWithHistory([ACCOUNT_A, ACCOUNT_B], {
        removed: [],
        aliases: [],
      }),
    );
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          configurationItem({
            kind: "managed_profile",
            key: `claude:${ACCOUNT_A.profileId}`,
            value: {
              name: ACCOUNT_A.name,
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
    const heldWrite = deferTeamProfileItemWrite();
    teamProfileRecordHttpBoundary.deferredItemWrite = heldWrite;
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${WRITE_COLOR}` }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );
    await waitFor(() => expect(colourWrites()).toHaveLength(1));

    showList(aRemoved());
    revision = "11";
    await advance(POLL_MS);
    expect(await within(dialog).findByText("Was removed")).toBeTruthy();

    // The response is resolved by the boundary after the tombstone is visible.
    heldWrite.resolve(200);
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog", { name: "Add a profile" })).toBe(dialog);
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
  });
});

describe("a team sign-in result that names an id the list folded into another row", () => {
  it("offers one Use confirmation for a switched alias across a reread", async () => {
    const oldId = "offered-alias";
    const list = teamProfileRecordsBodyWithHistory([ACCOUNT_A, ACCOUNT_B], {
      removed: [],
      aliases: [
        {
          harnessId: "claude",
          sourceScope: "environment",
          oldProfileId: oldId,
          profileId: ACCOUNT_B.profileId,
        },
      ],
    });
    await mountSignInThatReads(
      { kind: "already-signed-in", profileId: oldId },
      list,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Manage" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Switch account" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );
    expect(
      await within(dialog).findByText("Already signed in as Account B"),
    ).toBeTruthy();
    showList(list);
    revision = "11";
    await advance(POLL_MS);
    expect(within(dialog).getAllByRole("button", { name: "Use" })).toHaveLength(
      1,
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Use" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Claude Code profile: Account B" }),
    ).toBeTruthy();
    expect(colourWrites()).toEqual([]);
  });

  it("confirms no account for an id only another computer's alias names", async () => {
    const oldId = "offered-alias";
    await mountSignInThatReads(
      { kind: "already-signed-in", profileId: oldId },
      teamProfileRecordsBodyWithHistory([ACCOUNT_A, ACCOUNT_B], {
        removed: [],
        aliases: [
          {
            harnessId: "claude",
            sourceScope: "a3d5e7f9-1b2c-4d6e-8f90-5a4b3c2d1e0f",
            oldProfileId: oldId,
            profileId: ACCOUNT_B.profileId,
          },
        ],
      }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Manage" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Switch account" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sign in" }),
    );

    expect(
      await within(dialog).findByText("Couldn't confirm sign-in."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByText("Already signed in as Account B"),
    ).toBeNull();
    expect(colourWrites()).toEqual([]);
  });

  it("selects and colours the live row the id resolves to", async () => {
    const OLD_ID = "team-account-old-id";
    await mountSignInThatReads(
      { kind: "signed-in", profileId: OLD_ID },
      teamProfileRecordsBodyWithHistory([ACCOUNT_A, ACCOUNT_B], {
        removed: [],
        aliases: [
          {
            harnessId: "claude",
            sourceScope: "environment",
            oldProfileId: OLD_ID,
            profileId: ACCOUNT_B.profileId,
          },
        ],
      }),
    );
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          configurationItem({
            kind: "managed_profile",
            key: `claude:${ACCOUNT_B.profileId}`,
            value: {
              name: "Account B",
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
      expect(colourWrites()).toHaveLength(1);
    });
    const written = colourWrites()[0]?.body ?? "";
    expect(written).toContain(`"key":"claude:${ACCOUNT_B.profileId}"`);
    expect(written).toContain(`"color":"${PICKED_COLOR}"`);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      screen.getByRole("button", { name: "Claude Code profile: Account B" }),
    ).toBeTruthy();
  });
});
