// First: its module mocks must be registered before the view is imported.
import {
  authnAnswer,
  mountTeamPage,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { MembersView } from "@/components/settings/members/members-view";
import type { MembersListMember } from "@/components/settings/members/types";
import { environmentQueryKeys } from "@/lib/query-keys";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  // `TEAM_TEST_VIEWER`, which a hoisted mock can't import.
  useCloudChatViewerId: () => "team-test-user",
}));
vi.mock("@/lib/host/local-admission-invalidation", () => ({
  noteHostMembershipChanged: vi.fn(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  onRemove.mockClear();
  useAuthStore.setState({ contextMetadata: null });
});

const PREVIEW = "POST /api/v3/environments/env-a/members/removal-preview";
const CAPABILITIES = "GET /api/v3/environments/env-a/secrets/capabilities";

const PRIYA = {
  userId: "u-priya",
  displayName: "Priya",
  email: "priya@acme.test",
  effectiveRole: "editor",
  linkedPlan: false,
  inviteState: "accepted",
  invitedAddress: null,
} satisfies MembersListMember;
const ADA = {
  ...PRIYA,
  userId: "u-ada",
  displayName: "Ada",
  email: "ada@acme.test",
  effectiveRole: "admin",
} satisfies MembersListMember;

interface Computer {
  readonly hostId: string;
  readonly name: string | null;
}
const STUDIO: Computer = { hostId: "host-studio", name: "Studio" };
const LAPTOP: Computer = { hostId: "host-laptop", name: "Laptop" };
const NAMELESS: Computer = { hostId: "host-nameless", name: null };

/** The part an authn with computers adds, for Priya's seat. */
function computersPart(
  given: readonly Computer[],
  secretNames: readonly string[],
  giverUnknown: readonly Computer[],
) {
  return {
    computers: {
      given: [{ memberId: "u-priya", computers: given, secretNames }],
      giverUnknown,
    },
  };
}

function capabilities(asked: {
  readonly environmentSecretsReachComputers?: boolean;
}): EnvironmentTransportAnswer {
  return authnAnswer(200, {
    environmentSecretsWrite: true,
    networkPolicy: null,
    ...asked,
  });
}

const ON = capabilities({ environmentSecretsReachComputers: true });

const onRemove = vi.fn(() => Promise.resolve({ outcome: "removed" as const }));

function mountView(options: {
  readonly capabilities:
    | EnvironmentTransportAnswer
    | Promise<EnvironmentTransportAnswer>;
  readonly preview: () => object | Promise<object>;
}): TeamPageHarness {
  const harness = mountTeamPage(
    { kind: "host" },
    {
      "environment.members": () => ({
        members: [ADA, PRIYA].map((entry) => ({ ...entry, avatarUrl: null })),
        nextCursor: null,
        legacyRoleNoticeSeenAt: 1,
        legacyMembers: [],
      }),
    },
  );
  harness.cloudResponses.set(CAPABILITIES, () => options.capabilities);
  harness.cloudResponses.set(PREVIEW, async () =>
    authnAnswer(200, { sandboxesToRekey: 0, ...(await options.preview()) }),
  );
  // A claim is this person's own write, so it needs them signed in.
  useAuthStore.setState({
    contextMetadata: { userId: TEAM_TEST_VIEWER, username: TEAM_TEST_VIEWER },
  });
  render(
    <harness.Wrapper>
      <RunnerHostContext.Provider value={dashboardRunnerHost()}>
        <MembersView
          environmentId="env-a"
          teamName="Acme"
          teamHandle="acme"
          currentUserId="u-ada"
          viewerRole="admin"
          membersRead="ready"
          members={[ADA, PRIYA]}
          legacyMembers={[]}
          legacyRoleNoticeSeenAt={1}
          rowDetails={() => null}
          onRetryMembers={() => undefined}
          onInvite={() => Promise.resolve({ outcome: "sent", seatDelta: null })}
          onSetRole={() => Promise.resolve({ outcome: "changed" })}
          onRemove={onRemove}
          invitePending={false}
          setRolePending={false}
          removePending={false}
          hostLabel={() => null}
          onNoticeSeen={() => undefined}
        />
      </RunnerHostContext.Provider>
    </harness.Wrapper>,
  );
  return harness;
}

async function openRemove(
  harness: TeamPageHarness,
  user: UserEvent,
): Promise<HTMLElement> {
  // The switch's answer is in before the dialog opens, as on a page someone
  // has read before pressing Remove.
  await waitFor(() => {
    expect(
      harness.cloudRequests.some(({ url }) => url.includes("/capabilities")),
    ).toBe(true);
    expect(harness.queryClient.isFetching()).toBe(0);
  });
  await user.click(screen.getByRole("button", { name: "Remove" }));
  return screen.findByTestId("members-remove-preview-table");
}

/** Each row as [label, what it says]. */
function rows(table: HTMLElement): readonly (readonly string[])[] {
  return Array.from(table.querySelectorAll("tr"), (row) =>
    Array.from(row.children, (cell) => cell.textContent),
  );
}

const CANNOT_RECALL_TODAY =
  'Files Priya already copied off a host and work already done upstream with Acme\'s services. What Priya started stays, labelled "started by a former member".';

const TODAY = [
  [
    "Priya's work now",
    "Their connections close. Work they started keeps running for Acme under their name.",
  ],
  ["Shared sign-ins", "None."],
  ["Can't be recalled", CANNOT_RECALL_TODAY],
];

describe("the computers in a removal's preview", () => {
  it.each([
    {
      case: "the switch is off",
      capabilities: capabilities({ environmentSecretsReachComputers: false }),
      part: computersPart([STUDIO], ["DATABASE_URL"], [LAPTOP]),
    },
    {
      case: "the service doesn't say whether secrets reach computers",
      capabilities: capabilities({}),
      part: computersPart([STUDIO], ["DATABASE_URL"], [LAPTOP]),
    },
    {
      case: "that answer can't be read",
      capabilities: authnAnswer(500, { code: "unavailable", error: "down" }),
      part: computersPart([STUDIO], ["DATABASE_URL"], [LAPTOP]),
    },
    {
      case: "an older service leaves the computers out",
      capabilities: ON,
      part: {},
    },
    {
      case: "the person never joined",
      capabilities: ON,
      part: { computers: { given: [], giverUnknown: [LAPTOP] } },
    },
  ])(
    "reads as today, with Remove on, when $case",
    async ({ capabilities: answer, part }) => {
      const harness = mountView({ capabilities: answer, preview: () => part });
      const table = await openRemove(harness, userEvent.setup());
      expect(rows(table)).toEqual(TODAY);
      expect(
        screen.getByTestId<HTMLButtonElement>("members-remove-confirm")
          .disabled,
      ).toBe(false);
    },
  );

  it.each([
    {
      case: "lists the computers",
      answer: ON,
      labels: [
        "Priya's work now",
        "Shared sign-ins",
        "Computers Priya gave",
        "Can't be recalled",
      ],
    },
    {
      case: "reads as today",
      answer: authnAnswer(500, { code: "unavailable", error: "down" }),
      labels: TODAY.map(([label]) => label),
    },
  ])(
    "keeps Remove off until the switch's own read settles, then $case",
    async ({ answer, labels }) => {
      const reading = Promise.withResolvers<EnvironmentTransportAnswer>();
      const harness = mountView({
        capabilities: reading.promise,
        preview: () => computersPart([STUDIO], ["DATABASE_URL"], [LAPTOP]),
      });
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Remove" }));
      // The preview is in; the switch's answer is the one read still out.
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(
            environmentQueryKeys.removalPreview(
              "env-a",
              "u-priya",
              TEAM_TEST_VIEWER,
            ),
          )?.status,
        ).toBe("success");
      });
      const remove = screen.getByTestId<HTMLButtonElement>(
        "members-remove-confirm",
      );
      expect(remove.disabled).toBe(true);
      expect(screen.queryByTestId("members-remove-preview-table")).toBeNull();

      reading.resolve(answer);
      const table = await screen.findByTestId("members-remove-preview-table");
      expect(rows(table).map(([label]) => label)).toEqual(labels);
      expect(remove.disabled).toBe(false);
    },
  );

  it("lists the computers this person gave and the ones no giver is known for", async () => {
    const harness = mountView({
      capabilities: ON,
      preview: () =>
        computersPart(
          [STUDIO, NAMELESS],
          ["DATABASE_URL", "STRIPE_KEY"],
          [LAPTOP],
        ),
    });
    const table = await openRemove(harness, userEvent.setup());
    expect(rows(table)).toEqual([
      TODAY[0],
      TODAY[1],
      [
        "Computers Priya gave",
        "StudioClaim this computerUnnamed computerClaim this computer" +
          "Not known who gave theseLaptopClaim this computer" +
          "They stay with Acme and keep getting its secrets until someone claims them.",
      ],
      [
        "Can't be recalled",
        'Files Priya already copied off a host and work already done upstream with Acme\'s services. Secrets that computers Priya gave already got: DATABASE_URL, STRIPE_KEY. What Priya started stays, labelled "started by a former member".',
      ],
    ]);
    const unknown = within(table).getByRole("list", {
      name: "Not known who gave these",
    });
    expect(within(unknown).getByText("Laptop")).toBeTruthy();
    expect(within(unknown).queryByText("Studio")).toBeNull();
  });

  it("says None. when no computer is left with the team", async () => {
    const harness = mountView({
      capabilities: ON,
      preview: () => computersPart([], [], []),
    });
    const table = await openRemove(harness, userEvent.setup());
    expect(rows(table)).toEqual([
      TODAY[0],
      TODAY[1],
      ["Computers Priya gave", "None."],
      TODAY[2],
    ]);
  });

  it("lists the ones no giver is known for when this person gave none", async () => {
    const harness = mountView({
      capabilities: ON,
      preview: () => computersPart([], [], [LAPTOP]),
    });
    const table = await openRemove(harness, userEvent.setup());
    expect(rows(table)[2]).toEqual([
      "Computers Priya gave",
      "None.Not known who gave theseLaptopClaim this computer" +
        "They stay with Acme and keep getting its secrets until someone claims them.",
    ]);
  });

  it("claims a computer from the row and reads the list again", async () => {
    const user = userEvent.setup();
    let given = [STUDIO];
    let reread: Promise<void> = Promise.resolve();
    const again = Promise.withResolvers<void>();
    const harness = mountView({
      capabilities: ON,
      preview: async () => {
        await reread;
        return computersPart(given, [], [LAPTOP]);
      },
    });
    const release = vi
      .spyOn(harness.auth, "releaseTeamComputer")
      .mockImplementation((): Promise<TeamComputerReleaseResult> => {
        given = [];
        reread = again.promise;
        return Promise.resolve({ kind: "ok" });
      });
    const table = await openRemove(harness, user);

    const studio = within(table).getByText("Studio").closest("li");
    if (studio === null) throw new Error("no row for Studio");
    await user.click(
      within(studio).getByRole("button", { name: "Claim this computer" }),
    );
    const claim = await screen.findByRole("dialog", { name: "Claim Studio?" });
    expect(claim.textContent).toContain(
      "This computer will become yours. The team will lose access to it.",
    );
    // Asked first: nothing is claimed by opening the question.
    expect(release).not.toHaveBeenCalled();
    await user.click(
      within(claim).getByRole("button", { name: "Claim this computer" }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Claim Studio?" }),
      ).toBeNull();
    });
    // Still listed until the list is read again, and not to be claimed twice.
    const claims = (): readonly boolean[] =>
      within(table)
        .getAllByRole<HTMLButtonElement>("button", {
          name: "Claim this computer",
        })
        .map((button) => button.disabled);
    expect(claims()).toEqual([true, true]);
    again.resolve();
    await waitFor(() => {
      expect(within(table).queryByText("Studio")).toBeNull();
    });
    expect(claims()).toEqual([false]);
    expect(release.mock.calls).toEqual([["host-studio", "env-a"]]);
    expect(within(table).getByText("Laptop")).toBeTruthy();
    // The removal is still being asked about: a claim removes nobody.
    expect(onRemove).not.toHaveBeenCalled();
    await user.click(screen.getByTestId("members-remove-confirm"));
    expect(onRemove.mock.calls).toEqual([[{ userId: "u-priya" }]]);
  });

  it("keeps the computer and says why when its claim is refused", async () => {
    const user = userEvent.setup();
    const harness = mountView({
      capabilities: ON,
      preview: () => computersPart([STUDIO], [], []),
    });
    vi.spyOn(harness.auth, "releaseTeamComputer").mockResolvedValue({
      kind: "not-found",
    });
    const table = await openRemove(harness, user);
    await user.click(
      within(table).getByRole("button", { name: "Claim this computer" }),
    );
    const claim = await screen.findByRole("dialog", { name: "Claim Studio?" });
    await user.click(
      within(claim).getByRole("button", { name: "Claim this computer" }),
    );
    expect((await within(claim).findByRole("alert")).textContent).toBe(
      "This computer is no longer available to claim.",
    );
    expect(within(table).getByText("Studio")).toBeTruthy();
  });
});
