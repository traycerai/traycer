import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import {
  usePayerCredits,
  type CreditsVisit,
} from "@/hooks/sandboxes/use-payer-credits";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { UNRESOLVED_PICK } from "@/lib/settings-environment-pages";
import {
  awaitingSeatPayment,
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  creditsDestination,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "./credits-auth-fixture";
import {
  ACME,
  BETA,
  listCreditsEnvironments,
  pickPersonal,
  pickTeam,
  resetEnvironmentPick,
} from "./credits-environment-fixture";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
const openLink = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLink,
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://traycer.ai/sign-in",
    appStorefront: null,
  }),
}));
const windowScope = vi.hoisted((): { activeHostId: string | null } => ({
  activeHostId: "window-host",
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {},
    useHostScopeFor: () =>
      hostScopeFixture({
        activeHostId: windowScope.activeHostId,
        host: null,
      }),
    usePersonalHostScope: () => hostScopeFixture({}),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({});
  return { useHostOptions: () => options };
});

const BOTH_TEAMS = [
  { teamId: ACME.teamId, slug: "acme", avatarUrl: null },
  { teamId: BETA.teamId, slug: "beta", avatarUrl: null },
];

const alpha = awaitingSeatPayment(teamSubscription(0));
const betaSubscription = {
  ...alpha,
  teamID: BETA.teamId,
  team: { ...alpha.team, id: BETA.teamId, slug: "beta" },
};

function userIn(
  teams: AuthenticatedUser["teamSubscriptions"],
): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [...teams],
  );
}

function teamAnswer(teamId: string, bundleRemaining: number) {
  return {
    status: 200,
    text: JSON.stringify({
      organization: { id: teamId },
      bundleSummary: { bundleRemaining },
      isOrgAdmin: true,
    }),
  };
}

let queryClient: QueryClient;

function mountPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
}

function expectNoAmountOrBillingLink(): void {
  expect(screen.queryByTestId("credits-ready")).toBeNull();
  expect(document.body.textContent).not.toMatch(/\$\d/);
  expect(
    screen.queryByRole("button", { name: /Add credits|View team billing/ }),
  ).toBeNull();
}

beforeEach(() => {
  queryClient = makeCreditsQueryClient();
  creditsAuth.fetchAuthenticatedUser.mockReset();
  creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
    userIn([alpha, betaSubscription]),
  );
  creditsAuth.listCreditOffers.mockReset();
  creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockImplementation((request) => {
    // The sidebar picker asks which computers run Personal.
    if (request.url.includes("/hosts"))
      return Promise.resolve({
        status: 200,
        text: JSON.stringify({ hosts: [] }),
      });
    return Promise.resolve(
      request.url.endsWith("/beta")
        ? teamAnswer(BETA.teamId, 25)
        : teamAnswer(ACME.teamId, 18.25),
    );
  });
  openLink.mockClear();
  windowScope.activeHostId = "window-host";
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME, BETA]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u1", userName: "Ada", email: "ada@example.com" },
      { userId: "u1", username: "ada" },
      BOTH_TEAMS,
    );
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useSettingsScopeStore.setState({ credits: null });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
});

describe("Billing shows the account the Environment picker picked", () => {
  it("says a Local computer uses the personal account, over the personal figure", async () => {
    useSettingsEnvironmentPickStore.getState().setPick({
      kind: "local",
      hostId: "host-9",
      hostName: "studio",
    });
    mountPanel();

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(screen.getByTestId("credits-local-account").textContent).toBe(
      "studio uses your personal account.",
    );
  });

  it("says nothing of a computer on the Personal pick", async () => {
    mountPanel();

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(screen.queryByTestId("credits-local-account")).toBeNull();
  });

  it("waits, with no amount and no credits read, while the picker has no answer", () => {
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
    });
    mountPanel();

    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expectNoAmountOrBillingLink();
    expect(creditsAuth.fetchAuthenticatedUser).not.toHaveBeenCalled();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
  });

  it("says Personal's host list failed instead of waiting for good, and shows the amount after Retry", async () => {
    windowScope.activeHostId = null;
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
    });
    const hostList = { status: 503, text: "" };
    const answerTeam = creditsAuth.teamTransport.getMockImplementation();
    creditsAuth.teamTransport.mockImplementation((request) =>
      request.url.includes("/hosts") || answerTeam === undefined
        ? Promise.resolve({ ...hostList })
        : answerTeam(request),
    );
    render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentPickUpkeep />
        <CreditsSettingsPanel />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(screen.queryByTestId("environment-source-loading")).toBeNull();
    expectNoAmountOrBillingLink();

    hostList.status = 200;
    hostList.text = JSON.stringify({ hosts: [] });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
  });

  it("says there is no access to a picked team it never read the name of", async () => {
    listCreditsEnvironments(creditsAuth, [BETA]);
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("credits-error");
    expect(problem.textContent).toBe(
      "You don't have access to this team.Retry",
    );
    expectNoAmountOrBillingLink();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("says this team's credits can't be read when the environment list fails, and reads it again on Retry", async () => {
    creditsAuth.listEnvironments.mockResolvedValueOnce({
      kind: "unavailable",
    });
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("credits-error");
    expect(problem.textContent).toContain("Couldn't read this team's credits.");
    expectNoAmountOrBillingLink();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
  });

  it("names the team whose credits read failed, and never shows Personal's figure", async () => {
    creditsAuth.teamTransport.mockResolvedValue({ status: 503, text: "" });
    pickTeam(ACME);
    mountPanel();

    const problem = await screen.findByTestId("credits-error");
    expect(problem.textContent).toContain("Couldn't read acme's credits.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expectNoAmountOrBillingLink();
  });

  it("follows the picker between Personal and two teams without touching the account context", async () => {
    // The account context names a third account the whole time.
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: BETA.teamId },
    });
    const accountContext = useAccountContextStore.getState().accountContext;
    pickTeam(ACME);
    mountPanel();

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    act(() => pickPersonal());
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    act(() => pickTeam(BETA));
    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    act(() => pickTeam(ACME));
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
    expect(useAccountContextStore.getState().accountContext).toBe(
      accountContext,
    );
  });

  it("shows only the last picked team when the first team's answer arrives last", async () => {
    const acmeAnswer = Promise.withResolvers<{
      status: number;
      text: string;
    }>();
    const betaAnswer = Promise.withResolvers<{
      status: number;
      text: string;
    }>();
    creditsAuth.teamTransport.mockImplementation((request) =>
      request.url.endsWith("/beta") ? betaAnswer.promise : acmeAnswer.promise,
    );
    pickTeam(ACME);
    mountPanel();
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );

    act(() => pickTeam(BETA));
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      betaAnswer.resolve(teamAnswer(BETA.teamId, 25));
      await betaAnswer.promise;
    });
    expect(await screen.findByText("beta · $25.00 left")).toBeTruthy();
    await act(async () => {
      acmeAnswer.resolve(teamAnswer(ACME.teamId, 90));
      await acmeAnswer.promise;
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getByText("beta · $25.00 left")).toBeTruthy();
    expect(screen.queryByText(/acme ·/)).toBeNull();
  });

  it("names a team the person is removed from while the page is open, and recovers on Retry once access returns", async () => {
    pickTeam(ACME);
    mountPanel();
    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();

    creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
      userIn([betaSubscription]),
    );
    listCreditsEnvironments(creditsAuth, [BETA]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(await screen.findByText("You're no longer in acme.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expectNoAmountOrBillingLink();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });

    creditsAuth.fetchAuthenticatedUser.mockResolvedValue(
      userIn([alpha, betaSubscription]),
    );
    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("acme · $18.25 left")).toBeTruthy();
  });
});

const SIDEBAR_SCOPE = hostScopeFixture({
  activeHostId: "window-host",
  host: null,
});

/** The page beside the sidebar's Environment picker, as Settings draws them. */
function mountPickerAndPanel(): void {
  render(
    <QueryClientProvider client={queryClient}>
      <EnvironmentSidebarGroupTop
        label="Environment"
        globalScope={SIDEBAR_SCOPE}
        mode={{
          kind: "modal",
          activeSection: "credits",
          onSelect: () => undefined,
        }}
        variant="rail"
      />
      <CreditsSettingsPanel />
    </QueryClientProvider>,
  );
}

/** What `openBillingPage` writes with Settings already open. */
function askFor(
  payer: { type: "PERSONAL" } | { type: "TEAM"; teamId: string },
  visit: CreditsVisit | null,
): void {
  act(() =>
    useSettingsScopeStore.setState({
      credits: creditsDestination(payer, visit),
    }),
  );
}

const askAcme = (): void => askFor({ type: "TEAM", teamId: ACME.teamId }, null);

function pickerName(): string {
  const subtitle = screen.getByText(/^(Team|Individual)$/);
  return subtitle.previousElementSibling?.textContent ?? "";
}

/** The picker, the page and the billing link all name one account. */
async function expectAllShow(
  name: string,
  figure: string,
  link: string,
): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("credits-remaining").textContent).toBe(figure),
  );
  expect(pickerName()).toBe(name);
  openLink.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
  expect(openLink).toHaveBeenCalledWith(
    link,
    "account",
    expect.objectContaining({ type: "click" }),
  );
}

const showsPersonal = () =>
  expectAllShow(
    "Personal",
    "Personal · $70.00 left",
    "https://traycer.ai/billing?from=app",
  );
const showsAcme = () =>
  expectAllShow(
    "acme",
    "acme · $18.25 left",
    "https://traycer.ai/team/acme/billing?from=app",
  );
const showsBeta = () =>
  expectAllShow(
    "beta",
    "beta · $25.00 left",
    "https://traycer.ai/team/beta/billing?from=app",
  );

async function expectProblem(line: string): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("credits-error").textContent).toContain(line),
  );
  expectNoAmountOrBillingLink();
}

/** The environment list's next read waits until the case answers it. */
async function holdList(teams: readonly (typeof ACME)[]) {
  listCreditsEnvironments(creditsAuth, teams);
  const answer = await creditsAuth.listEnvironments();
  const held = Promise.withResolvers<typeof answer>();
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.listEnvironments.mockReturnValue(held.promise);
  return {
    answer: () =>
      act(async () => {
        held.resolve(answer);
        await held.promise;
      }),
  };
}

/** From here on, only the environment list holds the page back. */
async function acmeCreditsAreRead(): Promise<void> {
  await waitFor(() =>
    expect(
      queryClient
        .getQueriesData({ queryKey: ["auth", "payer-credits"] })
        .map(([, figure]) => figure),
    ).toContainEqual(expect.objectContaining({ name: "acme" })),
  );
}

const ACME_UNREAD = "Couldn't read acme's credits.";

describe("Billing opened for a team, beside the real Environment picker", () => {
  it("waits on a loading list, then the picker, page and link all show the team", async () => {
    const list = await holdList([ACME, BETA]);
    mountPickerAndPanel();
    askAcme();
    await acmeCreditsAreRead();

    expect(screen.getByTestId("credits-loading")).toBeTruthy();
    expectNoAmountOrBillingLink();
    expect(pickerName()).toBe("Personal");

    await list.answer();
    await showsAcme();
  });

  it("says a failed list, keeps the picker, and shows the team after Retry", async () => {
    creditsAuth.listEnvironments.mockResolvedValue({ kind: "unavailable" });
    mountPickerAndPanel();
    askAcme();

    await expectProblem(ACME_UNREAD);
    expect(pickerName()).toBe("Personal");

    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await showsAcme();
  });

  it("says a team in the roster that the list answers without could not be read", async () => {
    listCreditsEnvironments(creditsAuth, [BETA]);
    mountPickerAndPanel();
    askAcme();

    await expectProblem(ACME_UNREAD);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(pickerName()).toBe("Personal");
  });

  it("says there is no access to a team in neither the list nor the roster", async () => {
    mountPickerAndPanel();
    askFor({ type: "TEAM", teamId: "team-9" }, null);

    await expectProblem("You don't have access to the requested team.");
    expect(pickerName()).toBe("Personal");
  });

  it("keeps a team picked by hand while the asked team's list is loading", async () => {
    const list = await holdList([ACME, BETA]);
    mountPickerAndPanel();
    askAcme();
    await acmeCreditsAreRead();
    expect(screen.getByTestId("credits-loading")).toBeTruthy();

    act(() => pickTeam(BETA));
    await list.answer();

    await showsBeta();
  });

  it("keeps a team picked by hand after the asked team's list failed", async () => {
    creditsAuth.listEnvironments.mockResolvedValue({ kind: "unavailable" });
    mountPickerAndPanel();
    askAcme();
    await expectProblem(ACME_UNREAD);

    act(() => pickTeam(BETA));
    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    await showsBeta();
  });

  it("keeps a team picked by hand after the list answered without the asked team", async () => {
    listCreditsEnvironments(creditsAuth, [BETA]);
    mountPickerAndPanel();
    askAcme();
    await expectProblem(ACME_UNREAD);

    act(() => pickTeam(BETA));
    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    await act(() => queryClient.invalidateQueries());

    await showsBeta();
  });

  it("shows no amount for a picked team a fresh list drops while the roster names it", async () => {
    pickTeam(ACME);
    mountPickerAndPanel();
    await showsAcme();

    listCreditsEnvironments(creditsAuth, [BETA]);
    await act(() => queryClient.invalidateQueries());

    await expectProblem(ACME_UNREAD);
  });

  it("shows Personal's amount by address without waiting for the list", async () => {
    await holdList([ACME, BETA]);
    pickTeam(BETA);
    mountPickerAndPanel();
    askFor({ type: "PERSONAL" }, null);

    await showsPersonal();
  });

  it("goes on with the opener's read once the picker has moved", async () => {
    let visit: CreditsVisit | null = null;
    function Opener() {
      const credits = usePayerCredits(
        { type: "TEAM", teamId: ACME.teamId },
        null,
      );
      visit = credits.visit;
      return <p>{credits.figure?.name}</p>;
    }
    const opener = render(
      <QueryClientProvider client={queryClient}>
        <Opener />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("acme")).toBeTruthy();
    opener.unmount();
    const teamReads = () =>
      creditsAuth.teamTransport.mock.calls.filter(([request]) =>
        request.url.endsWith("/acme"),
      ).length;
    expect(teamReads()).toBe(1);
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);

    pickTeam(BETA);
    mountPickerAndPanel();
    askFor({ type: "TEAM", teamId: ACME.teamId }, visit);
    await showsAcme();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(teamReads()).toBe(1);
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
  });

  describe("with a list read before the page was asked for", () => {
    async function mountOnOldList(): Promise<void> {
      listCreditsEnvironments(creditsAuth, [BETA]);
      mountPickerAndPanel();
      await showsPersonal();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    }

    it("reads the list once more before saying anything is wrong", async () => {
      await mountOnOldList();
      const list = await holdList([ACME, BETA]);
      askAcme();

      await waitFor(() =>
        expect(creditsAuth.listEnvironments).toHaveBeenCalledTimes(1),
      );
      expect(screen.getByTestId("credits-loading")).toBeTruthy();
      expect(screen.queryByTestId("credits-error")).toBeNull();

      await list.answer();
      await showsAcme();
    });

    it("reads again when the first list is built from an older directory", async () => {
      listCreditsEnvironments(creditsAuth, [BETA]);
      function PersonalReader() {
        const { data } = useEnvironmentListQuery("personal");
        return <p>{data?.environments.length} read for Personal</p>;
      }
      const reader = render(
        <QueryClientProvider client={queryClient}>
          <PersonalReader />
        </QueryClientProvider>,
      );
      expect(await screen.findByText("1 read for Personal")).toBeTruthy();
      reader.unmount();

      listCreditsEnvironments(creditsAuth, [ACME, BETA]);
      mountPickerAndPanel();
      askAcme();

      await showsAcme();
    });

    it("says the error after a second answer without the team, with no third read", async () => {
      await mountOnOldList();
      creditsAuth.listEnvironments.mockClear();
      askAcme();

      await expectProblem(ACME_UNREAD);
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(creditsAuth.listEnvironments).toHaveBeenCalledTimes(1);
    });
  });
});
