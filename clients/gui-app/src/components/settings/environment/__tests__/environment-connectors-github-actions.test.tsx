import {
  spinningButtons,
  MOVED_SELECTION_VERSION,
  type World,
  json,
  newWorld,
  servicesReads,
  environmentARead,
  deniedUnobservedRead,
  topConnect,
  posts,
  githubServicesAnswer,
  mountGithub,
  mountGithubReturns,
  renderPage,
  answerEnvironmentB,
  githubItem,
  accountItem,
} from "./environment-connectors-github-test-support";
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
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_LINKED_RESULT,
  GITHUB_PATHS,
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubConnectedResult,
  githubRow,
} from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

describe("the person link and per-account actions", () => {
  it.each([
    {
      pressed: "Connect on an approved account",
      account: githubAccount(1, {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
      }),
      press: (github: HTMLElement) =>
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Connect",
        }),
    },
    {
      pressed: "Disconnect",
      account: githubAccount(1, {}),
      press: (github: HTMLElement) =>
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Disconnect octo-1",
        }),
    },
    {
      pressed: "Link my account",
      account: githubAccount(1, {}),
      press: (github: HTMLElement) =>
        within(github).getByRole("button", { name: "Link my account" }),
    },
  ])(
    "shows the spinner on $pressed and on no other control while its write is held",
    async ({ account, press }) => {
      const world = newWorld([account]);
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const { harness } = await mountGithubReturns(world, "editor", {
        prepare: () => held.promise,
      });
      harness.cloudResponses.set(
        `POST ${GITHUB_PATHS.disconnect(account.linkId)}`,
        () => held.promise,
      );
      renderPage(harness);
      const github = await githubItem();
      const pressed = press(github);

      fireEvent.click(pressed);

      await waitFor(() => expect(spinningButtons(github)).toEqual([pressed]));

      held.resolve(json(409, { code: "connector_app_update_required" }));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    },
  );

  it("unlinks the person only after a confirmation, with the rendered selection", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () => {
      world.personLinked = false;
      return json(200, { status: "unlinked" });
    });
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
    expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(0);
    const dialog = await screen.findByRole("dialog");
    // The person's GitHub login is not in the read, so the title falls back.
    expect(within(dialog).getByText("Unlink GitHub?")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Unlinks it in every environment. Bots and sandboxes lose access through it.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unlink" }));

    await waitFor(() =>
      expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(1),
    );
    expect(posts(harness, GITHUB_PATHS.unlink)[0].body).toEqual({
      selectionVersion: GITHUB_SELECTION_VERSION,
    });
    expect(
      await within(github).findByRole("button", { name: "Link my account" }),
    ).toBeTruthy();
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });

  it("names the viewer's login in the unlink title when the read carries it", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const row = githubRow(world.accounts, world.personLinked);
      return json(200, {
        connectors: [
          { ...row, github: { ...row.github, viewerLogin: "octo-9" } },
        ],
      });
    });
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Unlink @octo-9?")).toBeTruthy();
    expect(within(dialog).queryByText("Unlink GitHub?")).toBeNull();
  });

  it.each([
    {
      action: "Unlink",
      before: `linked ${GITHUB_SELECTION_VERSION}`,
      after: `unlinked ${GITHUB_SELECTION_VERSION}`,
      prepare: (world: World, harness: TeamPageHarness) => {
        world.personLinked = true;
        harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () => {
          world.personLinked = false;
          return json(200, { status: "unlinked" });
        });
      },
      wire: () => ({}),
      press: async (github: HTMLElement) => {
        fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
        fireEvent.click(
          within(await screen.findByRole("dialog")).getByRole("button", {
            name: "Unlink",
          }),
        );
      },
      settled: (github: HTMLElement) =>
        within(github).findByRole("button", { name: "Link my account" }),
    },
    {
      action: "Link",
      before: `unlinked ${GITHUB_SELECTION_VERSION}`,
      after: `linked ${MOVED_SELECTION_VERSION}`,
      prepare: () => undefined,
      wire: (world: World): Partial<ConnectorReturnWireOptions> => ({
        attempt: (call, operation) => {
          if (operation !== "status") return null;
          world.personLinked = true;
          world.selectionVersion = MOVED_SELECTION_VERSION;
          return wireEnvelope(call, GITHUB_LINKED_RESULT, WIRE_PHASE_ID);
        },
      }),
      press: async (github: HTMLElement, opened: readonly string[]) => {
        fireEvent.click(
          within(github).getByRole("button", { name: "Link my account" }),
        );
        await waitFor(() => expect(opened).toHaveLength(1));
        act(() => {
          refreshConnectorReturns();
        });
      },
      settled: (github: HTMLElement) =>
        within(github).findByRole("button", { name: "Unlink" }),
    },
    {
      action: "Connect",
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
        fireEvent.click(topConnect(github));
        await waitFor(() => expect(opened).toHaveLength(1));
        act(() => {
          refreshConnectorReturns();
        });
      },
      settled: (github: HTMLElement) =>
        waitFor(() => expect(accountItem(github, "octo-2")).toBeTruthy()),
    },
  ])(
    "refetches a mounted read of another environment of the same viewer when $action succeeds, and leaves another viewer's cache fresh",
    async ({ before, after, prepare, wire, press, settled }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(
        world,
        "editor",
        wire(world),
      );
      prepare(world, harness);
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

    fireEvent.click(
      within(github).getByRole("button", { name: "Disconnect octo-1" }),
    );

    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(within(github).queryByText(/octo-1/u)).toBeNull(),
    );
    expect(environmentB.reads()).toBe(1);
  });

  describe("an Unlink that answers after the person left", () => {
    const UNLINKED = `unlinked ${GITHUB_SELECTION_VERSION}`;

    /** The page beside the env-b probe, with Unlink held; the page can be dropped. */
    async function holdUnlink() {
      const world = newWorld([githubAccount(1, {})]);
      world.personLinked = true;
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const harness = mountGithub(world, "editor", [], []);
      // Keep the inactive read through remount, as in the app's cache window.
      harness.queryClient.setQueryDefaults(
        connectorServicesEnvironmentKey("env-a"),
        { gcTime: Infinity },
      );
      const environmentB = answerEnvironmentB(harness, world);
      harness.cloudResponses.set(
        `POST ${GITHUB_PATHS.unlink}`,
        () => held.promise,
      );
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
      const person = await screen.findByTestId("env-b-person");
      expect(person.textContent).toBe(`linked ${GITHUB_SELECTION_VERSION}`);
      fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Unlink",
        }),
      );
      await waitFor(() =>
        expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(1),
      );
      return {
        harness,
        environmentB,
        person,
        signIn,
        dropPage: () => view.rerender(tree(false)),
        showPage: () => view.rerender(tree(true)),
        world,
        answer: () => {
          world.personLinked = false;
          held.resolve(json(200, { status: "unlinked" }));
        },
      };
    }

    it("refetches mounted env-b without marking the unobserved env-a read refused on remount", async () => {
      const {
        harness,
        environmentB,
        person,
        world,
        dropPage,
        showPage,
        answer,
      } = await holdUnlink();
      dropPage();

      answer();

      await waitFor(() => expect(person.textContent).toBe(UNLINKED));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(environmentB.reads()).toBe(2);
      expect(screen.getByTestId("env-b-person")).toBe(person);
      const nextRead = Promise.withResolvers<EnvironmentTransportAnswer>();
      harness.cloudResponses.set(
        `GET ${CONNECTOR_SERVICES_PATH}`,
        () => nextRead.promise,
      );
      showPage();

      expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
      expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
      nextRead.resolve(githubServicesAnswer(world.accounts, world));
      expect(
        await within(await githubItem()).findByRole("button", {
          name: "Link my account",
        }),
      ).toBeTruthy();
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    });

    it("leaves every environment's read alone when the sign-in changed mid-Unlink", async () => {
      const { harness, environmentB, signIn, answer } = await holdUnlink();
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

  it("says it couldn't unlink and keeps the link when the unlink fails", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () =>
      json(503, {}),
    );
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Unlink",
      }),
    );

    expect(
      await within(github).findByText("Couldn't unlink. Try again."),
    ).toBeTruthy();
    expect(within(github).getByRole("button", { name: "Unlink" })).toBeTruthy();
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

      fireEvent.click(
        within(github).getByRole("button", { name: "Disconnect octo-1" }),
      );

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
      // The removed row's button is gone, so focus lands on the row's Connect another account.
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(github).getByRole("button", {
            name: "Connect another account",
          }),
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

    fireEvent.click(
      within(github).getByRole("button", { name: "Disconnect octo-1" }),
    );

    expect(
      await within(github).findByText(
        "The GitHub connection changed. Try again.",
      ),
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
    fireEvent.click(topConnect(await githubItem()));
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
    expect(
      await within(await githubItem()).findByRole("button", {
        name: "Link my account",
      }),
    ).toBeTruthy();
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
    fireEvent.click(topConnect(github));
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

  describe.each([
    { removal: "Unlink", person: true },
    { removal: "Disconnect", person: false },
  ] as const)(
    "a $removal refused after the page unmounted",
    ({ removal, person }) => {
      /** Presses the removal with its answer held, drops the page, then answers it. */
      async function refuseRemovalAfterUnmount(
        refused: EnvironmentTransportAnswer,
      ) {
        const world = newWorld([githubAccount(1, {})]);
        world.personLinked = person;
        const held = Promise.withResolvers<EnvironmentTransportAnswer>();
        const harness = mountGithub(world, "editor", [], []);
        harness.queryClient.setQueryDefaults(
          connectorServicesEnvironmentKey("env-a"),
          { gcTime: Infinity },
        );
        const path = person
          ? GITHUB_PATHS.unlink
          : GITHUB_PATHS.disconnect(world.accounts[0].linkId);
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
        if (person) {
          fireEvent.click(
            within(github).getByRole("button", { name: "Unlink" }),
          );
          fireEvent.click(
            within(await screen.findByRole("dialog")).getByRole("button", {
              name: "Unlink",
            }),
          );
        } else {
          fireEvent.click(
            within(github).getByRole("button", { name: "Disconnect octo-1" }),
          );
        }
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
          const { harness, showPage } = await refuseRemovalAfterUnmount(
            json(status, {}),
          );
          await deniedUnobservedRead(harness);

          showPage();

          expect(screen.getByTestId("env-a-view").textContent).toBe("refused");
        },
      );

      it(`keeps the unobserved env-a read for a 503, so a remount still shows the account to ${removal.toLowerCase()}`, async () => {
        const { showPage } = await refuseRemovalAfterUnmount(json(503, {}));

        showPage();

        expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
        expect(screen.queryByText(/Couldn't read/u)).toBeNull();
        expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
      });
    },
  );
});
