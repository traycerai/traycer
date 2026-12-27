import {
  pressConnect,
  type World,
  json,
  newWorld,
  environmentARead,
  deniedUnobservedRead,
  posts,
  githubServicesAnswer,
  mountGithub,
  mountGithubReturns,
  answerEnvironmentB,
  githubItem,
  accountItem,
} from "./environment-connectors-github-test-support";
import { choose, menuOf } from "./connector-list-test-support";
import {
  EnvironmentBPerson,
  EnvironmentAViewAllowed,
} from "./environment-connectors-github-probes";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { type TeamPageHarness } from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_PATHS,
  githubAccount,
  confirmDisconnect,
} from "./environment-connectors-support";
import { wireRefusal } from "./connector-return-runtime-test-support";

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
    expect(menuOf(await githubItem())).toContain("Use another account");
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
      choose(accountItem(github, "octo-1"), "Disconnect for Acme");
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
