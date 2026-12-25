import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { choose } from "./connector-list-test-support";
import {
  GITHUB_ACCOUNT_PATHS,
  TEAM,
  TEAM_ROW,
  answerSeat,
  listing,
  mountGithubBoundary,
  rereadList,
  underBoundary,
  accountItem,
  githubItem,
  json,
  listAnswer,
  listed,
  mountGithubReturns,
  newWorld,
  openList,
  posts,
  renderPage,
  servicesReads,
  signedInAs,
  type World,
} from "./environment-connectors-github-test-support";
import {
  GITHUB_PATHS,
  confirmDisconnect,
  githubAccount,
  githubConnectedResult,
} from "./environment-connectors-support";
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";

/** The account as the row shows it once it is connected. */
const CONNECTED = githubAccount(1, {
  accountLogin: "octo-org",
  installationId: "42",
});

/** A person whose GitHub user needs no browser, with one account to connect. */
async function mount() {
  const world = newWorld([]);
  world.signIn = signedInAs("known", "octocat", false);
  const { harness, runtime } = await mountGithubReturns(world, "editor", {});
  harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
    listAnswer([listed("octo-org", {})]),
  );
  return { world, harness, runtime };
}

function answerConnect(
  harness: TeamPageHarness,
  answer: () => EnvironmentTransportAnswer,
): void {
  harness.cloudResponses.set(`POST ${GITHUB_ACCOUNT_PATHS.connect}`, answer);
}

/** The answer gets lost, though the account was connected. */
function loseAnswer(harness: TeamPageHarness, world: World): void {
  answerConnect(harness, () => {
    world.accounts = [CONNECTED];
    return json(500, {});
  });
}

/** Connects the one account of the list that is open. */
async function connectListed(harness: TeamPageHarness): Promise<void> {
  await settled(harness);
  await screen.findByText("octo-org");
  const sent = posts(harness, GITHUB_ACCOUNT_PATHS.connect).length;
  fireEvent.click(screen.getByRole("button", { name: "Connect octo-org" }));
  await waitFor(() =>
    expect(posts(harness, GITHUB_ACCOUNT_PATHS.connect)).toHaveLength(sent + 1),
  );
  await settled(harness);
}

async function ready(harness: TeamPageHarness): Promise<HTMLElement> {
  const github = await githubItem();
  await settled(harness);
  return github;
}

/** A Connect visit of GitHub over `harness`. */
function renderGithubVisit(harness: TeamPageHarness) {
  const onConnected = vi.fn<(key: string | null) => void>();
  const view = render(
    <EnvironmentMcpServersPage
      visit={{
        environmentId: "env-a",
        catalogueId: "github",
        claimStart: () => false,
        onReturn: vi.fn<(connected: boolean) => void>(),
        onConnected,
      }}
    />,
    { wrapper: harness.Wrapper },
  );
  return { onConnected, unmount: view.unmount };
}

/** Presses a visit's Connect, which opens the list. */
async function openListInVisit(harness: TeamPageHarness): Promise<void> {
  const connect = await screen.findByRole("button", { name: "Connect" });
  await settled(harness);
  fireEvent.click(connect);
  await screen.findByRole("dialog", { name: "Choose a GitHub account" });
}

/** A Connect visit of GitHub with its list open. */
async function visit() {
  const mounted = await mount();
  const rendered = renderGithubVisit(mounted.harness);
  await openListInVisit(mounted.harness);
  return { ...mounted, ...rendered };
}

/** The connect route answers as for an account it just connected. */
function acceptConnect(harness: TeamPageHarness, world: World): void {
  answerConnect(harness, () => {
    world.accounts = [CONNECTED];
    return json(200, githubConnectedResult(CONNECTED));
  });
}

describe("a direct Connect in a Connect visit", () => {
  it.each([
    {
      code: "github_owner_required",
      line: "Only an owner can connect it",
      button: "Copy message",
    },
    {
      code: "github_unavailable",
      line: "GitHub didn’t answer",
      button: "Try again with octo-org",
    },
  ])("shows why $code refused it, with $button", async (refusal) => {
    const { harness } = await visit();
    answerConnect(harness, () => json(409, { code: refusal.code }));

    await connectListed(harness);

    expect(await screen.findByText(refusal.line)).toBeTruthy();
    expect(screen.getByRole("button", { name: refusal.button })).toBeTruthy();
  });

  it("tells the visit once when the answer is lost though the account connected", async () => {
    const { world, harness, onConnected } = await visit();
    loseAnswer(harness, world);
    const invalidated = vi.spyOn(harness.queryClient, "invalidateQueries");
    let beforeTold: unknown[] = [];
    onConnected.mockImplementation(() => {
      beforeTold = invalidated.mock.calls.map(([filters]) => filters?.queryKey);
    });

    await connectListed(harness);

    await waitFor(() =>
      expect(onConnected).toHaveBeenCalledExactlyOnceWith(
        CONNECTED.installKey,
        expect.objectContaining({ linkId: CONNECTED.linkId }),
      ),
    );
    await settled(harness);
    expect(onConnected).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(beforeTold).toEqual(
      expect.arrayContaining([
        ["bot-connector-settings"],
        ["auth", "sandbox-grants"],
      ]),
    );
  });
});

describe("a direct Connect in Connectors", () => {
  it("shows no failure after the Disconnect of an account whose answer was lost", async () => {
    const { world, harness } = await mount();
    loseAnswer(harness, world);
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(CONNECTED.linkId)}`,
      () => {
        world.accounts = [];
        return json(200, { status: "disconnected" });
      },
    );
    renderPage(harness);
    await ready(harness);
    await openList();
    await connectListed(harness);
    const github = await githubItem();
    await waitFor(() => accountItem(github, "octo-org"));

    choose(accountItem(github, "octo-org"), "Disconnect from Acme");
    confirmDisconnect();

    await waitFor(() => expect(screen.queryByText("octo-org")).toBeNull());
    await settled(harness);
    expect(screen.queryByText("octo-org")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("tells the one who opened the list when Try again connects", async () => {
    const { world, harness, onConnected } = await visit();
    answerConnect(harness, () => json(409, { code: "broker_unavailable" }));
    await connectListed(harness);
    const again = await screen.findByRole("button", {
      name: "Try again with octo-org",
    });
    expect(onConnected).not.toHaveBeenCalled();
    answerConnect(harness, () => {
      world.accounts = [CONNECTED];
      return json(200, githubConnectedResult(CONNECTED));
    });
    const reads = servicesReads(harness);

    fireEvent.click(again);

    await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
    expect(servicesReads(harness)).toBeGreaterThan(reads);
  });
});

describe("an account that failed before the visit was opened again", () => {
  it.each([
    {
      from: "a Connect visit",
      code: "broker_unavailable",
      button: "Try again with octo-org",
    },
    {
      from: "Connectors",
      code: "broker_unavailable",
      button: "Try again with octo-org",
    },
    {
      from: "a Connect visit",
      code: "github_sign_in_required",
      button: "Sign in",
    },
  ])(
    "tells the present visit once after $button on a failure from $from",
    async ({ from, code, button }) => {
      const { world, harness } = await mount();
      answerConnect(harness, () => json(409, { code }));
      let earlierTold = vi.fn<(key: string | null) => void>();
      if (from === "Connectors") {
        const page = render(<EnvironmentMcpServersPage />, {
          wrapper: harness.Wrapper,
        });
        await ready(harness);
        await openList();
        await connectListed(harness);
        page.unmount();
      } else {
        const earlier = renderGithubVisit(harness);
        await openListInVisit(harness);
        await connectListed(harness);
        earlierTold = earlier.onConnected;
        earlier.unmount();
      }
      const present = renderGithubVisit(harness);
      const again = await screen.findByRole("button", { name: button });
      await settled(harness);
      acceptConnect(harness, world);

      fireEvent.click(again);
      // Sign in shows the list again; Try again sends the Connect itself.
      if (button === "Sign in") await connectListed(harness);

      await waitFor(() => expect(present.onConnected).toHaveBeenCalledOnce());
      await settled(harness);
      expect(present.onConnected).toHaveBeenCalledOnce();
      expect(earlierTold).not.toHaveBeenCalled();
    },
  );
});

describe("the account list when its page or the edit right goes", () => {
  function pageAs(role: "editor" | "viewer") {
    return (
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    );
  }

  it("stays closed when the page comes back", async () => {
    const { harness } = await mount();
    const page = render(pageAs("editor"), { wrapper: harness.Wrapper });
    await ready(harness);
    await openList();
    await settled(harness);

    page.unmount();
    // A view that takes its place in the same commit keeps the list open.
    await act(() => Promise.resolve());
    render(pageAs("editor"), { wrapper: harness.Wrapper });
    await ready(harness);

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays closed when the edit right comes back", async () => {
    const { harness } = await mount();
    const page = render(pageAs("editor"), { wrapper: harness.Wrapper });
    await ready(harness);
    await openList();
    await settled(harness);

    page.rerender(pageAs("viewer"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    page.rerender(pageAs("editor"));
    await ready(harness);

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays open while a renewed sign-in reads the row again", async () => {
    const { harness, runtime } = await mount();
    renderPage(harness);
    await ready(harness);
    await openList();
    await screen.findByText("octo-org");
    const reads = servicesReads(harness);

    await runtime.refreshSession();
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    await settled(harness);

    expect(await screen.findByText("octo-org")).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "Choose a GitHub account" }),
    ).toBeTruthy();
  });

  it("stays open while the role is unknown because the team's list failed to reread", async () => {
    const world = newWorld([]);
    world.signIn = signedInAs("known", "octocat", false);
    const team = listing(TEAM_ROW);
    const harness = mountGithubBoundary(world, team.read);
    answerSeat(harness, "editor");
    await mountConnectorReturns(harness, {});
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
      listAnswer([listed("octo-org", {})]),
    );
    render(underBoundary(TEAM), { wrapper: harness.Wrapper });
    await ready(harness);
    await openList();
    await screen.findByText("octo-org");

    team.state.fails = true;
    await rereadList(harness);
    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    team.state.fails = false;
    await rereadList(harness);
    await settled(harness);

    expect(await screen.findByText("octo-org")).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "Choose a GitHub account" }),
    ).toBeTruthy();
  });
});
