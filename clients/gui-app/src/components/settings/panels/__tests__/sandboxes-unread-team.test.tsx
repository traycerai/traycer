import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  resetSandboxesPage,
  selectSandboxesTab,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => null,
  useNavigate: () => () => Promise.resolve(),
}));

const READ_FAILED = "Couldn't read Acme's sandboxes.";
/** Whatever the page calls the team. */
const ANY_READ_FAILED = /^Couldn't read .+ sandboxes\.$/;
const TEAM_UNREAD: TeamEnvironmentFetchResult = {
  kind: "network-error",
  detail: "The transport did not answer.",
};
const EPOCH = new Date("2026-01-01T00:00:00Z");

const ROWS: EnvironmentDescriptorV11[] = [
  {
    environmentId: "env-me",
    ownerKind: "user",
    ownerId: TEAM_TEST_VIEWER,
    roomId: "room-me",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  },
  {
    environmentId: "env-a",
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
    effectiveRole: "viewer",
    kind: "team",
    hostCount: 1,
    providerHandle: "handle-a",
  },
];

function memberOfAcme(): AuthenticatedUser {
  const subscription = {
    id: "sub-team",
    userID: AUTHENTICATED_USER_FIXTURE_ID,
    orgID: null,
    teamID: "team-a",
    customerId: "cus-team",
    createdAt: EPOCH,
    updatedAt: EPOCH,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "ULTRA_1X_V3",
    hasPaymentMethod: true,
    rechargeRateSeconds: 60,
    isInTrial: false,
    totalPlanCredits: 500,
    hasActiveBundle: false,
    bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
    team: {
      id: "team-a",
      slug: "Acme",
      avatarUrl: null,
      privacyMode: false,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    },
  } satisfies AuthenticatedUser["teamSubscriptions"][number];
  return {
    ...createAuthenticatedUserFixture(undefined),
    teamSubscriptions: [subscription],
  };
}

interface Reads {
  readonly harness: TeamPageHarness;
  readonly list: Mock<
    () => Promise<{ environments: EnvironmentDescriptorV11[] }>
  >;
  readonly user: MockInstance<
    TeamPageHarness["auth"]["fetchAuthenticatedUser"]
  >;
  readonly team: MockInstance<TeamPageHarness["auth"]["getTeamEnvironment"]>;
}

/** A Viewer of Acme, who owns Personal, with Acme picked. */
function signIn(): Reads {
  const list = vi.fn(() => Promise.resolve({ environments: ROWS }));
  const harness = mountSignedInTeamPage(poolSource("viewer"), {
    "environment.list": list,
    "environment.members": () => ({
      members: [],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    }),
  });
  const user = vi
    .spyOn(harness.auth, "fetchAuthenticatedUser")
    .mockResolvedValue(memberOfAcme());
  const team = vi
    .spyOn(harness.auth, "getTeamEnvironment")
    .mockResolvedValue({ kind: "ok", environmentId: "env-a" });
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  return { harness, list, user, team };
}

function open(reads: Reads): void {
  render(<SandboxesSettingsPanel />, { wrapper: reads.harness.Wrapper });
}

function ListReader(): null {
  useEnvironmentListQuery(true);
  return null;
}

/** The page beside the Settings sidebar's read of the environment list. */
function openBesideSidebar(reads: Reads): void {
  render(
    <>
      <ListReader />
      <SandboxesSettingsPanel />
    </>,
    { wrapper: reads.harness.Wrapper },
  );
}

/** What the page would ask Personal about, were Personal standing in. */
function personalRequests(harness: TeamPageHarness): string[] {
  return harness.cloudRequests
    .map((request) => new URL(request.url).pathname)
    .filter(
      (path) =>
        path.includes("/env-me/") &&
        /egress-policy|sandbox|configuration/.test(path),
    );
}

function expectNothingOfPersonal(harness: TeamPageHarness): void {
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.queryByText(/Your sandboxes/)).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Allowed hosts" })).toBeNull();
  expect(personalRequests(harness)).toEqual([]);
}

const teamTab = (): Promise<HTMLElement> =>
  screen.findByRole("tab", { name: /^Acme's sandboxes/ });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSandboxesPage();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  resetTeamPageHarness();
});

describe("Settings › Sandboxes while the picked team is unread", () => {
  it("shows nothing of Personal until the team's environment is read", async () => {
    const reads = signIn();
    const held = Promise.withResolvers<TeamEnvironmentFetchResult>();
    reads.team.mockReturnValue(held.promise);
    open(reads);
    await waitFor(() => expect(reads.team).toHaveBeenCalledWith("team-a"));
    await waitFor(() =>
      expect(
        screen.getByText(
          "Cloud machines your team's agents and shells run on.",
        ),
      ).toBeTruthy(),
    );

    expectNothingOfPersonal(reads.harness);
    expect(screen.queryByText(READ_FAILED)).toBeNull();

    act(() => held.resolve({ kind: "ok", environmentId: "env-a" }));

    expect(await teamTab()).toBeTruthy();
  });

  it("says the team's sandboxes are unread and reads them again on Retry", async () => {
    const reads = signIn();
    reads.team.mockResolvedValue(TEAM_UNREAD);
    open(reads);

    expect(await screen.findByText(READ_FAILED)).toBeTruthy();
    expectNothingOfPersonal(reads.harness);

    reads.team.mockResolvedValue({ kind: "ok", environmentId: "env-a" });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await teamTab()).toBeTruthy();
    expect(screen.queryByText(READ_FAILED)).toBeNull();
  });

  it("shows no failure while the environment list is still to come", async () => {
    const reads = signIn();
    const heldList = Promise.withResolvers<{
      environments: EnvironmentDescriptorV11[];
    }>();
    const heldTeam = Promise.withResolvers<TeamEnvironmentFetchResult>();
    reads.list.mockReturnValue(heldList.promise);
    reads.team.mockReturnValue(heldTeam.promise);
    openBesideSidebar(reads);
    await waitFor(() => expect(reads.list).toHaveBeenCalled());
    // A team is asked for only once the signed-in user's read has settled.
    await waitFor(() => expect(reads.team).toHaveBeenCalledWith("team-a"));

    expectNothingOfPersonal(reads.harness);
    expect(screen.queryByText(ANY_READ_FAILED)).toBeNull();

    act(() => heldList.resolve({ environments: ROWS }));
    act(() => heldTeam.resolve({ kind: "ok", environmentId: "env-a" }));

    expect(await teamTab()).toBeTruthy();
  });

  it("reads the environment list again on Retry when that read failed", async () => {
    const reads = signIn();
    reads.list.mockRejectedValue(new Error("The list read failed."));
    reads.team.mockResolvedValue(TEAM_UNREAD);
    openBesideSidebar(reads);
    // Without the list, the page has no name for the team.
    expect(
      await screen.findByText("Couldn't read this team's sandboxes."),
    ).toBeTruthy();
    expectNothingOfPersonal(reads.harness);

    reads.list.mockResolvedValue({ environments: ROWS });
    reads.team.mockResolvedValue({ kind: "ok", environmentId: "env-a" });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await teamTab()).toBeTruthy();
    expect(screen.queryByText(ANY_READ_FAILED)).toBeNull();
  });

  it("says the same when the signed-in user can't be read, so no team is known", async () => {
    const reads = signIn();
    reads.user.mockRejectedValue(new Error("The user read failed."));
    open(reads);

    expect(await screen.findByText(READ_FAILED)).toBeTruthy();
    expectNothingOfPersonal(reads.harness);

    reads.user.mockResolvedValue(memberOfAcme());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await teamTab()).toBeTruthy();
    expect(screen.queryByText(READ_FAILED)).toBeNull();
  });

  it("never gives a team's Viewer Personal's rules form while the team is unread", async () => {
    const reads = signIn();
    reads.team.mockResolvedValue(TEAM_UNREAD);
    selectSandboxesTab("personal", "network");
    selectSandboxesTab("team:team-a", "network");
    open(reads);

    expect(await screen.findByText(READ_FAILED)).toBeTruthy();
    expectNothingOfPersonal(reads.harness);
    expect(screen.queryByRole("button", { name: "Save rules" })).toBeNull();
  });
});
