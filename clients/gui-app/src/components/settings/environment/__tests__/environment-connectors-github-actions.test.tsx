import {
  spinningButtons,
  spinners,
  githubMenu,
  pressConnect,
  MOVED_SELECTION_VERSION,
  type World,
  json,
  newWorld,
  servicesReads,
  environmentARead,
  deniedUnobservedRead,
  posts,
  githubServicesAnswer,
  mountGithub,
  mountGithubReturns,
  renderPage,
  answerEnvironmentB,
  githubItem,
  accountItem,
} from "./environment-connectors-github-test-support";
import { choose, waitForOffer } from "./connector-list-test-support";
import {
  EnvironmentBPerson,
  EnvironmentAViewAllowed,
} from "./environment-connectors-github-probes";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import {
  connectorServicesEnvironmentKey,
  connectorServicesScopeKey,
} from "@/hooks/environment/use-connector-services";
import {
  controlTeamSignIn,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_PATHS,
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubConnectedResult,
  confirmDisconnect,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import {
  BUILD_BOT,
  usageClient,
  usageOf,
} from "./environment-connectors-plain-row-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";

describe("GitHub's per-account actions", () => {
  it.each([
    {
      pressed: "Connect on an approved account",
      account: githubAccount(1, {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
      }),
      press: (github: HTMLElement) =>
        choose(accountItem(github, "octo-1"), "Connect"),
    },
  ])(
    "shows one spinner on GitHub's line and none on a button while $pressed is held",
    async ({ account, press }) => {
      const world = newWorld([account]);
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const { harness } = await mountGithubReturns(world, "editor", {
        prepare: () => held.promise,
      });
      renderPage(harness);
      const github = await githubItem();

      press(github);

      await waitFor(() => expect(spinners(github)).toHaveLength(1));
      expect(spinningButtons(github)).toEqual([]);

      held.resolve(json(409, { code: "connector_app_update_required" }));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    },
  );

  it("shows the spinner on the account's menu and on no other control while its Disconnect is held", async () => {
    const account = githubAccount(1, {});
    const harness = mountGithub(newWorld([account]), "editor", [], []);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(account.linkId)}`,
      () => held.promise,
    );
    renderPage(harness);
    const github = await githubItem();
    const menu = within(github).getByRole("button", {
      name: "More for octo-1",
    });

    choose(accountItem(github, "octo-1"), "Disconnect");
    confirmDisconnect();

    await waitFor(() => expect(spinningButtons(github)).toEqual([menu]));
    expect(spinners(github)).toHaveLength(1);

    held.resolve(json(409, { code: "connector_app_update_required" }));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
  });

  it.each([
    {
      before: `linked ${GITHUB_SELECTION_VERSION}`,
      after: `linked ${MOVED_SELECTION_VERSION}`,
      prepare: (world: World) => {
        world.personLinked = true;
      },
      wire: (world: World): Partial<ConnectorReturnWireOptions> => {
        const committed = githubAccount(2, { revision: 6 });
        return {
          attempt: (call, operation) => {
            if (operation !== "status") return null;
            world.accounts = [githubAccount(1, {}), committed];
            world.selectionVersion = MOVED_SELECTION_VERSION;
            return wireEnvelope(
              call,
              githubConnectedResult(committed),
              WIRE_PHASE_ID,
            );
          },
        };
      },
      press: async (github: HTMLElement, opened: readonly string[]) => {
        pressConnect(github);
        await waitFor(() => expect(opened).toHaveLength(1));
        act(() => {
          refreshConnectorReturns();
        });
      },
      settled: (github: HTMLElement) =>
        waitFor(() => expect(accountItem(github, "octo-2")).toBeTruthy()),
    },
  ])(
    "refetches a mounted read of another environment of the same viewer when Connect succeeds, and leaves another viewer's cache fresh",
    async ({ before, after, prepare, wire, press, settled }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(
        world,
        "editor",
        wire(world),
      );
      prepare(world);
      const environmentB = answerEnvironmentB(harness, world);
      render(
        <>
          <EnvironmentMcpServersPage />
          <EnvironmentBPerson />
        </>,
        { wrapper: harness.Wrapper },
      );
      const github = await githubItem();
      const person = await screen.findByTestId("env-b-person");
      expect(person.textContent).toBe(before);
      expect(environmentB.reads()).toBe(1);
      const otherViewerInB = [
        ...connectorServicesScopeKey("env-b", "another-viewer"),
        1,
        0,
        0,
        true,
      ];
      // The harness otherwise collects unobserved queries immediately.
      harness.queryClient.setQueryDefaults(otherViewerInB, {
        gcTime: Infinity,
        staleTime: Infinity,
      });
      harness.queryClient.setQueryData(otherViewerInB, "another viewer's read");

      await press(github, runtime.opened);

      await settled(github);
      await waitFor(() => expect(person.textContent).toBe(after));
      expect(environmentB.reads()).toBe(2);
      expect(screen.getByTestId("env-b-person")).toBe(person);
      expect(harness.queryClient.getQueryData(otherViewerInB)).toBe(
        "another viewer's read",
      );
      expect(
        harness.queryClient.getQueryState(otherViewerInB)?.isInvalidated,
      ).toBe(false);
    },
  );

  it("does not refetch another environment's read when a disconnect succeeds", async () => {
    const world = newWorld([githubAccount(1, {}), githubAccount(2, {})]);
    const harness = mountGithub(world, "editor", [], []);
    const target = world.accounts[0];
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(target.linkId)}`,
      () => {
        world.accounts = world.accounts.filter(
          (account) => account.linkId !== target.linkId,
        );
        return json(200, { status: "disconnected" });
      },
    );
    const environmentB = answerEnvironmentB(harness, world);
    render(
      <>
        <EnvironmentMcpServersPage />
        <EnvironmentBPerson />
      </>,
      { wrapper: harness.Wrapper },
    );
    const github = await githubItem();
    await screen.findByTestId("env-b-person");
    expect(environmentB.reads()).toBe(1);
    const reads = servicesReads(harness);

    choose(accountItem(github, "octo-1"), "Disconnect");
    confirmDisconnect();

    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(within(github).queryByText(/octo-1/u)).toBeNull(),
    );
    expect(environmentB.reads()).toBe(1);
  });

  describe("a Disconnect that answers after the person left", () => {
    /** The page beside the env-b probe, with Disconnect held; the page can be dropped. */
    async function holdDisconnect() {
      const world = newWorld([githubAccount(1, {}), githubAccount(2, {})]);
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const harness = mountGithub(world, "editor", [], []);
      // Keep the inactive read through remount, as in the app's cache window.
      harness.queryClient.setQueryDefaults(
        connectorServicesEnvironmentKey("env-a"),
        { gcTime: Infinity },
      );
      const environmentB = answerEnvironmentB(harness, world);
      const path = GITHUB_PATHS.disconnect(world.accounts[0].linkId);
      harness.cloudResponses.set(`POST ${path}`, () => held.promise);
      const signIn = controlTeamSignIn(harness);
      const tree = (page: boolean) => (
        <>
          {page ? (
            <>
              <EnvironmentMcpServersPage />
              <EnvironmentAViewAllowed />
            </>
          ) : null}
          <EnvironmentBPerson />
        </>
      );
      const view = render(tree(true), { wrapper: harness.Wrapper });
      const github = await githubItem();
      await screen.findByTestId("env-b-person");
      choose(accountItem(github, "octo-1"), "Disconnect");
      confirmDisconnect();
      await waitFor(() => expect(posts(harness, path)).toHaveLength(1));
      return {
        harness,
        environmentB,
        signIn,
        dropPage: () => view.rerender(tree(false)),
        showPage: () => view.rerender(tree(true)),
        world,
        answer: () => {
          world.accounts = world.accounts.slice(1);
          held.resolve(json(200, { status: "disconnected" }));
        },
      };
    }

    it("does not mark the unobserved env-a read refused on remount", async () => {
      const { harness, world, dropPage, showPage, answer } =
        await holdDisconnect();
      dropPage();

      answer();

      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      const nextRead = Promise.withResolvers<EnvironmentTransportAnswer>();
      harness.cloudResponses.set(
        `GET ${CONNECTOR_SERVICES_PATH}`,
        () => nextRead.promise,
      );
      showPage();

      expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
      expect(accountItem(await githubItem(), "octo-2")).toBeTruthy();
      nextRead.resolve(githubServicesAnswer(world.accounts, world));
      const github = await githubItem();
      await waitFor(() =>
        expect(within(github).queryByText(/octo-1/u)).toBeNull(),
      );
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    });

    it("leaves every environment's read alone when the sign-in changed mid-Disconnect", async () => {
      const { harness, environmentB, signIn, answer } = await holdDisconnect();
      signIn.switchTo("another-user");
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      const reads = environmentB.reads();

      answer();

      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      expect(environmentB.reads()).toBe(reads);
      expect(
        harness.queryClient
          .getQueryCache()
          .findAll({ queryKey: ["environment", "connector-services"] })
          .filter((query) => query.state.isInvalidated),
      ).toEqual([]);
    });
  });

  it.each([
    { state: "connected", account: githubAccount(1, {}) },
    {
      state: "suspended",
      account: githubAccount(1, {
        status: "disconnected",
        statusReason: "github_installation_suspended",
      }),
    },
  ])(
    "disconnects one $state account with its own generation and revision, reads again and moves focus",
    async ({ account }) => {
      const world = newWorld([account, githubAccount(2, {})]);
      const harness = mountGithub(world, "editor", [], []);
      const target = world.accounts[0];
      harness.cloudResponses.set(
        `POST ${GITHUB_PATHS.disconnect(target.linkId)}`,
        () => {
          world.accounts = world.accounts.filter(
            (account) => account.linkId !== target.linkId,
          );
          return json(200, { status: "disconnected" });
        },
      );
      renderPage(harness);
      const github = await githubItem();
      const reads = servicesReads(harness);

      choose(accountItem(github, "octo-1"), "Disconnect");
      confirmDisconnect();

      await waitFor(() =>
        expect(
          posts(harness, GITHUB_PATHS.disconnect(target.linkId)),
        ).toHaveLength(1),
      );
      expect(
        posts(harness, GITHUB_PATHS.disconnect(target.linkId))[0].body,
      ).toEqual({
        ownershipGeneration: target.ownershipGeneration,
        revision: target.revision,
      });
      await waitFor(() =>
        expect(servicesReads(harness)).toBeGreaterThan(reads),
      );
      await waitFor(() =>
        expect(within(github).queryByText(/octo-1/u)).toBeNull(),
      );
      expect(accountItem(github, "octo-2")).toBeTruthy();
      // The removed line is gone, so focus lands on GitHub's own "⋯".
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(github).getByRole("button", { name: "More for GitHub" }),
        ),
      );
    },
  );

  it("says the connection changed after a 409 revision_conflict on a disconnect and keeps the account", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(world.accounts[0].linkId)}`,
      () => json(409, { code: "revision_conflict" }),
    );
    renderPage(harness);
    const github = await githubItem();

    choose(accountItem(github, "octo-1"), "Disconnect");
    confirmDisconnect();

    expect(
      await screen.findByText("The GitHub connection changed. Try again."),
    ).toBeTruthy();
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });
});

describe("a GitHub start refused after the page unmounted", () => {
  /** Presses Connect with the start held, drops the page, then answers the start. */
  async function refuseAfterUnmount(refused: () => EnvironmentTransportAnswer) {
    const world = newWorld([githubAccount(1, {})]);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const { harness, wire } = await mountGithubReturns(world, "editor", {
      start: () => held.promise,
    });
    // Keep the inactive read through remount, as in the app's cache window.
    harness.queryClient.setQueryDefaults(
      connectorServicesEnvironmentKey("env-a"),
      { gcTime: Infinity },
    );
    // A sibling reader stays mounted, so dropping the page is not the last services listener leaving.
    answerEnvironmentB(harness, world);
    const tree = (page: boolean) => (
      <>
        {page ? (
          <>
            <EnvironmentMcpServersPage />
            <EnvironmentAViewAllowed />
          </>
        ) : null}
        <EnvironmentBPerson />
      </>
    );
    const view = render(tree(true), { wrapper: harness.Wrapper });
    pressConnect(await githubItem());
    await waitFor(() => expect(wire.starts()).toHaveLength(1));
    const retained = environmentARead(harness);
    view.rerender(tree(false));
    expect(environmentARead(harness)).toBe(retained);

    held.resolve(refused());

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const nextRead = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      () => nextRead.promise,
    );
    return {
      harness,
      wire,
      showPage: () => {
        view.rerender(tree(true));
        expect(environmentARead(harness)).toBe(retained);
      },
      finish: () =>
        nextRead.resolve(githubServicesAnswer(world.accounts, world)),
    };
  }

  it("keeps the unobserved env-a read for an ordinary refusal such as revision_conflict, so a remount does not read as refused", async () => {
    const { wire, showPage, finish } = await refuseAfterUnmount(() =>
      wireRefusal(409, "revision_conflict", null),
    );

    showPage();

    expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
    expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
    finish();
    // The refused Connect's row stands over GitHub's own until it is dismissed.
    fireEvent.click(
      within(await githubItem()).getByRole("button", { name: "Dismiss" }),
    );
    await waitForOffer(() =>
      expect(githubMenu()).toEqual(["Connect another account"]),
    );
    expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    expect(wire.starts()).toHaveLength(1);
  });

  it.each([
    { code: "environment_action_forbidden", status: 403 },
    { code: "connector_authority_changed", status: 409 },
    { code: "forbidden", status: 403 },
  ] as const)(
    "still retires the unobserved env-a read for the access denial $code, so a remount does not trust it",
    async ({ code, status }) => {
      const { harness, showPage, finish } = await refuseAfterUnmount(() =>
        wireRefusal(status, code, null),
      );
      await deniedUnobservedRead(harness);

      showPage();

      expect(screen.getByTestId("env-a-view").textContent).toBe("refused");
      finish();
    },
  );

  /** Mounts the page beside the env-a probe and answers a GitHub start with an access refusal. */
  async function refuseStartWhileMounted(
    afterStart: (harness: TeamPageHarness, world: World) => void,
  ) {
    const world = newWorld([githubAccount(1, {})]);
    // The start runs only after the page's reads settled, so `harness` is assigned by then.
    const { harness } = await mountGithubReturns(world, "editor", {
      start: () => {
        afterStart(harness, world);
        return wireRefusal(403, "environment_action_forbidden", null);
      },
    });
    // The services read retries a failure once; retry at once so the settled state is reached.
    harness.queryClient.setQueryDefaults(
      connectorServicesEnvironmentKey("env-a"),
      { retryDelay: 0 },
    );
    render(
      <>
        <EnvironmentMcpServersPage />
        <EnvironmentAViewAllowed />
      </>,
      { wrapper: harness.Wrapper },
    );
    const github = await githubItem();
    pressConnect(github);
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    return { github };
  }

  it("shows the read denied when a GitHub start is refused for access while the page is still mounted and no newer list replaced it", async () => {
    // The refresh the refusal triggers fails transiently, so nothing newer and successful supersedes the denial.
    let failedReads = 0;
    await refuseStartWhileMounted((page) => {
      page.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
        failedReads += 1;
        return json(503, {});
      });
    });

    // The refusal's refresh read and its one retry both failed and nothing replaced them.
    await waitFor(() => expect(failedReads).toBe(2));
    await waitFor(() =>
      expect(screen.getByTestId("env-a-view").textContent).toBe("refused"),
    );
  });

  it("lets a newer successful list replace the denial after a mounted access refusal", async () => {
    // The refresh the refusal triggers answers with changed account data.
    const { github } = await refuseStartWhileMounted((_page, world) => {
      world.accounts = [githubAccount(1, {}), githubAccount(2, {})];
    });

    await waitFor(() => expect(accountItem(github, "octo-2")).toBeTruthy());
    expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
  });

  describe("a Disconnect refused after the page unmounted", () => {
    /** Presses Disconnect with its answer held, drops the page, then answers it. */
    async function refuseDisconnectAfterUnmount(
      refused: EnvironmentTransportAnswer,
    ) {
      const world = newWorld([githubAccount(1, {})]);
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const harness = mountGithub(world, "editor", [], []);
      harness.queryClient.setQueryDefaults(
        connectorServicesEnvironmentKey("env-a"),
        { gcTime: Infinity },
      );
      const path = GITHUB_PATHS.disconnect(world.accounts[0].linkId);
      harness.cloudResponses.set(`POST ${path}`, () => held.promise);
      // A sibling reader stays mounted, so dropping the page is not the last services listener leaving.
      answerEnvironmentB(harness, world);
      const tree = (page: boolean) => (
        <>
          {page ? (
            <>
              <EnvironmentMcpServersPage />
              <EnvironmentAViewAllowed />
            </>
          ) : null}
          <EnvironmentBPerson />
        </>
      );
      const view = render(tree(true), { wrapper: harness.Wrapper });
      const github = await githubItem();
      choose(accountItem(github, "octo-1"), "Disconnect");
      confirmDisconnect();
      await waitFor(() => expect(posts(harness, path)).toHaveLength(1));
      const retained = environmentARead(harness);
      view.rerender(tree(false));
      expect(environmentARead(harness)).toBe(retained);

      held.resolve(refused);

      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      return {
        harness,
        showPage: () => {
          view.rerender(tree(true));
          expect(environmentARead(harness)).toBe(retained);
        },
      };
    }

    it.each([401, 403])(
      "denies the unobserved env-a read for a %i, so a remount does not trust it",
      async (status) => {
        const { harness, showPage } = await refuseDisconnectAfterUnmount(
          json(status, {}),
        );
        await deniedUnobservedRead(harness);

        showPage();

        expect(screen.getByTestId("env-a-view").textContent).toBe("refused");
      },
    );

    it("keeps the unobserved env-a read for a 503, so a remount still shows the account to disconnect", async () => {
      const { showPage } = await refuseDisconnectAfterUnmount(json(503, {}));

      showPage();

      expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
      expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
    });
  });
});

describe("a GitHub account's Disconnect asks before it sends", () => {
  const QUESTION = "Disconnect octo-1 on GitHub?";

  /** The page over two connected accounts, under a source the case can change. */
  async function renderTwoAccounts() {
    const world = newWorld([githubAccount(1, {}), githubAccount(2, {})]);
    const harness = mountGithub(world, "editor", [], []);
    const path = GITHUB_PATHS.disconnect(world.accounts[0].linkId);
    harness.cloudResponses.set(`POST ${path}`, () =>
      json(200, { status: "disconnected" }),
    );
    const page = (source: ConfigurationSource) => (
      <ConfigurationSourceContext.Provider value={source}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    );
    const view = render(page(poolSource("editor")), {
      wrapper: harness.Wrapper,
    });
    const github = await githubItem();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    return {
      world,
      harness,
      path,
      button: within(github).getByRole("button", { name: "More for octo-1" }),
      press: () => choose(accountItem(github, "octo-1"), "Disconnect"),
      becomes: (source: ConfigurationSource) => view.rerender(page(source)),
    };
  }

  async function idle(harness: TeamPageHarness): Promise<void> {
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
  }

  it("asks about the pressed account alone, in the team's words, and sends nothing before the answer", async () => {
    const { harness, path, press } = await renderTwoAccounts();

    press();

    const question = screen.getByRole("dialog", { name: QUESTION });
    expect(
      within(question).getByText(
        "Bots in Acme stop working with octo-1 on GitHub.",
      ),
    ).toBeTruthy();
    expect(question.textContent).not.toContain("octo-2");
    await idle(harness);
    expect(posts(harness, path)).toEqual([]);
  });

  it.each([
    {
      accounts: [githubAccount(1, {})],
      told: "names the bot",
      says: "1 bot stops working with octo-1 on GitHub.Build bot",
    },
    {
      accounts: [githubAccount(1, {}), githubAccount(2, {})],
      told: "names no bot, since the read can't say which account one uses",
      says: "Bots in Acme stop working with octo-1 on GitHub.",
    },
  ])("$told with $accounts.length connected", async ({ accounts, says }) => {
    const harness = mountGithub(newWorld(accounts), "editor", [], []);
    const client = usageClient(() => usageOf("github", [BUILD_BOT]));
    render(
      <BotConnectorSettingsClientContext value={client}>
        <EnvironmentMcpServersPage />
      </BotConnectorSettingsClientContext>,
      { wrapper: harness.Wrapper },
    );
    const github = await githubItem();
    await idle(harness);

    choose(accountItem(github, "octo-1"), "Disconnect");

    expect(screen.getByRole("dialog", { name: QUESTION }).textContent).toBe(
      `${QUESTION}${says}CancelDisconnect`,
    );
  });

  it("speaks of your bots in Personal", async () => {
    const { press, becomes } = await renderTwoAccounts();
    const source = poolSource("owner");
    if (source.kind !== "pool") throw new Error("poolSource reads the pool");
    becomes({ ...source, configuration: "personal" });

    press();

    expect(
      within(screen.getByRole("dialog", { name: QUESTION })).getByText(
        "Your bots stop working with octo-1 on GitHub.",
      ),
    ).toBeTruthy();
  });

  it.each(["Cancel", "Escape"])(
    "sends nothing on %s and returns focus to the button",
    async (answer) => {
      const { harness, path, button, press } = await renderTwoAccounts();
      press();
      const question = screen.getByRole("dialog");

      if (answer === "Escape") fireEvent.keyDown(question, { key: "Escape" });
      else
        fireEvent.click(
          within(question).getByRole("button", { name: "Cancel" }),
        );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(button));
      await idle(harness);
      expect(posts(harness, path)).toEqual([]);
    },
  );

  it("sends one request when the question's Disconnect is pressed twice before it redraws", async () => {
    const { harness, path, press } = await renderTwoAccounts();
    press();
    const confirm = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Disconnect",
    });

    await withHeldConnectorNotifications(async () => {
      await act(async () => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await Promise.resolve();
      });
    });
    await idle(harness);

    expect(posts(harness, path)).toHaveLength(1);
  });

  it("closes without sending when the right to edit is lost, and stays closed when it returns", async () => {
    const { harness, path, press, becomes } = await renderTwoAccounts();
    press();
    expect(screen.getByRole("dialog")).toBeTruthy();

    becomes(poolSource("viewer"));
    expect(screen.queryByRole("dialog")).toBeNull();
    becomes(poolSource("editor"));

    expect(screen.queryByRole("dialog")).toBeNull();
    await idle(harness);
    expect(posts(harness, path)).toEqual([]);
  });

  it("sends the account as it stood at the press, though it changed under the question", async () => {
    const { world, harness, path, press } = await renderTwoAccounts();
    press();
    const pressed = world.accounts[0];
    world.accounts = [
      githubAccount(1, { revision: 9, repositoryCount: 8 }),
      world.accounts[1],
    ];
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );
    await idle(harness);

    confirmDisconnect();

    await waitFor(() => expect(posts(harness, path)).toHaveLength(1));
    expect(posts(harness, path)[0].body).toEqual({
      ownershipGeneration: pressed.ownershipGeneration,
      revision: pressed.revision,
    });
  });

  it("asks about an account that is already off without saying what stops", async () => {
    const account = githubAccount(1, {
      status: "disconnected",
      statusReason: "github_installation_suspended",
    });
    const harness = mountGithub(newWorld([account]), "editor", [], []);
    renderPage(harness);

    choose(accountItem(await githubItem(), "octo-1"), "Disconnect");

    expect(screen.getByRole("dialog", { name: QUESTION }).textContent).toBe(
      `${QUESTION}CancelDisconnect`,
    );
    await idle(harness);
    expect(posts(harness, GITHUB_PATHS.disconnect(account.linkId))).toEqual([]);
  });

  it("does not let the second press of a double press on Cancel reach another account's Cancel request", async () => {
    const connected = githubAccount(1, {});
    const requested = githubAccount(2, {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
    });
    const harness = mountGithub(
      newWorld([connected, requested]),
      "editor",
      [],
      [],
    );
    const path = GITHUB_PATHS.disconnect(requested.linkId);
    harness.cloudResponses.set(`POST ${path}`, () =>
      json(200, { status: "disconnected" }),
    );
    renderPage(harness);
    const github = within(await githubItem());
    const button = github.getByRole("button", { name: "More for octo-1" });
    const behind = github.getByRole("button", { name: "Cancel request" });
    await idle(harness);
    choose(accountItem(await githubItem(), "octo-1"), "Disconnect");

    fireEvent.click(
      within(screen.getByRole("dialog", { name: QUESTION })).getByRole(
        "button",
        { name: "Cancel" },
      ),
      { detail: 1 },
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(behind).toHaveProperty("disabled", false);
    fireEvent.click(behind, { detail: 2 });

    await idle(harness);
    expect(posts(harness, path)).toEqual([]);
  });

  it("sends a Cancel request at once, with no question", async () => {
    const account = githubAccount(1, {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
    });
    const harness = mountGithub(newWorld([account]), "editor", [], []);
    const path = GITHUB_PATHS.disconnect(account.linkId);
    harness.cloudResponses.set(`POST ${path}`, () =>
      json(200, { status: "disconnected" }),
    );
    renderPage(harness);

    choose(accountItem(await githubItem(), "octo-1"), "Cancel request");

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(posts(harness, path)).toHaveLength(1));
  });
});
