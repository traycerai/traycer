import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { connectorRequestEndedRow } from "@/components/notifications/__tests__/connector-request-ended-row";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { rereadEndedGithubRequests } from "@/hooks/environment/github-reread";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  choose,
  isTile,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  accountItem,
  githubItem,
  json,
  mountGithub,
  newWorld,
  renderPage,
  renderVisit,
  requestsTo,
  servicesReads,
  WAITING_ACCOUNT,
  type World,
} from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_PATHS,
  githubAccount,
  managedGithubServer,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  answerWith,
  settled,
} from "./environment-connectors-plain-row-support";
import { openForm, paste } from "./custom-connector-form-test-support";
import { declaredServer } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const SERVICES = `GET ${CONNECTOR_SERVICES_PATH}`;
const UNREAD = "Couldn't read Acme's connectors.";
const UNLOADED = "Couldn't load GitHub accounts. Try again.";
const WAITING_WORDS = "Waiting for a GitHub owner";
const CONNECTED_LINE = /^Connected · 3 repositories/u;
const DECLINED = githubAccount(1, {
  status: "awaiting_approval",
  reason: "declined",
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Moves the clock and lets every read it started answer. */
async function pass(harness: TeamPageHarness, ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settled(harness);
}

/** The page over `world`, once its reads have answered. */
async function mountPage(world: World) {
  const harness = mountGithub(world, "editor", [], []);
  renderPage(harness);
  const github = await githubItem();
  await settled(harness);
  return { harness, github };
}

function toolsReads(harness: TeamPageHarness): number {
  return requestsTo(harness, "GET", MCP_SERVERS_PATH).length;
}

/** The lines under GitHub's own row, one for each account. */
function linesUnder(github: HTMLElement): HTMLElement[] {
  return within(github).queryAllByRole("listitem");
}

function lineSays(line: HTMLElement): string {
  return within(line).getByRole("status").textContent;
}

/** A page where the account stands as `before`, and an owner's approval. */
async function mountApprovable(before: GithubConnectorAccount) {
  const connected = githubAccount(1, {});
  const managed = managedGithubServer(connected);
  const world = newWorld([before]);
  const declared: EnvironmentMcpServerDeclaration[] = [];
  const harness = mountGithub(world, "editor", declared, []);
  renderPage(harness);
  const github = await githubItem();
  await settled(harness);
  const approve = () => {
    world.accounts = [connected];
    world.servers = [managed];
    declared.push(
      declaredServer({
        serverId: managed.id,
        name: managed.managedGithub.nativeKey,
      }),
    );
  };
  return { harness, github, approve };
}

/** The feed's notice that a request in `environmentId` ended. */
function notice(harness: TeamPageHarness, environmentId: string): void {
  act(() => {
    rereadEndedGithubRequests(harness.queryClient, TEAM_TEST_VIEWER, [
      connectorRequestEndedRow(environmentId, "Acme"),
    ]);
  });
}

async function expectApproved(github: HTMLElement): Promise<void> {
  const lines = linesUnder(github);
  expect(lines).toHaveLength(1);
  expect(lineSays(lines[0])).toMatch(CONNECTED_LINE);
  expect(standingOf(github)).toBe("Connected");
  expect(within(github).queryByText(WAITING_WORDS)).toBeNull();
  await waitForOffer(() =>
    expect(offeredBy(accountItem(github, "octo-1"))).toContain("Agents"),
  );
}

describe("an open page and a GitHub owner's answer", () => {
  it("shows the approval within a minute, with nobody pressing anything", async () => {
    const { harness, github, approve } = await mountApprovable(WAITING_ACCOUNT);
    const services = servicesReads(harness);
    approve();

    await pass(harness, 50_000);
    expect(servicesReads(harness)).toBe(services);
    expect(lineSays(accountItem(github, "octo-1"))).toBe(WAITING_WORDS);
    await pass(harness, 10_000);

    expect(servicesReads(harness)).toBe(services + 1);
    await expectApproved(github);
  });

  it("shows the approval at once when the notice of its environment arrives", async () => {
    const { harness, github, approve } = await mountApprovable(WAITING_ACCOUNT);
    const services = servicesReads(harness);
    const tools = toolsReads(harness);
    approve();

    notice(harness, "env-b");
    await pass(harness, 0);
    expect(servicesReads(harness)).toBe(services);
    expect(toolsReads(harness)).toBe(tools);

    const answer = holdServices(harness);
    notice(harness, "env-a");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(servicesReads(harness)).toBe(services + 1);
    // The answer can add an account's tools, so they are read after it.
    expect(toolsReads(harness)).toBe(tools);
    await answer();

    expect(toolsReads(harness)).toBeGreaterThan(tools);
    await expectApproved(github);
  });

  it("shows the approval of a request the page never saw waiting", async () => {
    const { harness, github, approve } = await mountApprovable(DECLINED);
    approve();

    notice(harness, "env-a");
    await pass(harness, 0);

    await expectApproved(github);
  });

  it("reads the tools on an approval that follows a Stop waiting that failed", async () => {
    const { harness, github, approve } = await mountApprovable(WAITING_ACCOUNT);
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(WAITING_ACCOUNT.linkId)}`,
      () => json(500, {}),
    );
    choose(accountItem(github, "octo-1"), "Stop waiting");
    await pass(harness, 2_000);
    expect(lineSays(accountItem(github, "octo-1"))).toBe(WAITING_WORDS);
    approve();

    await pass(harness, 60_000);

    await expectApproved(github);
  });

  it("keeps the approval it showed when the notice's own read fails", async () => {
    const { harness, github, approve } = await mountApprovable(WAITING_ACCOUNT);
    approve();
    await pass(harness, 60_000);
    await expectApproved(github);
    const before = servicesReads(harness);
    answerWith(harness, SERVICES, json(500, {}));

    notice(harness, "env-a");
    await pass(harness, 2_000);

    expect(servicesReads(harness)).toBe(before + 2);
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(screen.queryByText(UNLOADED)).toBeNull();
    await expectApproved(github);
  });
});

describe("accounts and tools read at different times", () => {
  /** A waiting account as the older read knows it, and the newer tools. */
  const waiting = { ...WAITING_ACCOUNT, toolsServerId: null };
  const managed = managedGithubServer(githubAccount(1, {}));

  it("keeps one line, with its status, for an account whose tools came first", async () => {
    const world = newWorld([waiting]);
    world.servers = [managed];

    const { harness, github } = await mountPage(world);

    expect(toolsReads(harness)).toBeGreaterThan(0);
    const lines = linesUnder(github);
    expect(lines).toHaveLength(1);
    expect(lineSays(lines[0])).toBe(WAITING_WORDS);
  });

  it("offers GitHub as a service to add, with no line, for tools of no account", async () => {
    const world = newWorld([]);
    world.servers = [managed];
    const { github } = await mountPage(world);

    expect(isTile(github)).toBe(true);
    expect(offeredBy(github)).toEqual(["Connect"]);
    expect(linesUnder(github)).toEqual([]);

    await openForm();
    paste("https://api.githubcopilot.com/mcp/");
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Use GitHub",
      }),
    ).toBeTruthy();
  });

  it("has one line, connected, for an account whose tools aren't listed yet", async () => {
    const world = newWorld([githubAccount(1, {})]);

    const { github } = await mountPage(world);

    const lines = linesUnder(github);
    expect(lines).toHaveLength(1);
    expect(lineSays(lines[0])).toMatch(CONNECTED_LINE);
  });
});

describe("a repeated read that fails", () => {
  const refused: EnvironmentTransportAnswer = json(403, {
    code: "environment_action_forbidden",
  });

  it("keeps every line, and shows the next minute's answer", async () => {
    const world = newWorld([WAITING_ACCOUNT, githubAccount(2, {})]);
    const { harness, github } = await mountPage(world);
    const before = servicesReads(harness);
    const restore = answerWith(harness, SERVICES, json(500, {}));

    await pass(harness, 60_000);
    await pass(harness, 2_000);

    expect(servicesReads(harness)).toBe(before + 2);
    expect(linesUnder(github)).toHaveLength(2);
    expect(lineSays(accountItem(github, "octo-1"))).toBe(WAITING_WORDS);
    expect(screen.queryByText(UNREAD)).toBeNull();

    restore();
    world.accounts = [githubAccount(1, {}), githubAccount(2, {})];
    await pass(harness, 60_000);

    expect(lineSays(accountItem(github, "octo-1"))).toMatch(CONNECTED_LINE);
  });

  it("takes the accounts off when it is refused access", async () => {
    const { harness } = await mountPage(newWorld([WAITING_ACCOUNT]));
    const before = servicesReads(harness);
    answerWith(harness, SERVICES, refused);

    await pass(harness, 60_000);

    expect(servicesReads(harness)).toBe(before + 1);
    expect(screen.queryByText("octo-1")).toBeNull();
  });

  it("still shows the failure of a read that was asked for", async () => {
    const { harness, github } = await mountPage(newWorld([WAITING_ACCOUNT]));
    const before = servicesReads(harness);
    answerWith(harness, SERVICES, json(500, {}));

    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: connectorServicesScopeKey("env-a", TEAM_TEST_VIEWER),
      });
    });
    await pass(harness, 2_000);

    expect(servicesReads(harness)).toBe(before + 2);
    expect(within(github).getByText(UNLOADED)).toBeTruthy();
    expect(linesUnder(github)).toEqual([]);
  });
});

/** The usage read of the account's GitHub, with one bot until told otherwise. */
class OneGithubBot implements BotConnectorSettingsClient {
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  hasBot = true;
  /** Holds each usage read until it settles. */
  gate: Promise<void> = Promise.resolve();

  constructor(private readonly account: GithubConnectorAccount) {}

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list") return { kind: "not_found" };
    await this.gate;
    const bot = {
      taskId: "github-task",
      botOwnerKey: "github-owner",
      botChatId: "github-chat",
      title: "Review bot",
    };
    return {
      kind: "ok",
      answer: {
        op: "usage.list",
        usage: {
          environmentId: "env-a",
          installs: [
            {
              provider: "github",
              installKey: this.account.installKey ?? "",
              ownershipGeneration: this.account.ownershipGeneration,
              complete: true,
              total: this.hasBot ? 1 : 0,
              bots: this.hasBot ? [bot] : [],
            },
          ],
        },
      },
    };
  }
}

interface BotList {
  readonly harness: TeamPageHarness;
  readonly world: World;
  readonly connected: GithubConnectorAccount;
  readonly usage: OneGithubBot;
  readonly github: HTMLElement;
}

/** GitHub's row with its bot listed, beside a request that goes on. */
async function mountBotList(): Promise<BotList> {
  const connected = githubAccount(2, {});
  const world = newWorld([WAITING_ACCOUNT, connected]);
  const usage = new OneGithubBot(connected);
  const harness = mountGithub(world, "editor", [], []);
  render(
    <BotConnectorSettingsClientContext value={usage}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  const github = await githubItem();
  await settled(harness);
  fireEvent.click(within(github).getByRole("button", { name: "1 bot" }));
  expect(screen.getByText("Review bot")).toBeTruthy();
  return { harness, world, connected, usage, github };
}

/** Holds the next services read until the returned answer lets it go. */
function holdServices(harness: TeamPageHarness): () => Promise<void> {
  const served = harness.cloudResponses.get(SERVICES);
  if (served === undefined) throw new Error("The services aren't served.");
  const held = Promise.withResolvers<void>();
  harness.cloudResponses.set(SERVICES, async (request) => {
    await held.promise;
    return served(request);
  });
  return async () => {
    harness.cloudResponses.set(SERVICES, served);
    act(() => held.resolve());
    await settled(harness);
  };
}

describe("while a repeated read is under way", () => {
  it("leaves the open list of bots under GitHub's row", async () => {
    const { harness } = await mountBotList();
    const before = servicesReads(harness);
    const answer = holdServices(harness);

    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(servicesReads(harness)).toBe(before + 1);
    expect(screen.getByText("Review bot")).toBeTruthy();
    await answer();
    expect(screen.getByText("Review bot")).toBeTruthy();
  });

  it("keeps a Connect view's row and its button", async () => {
    const harness = mountGithub(newWorld([WAITING_ACCOUNT]), "editor", [], []);
    renderVisit(harness);
    const connect = await screen.findByRole("button", { name: "Connect" });
    await settled(harness);
    const before = servicesReads(harness);
    const answer = holdServices(harness);

    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(servicesReads(harness)).toBe(before + 1);
    expect(screen.getByRole("button", { name: "Connect" })).toBe(connect);
    expect(connect).toHaveProperty("disabled", false);
    expect(screen.getByText("octo-1", { exact: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    await answer();
  });
});

describe("an open list of bots while its usage is read again", () => {
  it.each([
    {
      news: "the request ends",
      arrive: async ({ world, connected }: BotList) => {
        world.accounts = [githubAccount(1, {}), connected];
        await act(() => vi.advanceTimersByTimeAsync(60_000));
      },
    },
    {
      news: "a notice for another environment comes",
      arrive: async ({ harness }: BotList) => {
        notice(harness, "env-b");
        await act(() => vi.advanceTimersByTimeAsync(0));
      },
    },
  ])(
    "comes back when $news, and closes once no bot is left",
    async ({ arrive }) => {
      const list = await mountBotList();
      const { harness, usage, github } = list;
      const held = Promise.withResolvers<void>();
      usage.gate = held.promise;

      await arrive(list);
      // The list can't be shown while its bots are being read.
      expect(screen.queryByText("Review bot")).toBeNull();
      held.resolve();
      await settled(harness);
      expect(screen.getByText("Review bot")).toBeTruthy();

      usage.hasBot = false;
      notice(harness, "env-b");
      await pass(harness, 0);
      expect(screen.queryByText("Review bot")).toBeNull();
      usage.hasBot = true;
      notice(harness, "env-b");
      await pass(harness, 0);

      expect(screen.queryByText("Review bot")).toBeNull();
      expect(
        within(github)
          .getByRole("button", { name: "1 bot" })
          .getAttribute("aria-expanded"),
      ).toBe("false");
    },
  );
});

describe("when the page reads again by itself", () => {
  it.each([
    { state: "connected", account: githubAccount(1, {}) },
    { state: "declined", account: DECLINED },
    {
      state: "installed_not_connected",
      account: githubAccount(1, {
        status: "awaiting_approval",
        reason: "installed_not_connected",
      }),
    },
  ])("doesn't, where nothing waits: $state", async ({ account }) => {
    const { harness } = await mountPage(newWorld([account]));
    const before = servicesReads(harness);

    await pass(harness, 180_000);
    fireEvent.focus(window);
    await pass(harness, 0);

    expect(servicesReads(harness)).toBe(before);
  });

  it.each([
    {
      moment: "the window gets focus",
      come: () => fireEvent.focus(window),
    },
    {
      moment: "the page is shown again",
      come: () =>
        fireEvent(document, new Event("visibilitychange", { bubbles: true })),
    },
  ])("does when $moment while a request goes on", async ({ come }) => {
    const { harness } = await mountPage(newWorld([WAITING_ACCOUNT]));
    const before = servicesReads(harness);

    come();
    await pass(harness, 0);

    expect(servicesReads(harness)).toBe(before + 1);
  });
});
