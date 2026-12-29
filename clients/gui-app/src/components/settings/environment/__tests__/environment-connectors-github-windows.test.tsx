import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  GithubConnectorAccount,
  GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { authnMcpServerItemValueSchema } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { environmentConfigurationItemPutRequestSchema } from "@traycer/protocol/host/environment/configuration-contracts";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  choose,
  menuOf,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";
import {
  GITHUB_ACCOUNT_PATHS,
  accountItem,
  githubItem,
  json,
  mountGithub,
  mountGithubReturns,
  newWorld,
  posts,
  pressConnect,
  renderPage,
  requestsTo,
  servicesReads,
  signedInAs,
  type World,
} from "./environment-connectors-github-test-support";
import {
  GITHUB_SELECTION_VERSION,
  githubAccount,
  managedGithubServer,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import { openConnectorAuthorization } from "./environment-mcp-servers-test-support";
import { declaredServer } from "./mcp-skills-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

/** The page over `world`, once its reads have answered. */
async function mountRow(world: World) {
  const harness = mountGithub(world, "editor", [], []);
  renderPage(harness);
  const github = await githubItem();
  await settled(harness);
  return { harness, github };
}

async function pressTwiceAtOnce(button: HTMLElement): Promise<void> {
  await withHeldConnectorNotifications(async () => {
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      await Promise.resolve();
    });
  });
}

describe("an account's repositories window", () => {
  const NAMES = Array.from({ length: 12 }, (_, index) => `repo-${index + 1}`);
  const PATH = GITHUB_ACCOUNT_PATHS.repositories("42");

  async function openRepositories(
    overrides: Partial<GithubConnectorAccount>,
    words: string,
    answer: () => EnvironmentTransportAnswer,
  ) {
    const account = githubAccount(1, { installationId: "42", ...overrides });
    const world = newWorld([account]);
    world.signIn = signedInAs("linked", "octocat", false);
    const { harness, github } = await mountRow(world);
    harness.cloudResponses.set(`GET ${PATH}`, answer);
    expect(requestsTo(harness, "GET", PATH)).toEqual([]);
    fireEvent.click(
      within(accountItem(github, "octo-1")).getByRole("button", {
        name: words,
      }),
    );
    const window = await screen.findByRole("dialog", {
      name: "octo-1 repositories",
    });
    return { harness, window, account };
  }

  function names(more: boolean): () => EnvironmentTransportAnswer {
    return () =>
      json(200, {
        names: NAMES,
        more,
        manageUrl: null,
        alsoIn: ["Staging"],
      });
  }

  it("names them all and changes them at GitHub, saying which other environments that changes", async () => {
    const { harness, window, account } = await openRepositories(
      {},
      "3 repositories",
      names(false),
    );

    await within(window).findByText("repo-12");
    expect(within(window).getAllByRole("listitem")).toHaveLength(12);
    expect(requestsTo(harness, "GET", PATH)).toHaveLength(1);
    const change = within(window).getByRole("button", {
      name: /^Change repositories/u,
    });
    expect(change.textContent).toBe("Change repositoriesAlso changes Staging");

    fireEvent.click(change);

    expect(openConnectorAuthorization).toHaveBeenCalledExactlyOnceWith(
      account.manageUrl,
      "account",
      null,
    );
  });

  it("says nothing of the names left out when nobody counted them", async () => {
    const { window } = await openRepositories(
      { repositoryCount: null, viewerRepositoryCount: 12 },
      "12 repositories",
      names(true),
    );

    await within(window).findByText("repo-12");

    expect(within(window).getAllByRole("listitem")).toHaveLength(12);
    expect(window.textContent).not.toContain("more");
  });

  it("closes when the GitHub sign-in ends, and stays closed when it works again", async () => {
    const world = newWorld([githubAccount(1, { installationId: "42" })]);
    world.signIn = signedInAs("linked", "octocat", false);
    const { harness, github } = await mountRow(world);
    harness.cloudResponses.set(`GET ${PATH}`, names(false));
    const count = () =>
      within(accountItem(github, "octo-1")).queryByRole("button", {
        name: "3 repositories",
      });
    fireEvent.click(
      within(accountItem(github, "octo-1")).getByRole("button", {
        name: "3 repositories",
      }),
    );
    await screen.findByRole("dialog", { name: "octo-1 repositories" });

    world.signIn = signedInAs("ended", "octocat", false);
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    world.signIn = signedInAs("linked", "octocat", false);
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() => expect(count()).not.toBeNull());

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says GitHub didn't answer, and reads again from Try again", async () => {
    const { harness, window } = await openRepositories(
      {},
      "3 repositories",
      () => json(500, {}),
    );
    await within(window).findByText("GitHub didn’t answer");
    harness.cloudResponses.set(`GET ${PATH}`, names(false));

    fireEvent.click(within(window).getByRole("button", { name: "Try again" }));

    expect(await within(window).findByText("repo-1")).toBeTruthy();
  });
});

describe("the agents that can use an account", () => {
  const CODEX = providerIdToGuiHarnessId("codex");
  const CLAUDE = providerIdToGuiHarnessId("claude-code");

  async function openAgents(offFor: readonly string[]) {
    const account = githubAccount(1, {});
    const managed = managedGithubServer(account);
    const world = newWorld([account]);
    world.servers = [managed];
    world.providers = ["codex", "claude-code"];
    const declared = declaredServer({
      serverId: managed.id,
      name: managed.managedGithub.nativeKey,
    });
    // The saved item shows on the next read, as authn's list would.
    const listedServers = [
      offFor.length === 0 || declared.item === null
        ? declared
        : { ...declared, item: { ...declared.item, offFor: [...offFor] } },
    ];
    const harness = mountGithub(world, "editor", listedServers, []);
    renderPage(harness);
    const github = await githubItem();
    await waitForOffer(() =>
      expect(offeredBy(accountItem(github, "octo-1"))).toContain("Agents"),
    );
    choose(accountItem(github, "octo-1"), "Agents");
    const dialog = screen.getByRole("dialog", {
      name: "Agents that can use octo-1",
    });
    const puts = () =>
      harness.paramsOf("environment.configuration.items.put").map((params) => {
        const put = environmentConfigurationItemPutRequestSchema.parse(params);
        const value = authnMcpServerItemValueSchema.parse(put.value);
        return { key: put.key, offFor: value.offFor ?? [], put, value };
      });
    /** Lets the held write answer, and shows what it saved on the next read. */
    const save = () => {
      const held = Promise.withResolvers<void>();
      world.holdPut = held.promise;
      return async () => {
        const last = puts().at(-1);
        if (last === undefined) throw new Error("Nothing was written.");
        listedServers[0] = {
          ...declared,
          item: {
            key: last.key,
            revision: 5,
            toolToggles: last.value.toolToggles,
            offFor: last.offFor,
          },
        };
        held.resolve();
        await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
        await settled(harness);
      };
    };
    return { harness, world, github, dialog, puts, save };
  }

  const agent = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole("switch", { name });

  it("switches them all at once, or one at a time, and goes back to all of them", async () => {
    const { dialog, puts, save } = await openAgents([]);
    expect(agent(dialog, "All agents")).toHaveProperty("ariaChecked", "true");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Choose agents" }),
    );
    expect(puts()).toEqual([]);
    const codex = () => agent(dialog, providerDisplayName("codex"));
    const claude = () => agent(dialog, providerDisplayName("claude-code"));
    const first = save();
    await pressTwiceAtOnce(codex());

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].offFor).toEqual([CODEX]);
    // One switch at a time: the other waits for the write.
    expect(claude()).toHaveProperty("disabled", true);
    await first();
    await waitFor(() => expect(claude()).toHaveProperty("disabled", false));
    expect(codex()).toHaveProperty("ariaChecked", "false");

    const second = save();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Use for all agents" }),
    );
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1].offFor).toEqual([]);
    await second();
    expect(agent(dialog, "All agents")).toHaveProperty("ariaChecked", "true");
  });

  it("turns every agent off from All agents", async () => {
    const { dialog, puts } = await openAgents([]);

    fireEvent.click(agent(dialog, "All agents"));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect([...puts()[0].offFor].sort()).toEqual([CLAUDE, CODEX].sort());
  });

  it("closes when the account's tools leave the list, and stays closed when they come back", async () => {
    const { harness, world, github } = await openAgents([]);
    const tools = world.servers;
    const offered = () => offeredBy(accountItem(github, "octo-1"));

    world.servers = [];
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    world.servers = tools;
    await act(() => harness.queryClient.invalidateQueries());
    await waitForOffer(() => expect(offered()).toContain("Agents"));

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /** The write is refused: the person may no longer change these settings. */
  function refuseWrites(harness: TeamPageHarness): void {
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/mcp_server",
      () => json(403, {}),
    );
  }
  const REFUSED = "You no longer have access to change these settings.";

  it("says a refused switch inside the window", async () => {
    const { harness, dialog } = await openAgents([]);
    refuseWrites(harness);

    fireEvent.click(agent(dialog, "All agents"));

    expect(await within(dialog).findByText(REFUSED)).toBeTruthy();
  });

  it("keeps the single switches after a refused Use for all agents", async () => {
    const { harness, dialog } = await openAgents([CODEX]);
    refuseWrites(harness);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Use for all agents" }),
    );

    expect(await within(dialog).findByText(REFUSED)).toBeTruthy();
    expect(agent(dialog, providerDisplayName("codex"))).toHaveProperty(
      "ariaChecked",
      "false",
    );
    expect(
      within(dialog).queryByRole("switch", { name: "All agents" }),
    ).toBeNull();
  });
});

describe("the person's GitHub user on GitHub's row", () => {
  const account = githubAccount(1, {});
  const LOSS = {
    login: "octocat",
    accounts: ["octo-1"],
    partial: [{ accountLogin: "octo-2", lost: 1, total: 3 }],
    requests: ["octo-3"],
    recognition: true,
  };

  async function withUser(status: GithubSignIn["status"]) {
    const world = newWorld([account]);
    world.signIn = signedInAs(status, "octocat", false);
    return mountRow(world);
  }

  it.each(["linked", "ended"] as const)(
    "has its menu with a %s sign-in",
    async (status) => {
      const { github } = await withUser(status);
      expect(
        within(github).getByRole("button", { name: "Add a bot" }),
      ).toBeTruthy();

      expect(menuOf(github)).toEqual([
        "Use another account",
        "Change repositories",
        "Unlink my account",
        "Disconnect for Acme",
      ]);
    },
  );

  it.each(["known", "none"] as const)(
    "has its account menu with a %s sign-in",
    async (status) => {
      const { github } = await withUser(status);
      expect(
        within(github).getByRole("button", { name: "Add a bot" }),
      ).toBeTruthy();

      expect(menuOf(github)).toEqual([
        "Use another account",
        "Change repositories",
        "Disconnect for Acme",
      ]);
    },
  );

  /** Unlink's question, with what it costs read and the write answered. */
  async function askUnlink(answer: () => EnvironmentTransportAnswer) {
    const { harness, github } = await withUser("linked");
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.loss}`, () =>
      json(200, LOSS),
    );
    harness.cloudResponses.set(`POST ${GITHUB_ACCOUNT_PATHS.unlink}`, answer);
    choose(github, "Unlink my account");
    const question = await screen.findByRole("dialog", {
      name: "Unlink octocat?",
    });
    const written = () =>
      posts(harness, GITHUB_ACCOUNT_PATHS.unlink).map(({ body }) => body);
    return { harness, github, question, written };
  }

  it("names what Unlink ends and sends nothing on Cancel, nor lets a second press reach behind it", async () => {
    const { harness, github, question, written } = await askUnlink(() =>
      json(200, { status: "unlinked" }),
    );
    expect(
      within(question)
        .getAllByRole("listitem")
        .map((line) => line.textContent),
    ).toEqual([
      "octo-1",
      "1 of 3 octo-2 repositories",
      "Request for octo-3",
      "Bots recognizing octocat on GitHub",
    ]);

    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }), {
      detail: 1,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      within(github).getByRole("button", { name: "More for GitHub" }),
      { detail: 2 },
    );
    expect(
      screen.queryByRole("menuitem", { name: "Use another account" }),
    ).toBeNull();

    await settled(harness);
    expect(written()).toEqual([]);
    expect(
      harness.cloudRequests.filter(({ method }) => method === "POST"),
    ).toEqual([]);
  });

  it("sends one Unlink with the version it asked with, though pressed twice", async () => {
    const { harness, question, written } = await askUnlink(() =>
      json(200, { status: "unlinked" }),
    );

    await pressTwiceAtOnce(
      within(question).getByRole("button", { name: "Unlink" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled(harness);
    expect(written()).toEqual([{ version: GITHUB_SELECTION_VERSION }]);
  });

  it("says the connection changed, and unlinks with the newer version at the next try", async () => {
    const newer = "8".repeat(64);
    const world = newWorld([account]);
    world.signIn = signedInAs("linked", "octocat", false);
    const { harness, github } = await mountRow(world);
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.loss}`, () =>
      json(200, LOSS),
    );
    harness.cloudResponses.set(`POST ${GITHUB_ACCOUNT_PATHS.unlink}`, () => {
      world.signIn = {
        ...signedInAs("linked", "octocat", false),
        version: newer,
      };
      return json(409, { code: "revision_conflict" });
    });
    const unlink = async (): Promise<void> => {
      choose(github, "Unlink my account");
      const question = await screen.findByRole("dialog", {
        name: "Unlink octocat?",
      });
      fireEvent.click(within(question).getByRole("button", { name: "Unlink" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
    };

    await unlink();
    expect(
      screen.getByText("The GitHub connection changed. Try again."),
    ).toBeTruthy();
    harness.cloudResponses.set(`POST ${GITHUB_ACCOUNT_PATHS.unlink}`, () =>
      json(200, { status: "unlinked" }),
    );
    await unlink();

    expect(
      posts(harness, GITHUB_ACCOUNT_PATHS.unlink).map(({ body }) => body),
    ).toEqual([{ version: GITHUB_SELECTION_VERSION }, { version: newer }]);
  });

  it("reads the row again when what Unlink costs can't be read", async () => {
    const { harness, github } = await withUser("linked");
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.loss}`, () =>
      json(500, {}),
    );
    const reads = servicesReads(harness);

    choose(github, "Unlink my account");

    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
  });
});

describe("the question about another GitHub user", () => {
  const SWITCH = {
    kind: "github-switch",
    from: "octocat",
    to: "hubot",
    loss: {
      accounts: ["octo-1"],
      partial: [],
      requests: [],
      recognition: false,
    },
  };

  /** A connect whose attempt the server answers from `answers`. */
  async function connect(answers: {
    status: () => unknown;
    readonly rest: Partial<ConnectorReturnWireOptions>;
  }) {
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld([githubAccount(1, {})]),
      "editor",
      {
        attempt: (call, operation) =>
          operation === "status"
            ? wireEnvelope(call, answers.status(), WIRE_PHASE_ID)
            : null,
        ...answers.rest,
      },
    );
    renderPage(harness);
    pressConnect(await githubItem());
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    act(() => refreshConnectorReturns());
    return { harness, wire };
  }

  const question = () =>
    screen.findByRole("dialog", { name: "Switch GitHub user to hubot?" });

  it.each([
    { button: "Keep octocat", operation: "cancel", sent: {} },
    {
      button: "Switch",
      operation: "choose",
      sent: { choice: { kind: "github-switch" } },
    },
  ])("answers $button with $operation", async ({ button, operation, sent }) => {
    const { wire } = await connect({ status: () => SWITCH, rest: {} });
    const asked = await question();
    expect(within(asked).getByRole("listitem").textContent).toBe("octo-1");

    fireEvent.click(within(asked).getByRole("button", { name: button }));

    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === operation),
      ).toHaveLength(1),
    );
    expect(
      wire.attemptCalls().find((call) => call.operation === operation)?.body,
    ).toMatchObject(sent);
  });

  const EXPIRED = {
    kind: "refused",
    code: "connector_state_expired",
    reason: null,
  };

  it("says the request expired when the time ran out over the question", async () => {
    let answer: unknown = SWITCH;
    await connect({ status: () => answer, rest: {} });
    await question();

    answer = EXPIRED;
    act(() => refreshConnectorReturns());

    const expired = await screen.findByRole("dialog", {
      name: "Choose a GitHub account",
    });
    expect(within(expired).getByText("GitHub request expired")).toBeTruthy();
    expect(
      within(expired).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("opens no window when the time ran out with nothing asked", async () => {
    await connect({ status: () => EXPIRED, rest: {} });

    expect(await screen.findByText("GitHub request expired")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a page on GitHub for a person with several GitHub users", () => {
  const account = githubAccount(1, { reason: "new_permissions" });
  const PAGE = `${account.manageUrl}/permissions/update`;

  async function review(input: {
    readonly severalUsers: boolean;
    readonly wire: Partial<ConnectorReturnWireOptions>;
  }) {
    const world = newWorld([account]);
    world.signIn = signedInAs("linked", "octocat", input.severalUsers);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      input.wire,
    );
    renderPage(harness);
    const github = await githubItem();
    await settled(harness);
    // The page's own runner opens this launch, not the connect runtime's.
    const launched = vi
      .spyOn(harness.runnerHost, "openExternalLink")
      .mockResolvedValue();
    choose(accountItem(github, "octo-1"), "Review on GitHub");
    return { harness, wire, runtime, launched };
  }

  it("asks which user first, and keeps no attempt", async () => {
    const { wire, runtime, launched } = await review({
      severalUsers: true,
      wire: {},
    });

    await waitFor(() =>
      expect(launched).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(WIRE_LAUNCH_NONCE),
      ),
    );
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "look",
      accountLogin: "octo-1",
      linkId: account.linkId,
    });
    expect(runtime.saved()).toEqual([]);
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });

  it("opens the page by its address when that can't start", async () => {
    await review({
      severalUsers: true,
      wire: { start: () => wireRefusal(503, "internal_error", null) },
    });

    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledExactlyOnceWith(
        PAGE,
        "account",
        null,
      ),
    );
  });

  it("still asks which user first after an attempt that failed", async () => {
    const world = newWorld([account]);
    world.signIn = signedInAs("none", null, true);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {
        attempt: (call, operation) =>
          operation === "status"
            ? wireEnvelope(
                call,
                {
                  kind: "refused",
                  code: "connector_state_expired",
                  reason: null,
                },
                WIRE_PHASE_ID,
              )
            : null,
      },
    );
    renderPage(harness);
    const github = await githubItem();
    await settled(harness);
    pressConnect(github);
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    act(() => refreshConnectorReturns());
    await screen.findByText("GitHub request expired");
    await settled(harness);

    choose(accountItem(await githubItem(), "octo-1"), "Review on GitHub");

    await waitFor(() => expect(wire.prepares()).toHaveLength(2));
    expect(wire.prepares()[1].body.selection).toHaveProperty("github", {
      trip: "look",
      accountLogin: "octo-1",
      linkId: account.linkId,
    });
  });

  it("opens the page by its address at once for a person with one user", async () => {
    const { wire } = await review({ severalUsers: false, wire: {} });

    expect(openConnectorAuthorization).toHaveBeenCalledExactlyOnceWith(
      PAGE,
      "account",
      null,
    );
    expect(wire.prepares()).toEqual([]);
  });
});
