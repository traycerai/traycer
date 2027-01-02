import {
  CONNECT_ANOTHER,
  newWorld,
  json,
  requestsTo,
  githubHeld,
  pressConnect,
  accountItem,
  answerWithAccounts,
  comeBack,
  mountGithubReturns,
  renderPage,
  renderServiceVisit,
  githubItem,
  spinningButtons,
  spinners,
} from "./environment-connectors-github-test-support";
import { choose, standingOf } from "./connector-list-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { openConnectorAuthorization } from "./environment-mcp-servers-test-support";
import {
  defaultSlackDisconnectedService,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_PATHS,
  githubAccount,
  githubRow,
  pageReadsUnderWay,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
} from "./connector-return-runtime-test-support";

describe("an account line's Reconnect", () => {
  const offAccount = (n: number) =>
    githubAccount(n, {
      status: "disconnected",
      statusReason: "github_reproving",
    });

  it("opens a suspended account's page on GitHub and starts nothing, also while another write is unanswered", async () => {
    const suspended = githubAccount(1, {
      status: "disconnected",
      statusReason: "github_installation_suspended",
    });
    const requested = githubAccount(2, {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
    });
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld([suspended, requested]),
      "editor",
      {},
    );
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cancelPath = GITHUB_PATHS.disconnect(requested.linkId);
    harness.cloudResponses.set(`POST ${cancelPath}`, () => held.promise);
    renderPage(harness);
    const github = await githubItem();

    choose(accountItem(github, "octo-2"), "Stop waiting");
    await waitFor(() =>
      expect(requestsTo(harness, "POST", cancelPath)).toHaveLength(1),
    );
    expect(githubHeld(github)).toBe(true);
    const unsuspend = within(accountItem(github, "octo-1")).getByRole(
      "button",
      {
        name: "Unsuspend on GitHub",
      },
    );
    expect(unsuspend).toHaveProperty("disabled", false);
    fireEvent.click(unsuspend);

    expect(openConnectorAuthorization).toHaveBeenCalledExactlyOnceWith(
      suspended.manageUrl,
      "account",
      null,
    );
    held.resolve(json(200, { status: "disconnected" }));
    await settled(harness);
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  const suspendedAccount = githubAccount(1, {
    status: "disconnected",
    statusReason: "github_installation_suspended",
  });

  it("shows a suspension lifted on GitHub once the person returns to the Connectors page", async () => {
    const { harness } = await mountGithubReturns(
      newWorld([suspendedAccount]),
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    const line = accountItem(github, "octo-1");
    const unsuspend = { name: "Unsuspend on GitHub" };
    await settled(harness);
    fireEvent.click(within(line).getByRole("button", unsuspend));
    expect(within(line).getByRole("status").textContent).toBe(
      "Suspended on GitHub",
    );

    answerWithAccounts(harness, [githubAccount(1, {})], false);
    fireEvent.focus(window);

    await waitFor(() =>
      expect(
        github.querySelector('[data-connector-status="GitHub"]')?.textContent,
      ).toBe("Connected"),
    );
    expect(within(github).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(github).queryByRole("button", unsuspend)).toBeNull();
  });

  it.each([
    {
      view: "GitHub's",
      catalogueId: "github",
      others: [],
      expectReady: () => {
        expect(screen.getByText("octo-1", { exact: true })).toBeTruthy();
      },
    },
    {
      view: "Slack's",
      catalogueId: "slack",
      others: [defaultSlackDisconnectedService()],
      expectReady: () => {
        expect(
          screen.getByRole("button", { name: "Continue in browser" }),
        ).toHaveProperty("disabled", false);
      },
    },
  ])(
    "a Connect view reads nothing on return while a GitHub account is suspended: $view view",
    async ({ catalogueId, others, expectReady }) => {
      // Keep window attention stable when the visit focuses its button. Otherwise
      // the focus event also refreshes the environment host list.
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { harness } = await mountGithubReturns(
        newWorld([suspendedAccount]),
        "editor",
        {},
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
        json(200, {
          connectors: [githubRow([suspendedAccount], false), ...others],
        }),
      );
      renderServiceVisit(harness, catalogueId);
      await waitFor(expectReady);
      await settled(harness);
      expectReady();

      fireEvent.focus(window);
      expect(pageReadsUnderWay(harness)).toBe(0);
    },
  );

  it("shows no spinner on a line whose account turns out suspended while its press is unanswered", async () => {
    const world = newWorld([offAccount(1)]);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const { harness } = await mountGithubReturns(world, "editor", {
      prepare: () => held.promise,
    });
    renderPage(harness);
    const github = await githubItem();
    const reconnect = within(accountItem(github, "octo-1")).getByRole(
      "button",
      {
        name: "Reconnect octo-1",
      },
    );
    fireEvent.click(reconnect);
    // The attempt it opens shows its progress on GitHub's line, not on a button.
    await waitFor(() => expect(spinners(github)).toHaveLength(1));
    expect(spinningButtons(github)).toEqual([]);

    world.accounts = [
      githubAccount(1, {
        status: "disconnected",
        statusReason: "github_installation_suspended",
      }),
    ];
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );

    // Opening GitHub takes no write slot, so only the line is freed.
    await waitFor(() =>
      expect(
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Unsuspend on GitHub",
        }),
      ).toHaveProperty("disabled", false),
    );
    // The attempt still holds GitHub's own actions.
    expect(
      within(github).queryByRole("button", { name: CONNECT_ANOTHER }),
    ).toBeNull();
    expect(spinningButtons(github)).toEqual([]);

    held.resolve(json(409, { code: "connector_app_update_required" }));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
  });

  it.each([
    {
      press: "a line's press",
      sent: "that account's link",
      line: "octo-2",
      linkId: offAccount(2).linkId,
    },
    {
      press: "the top button's press",
      sent: "no link",
      line: null,
      linkId: undefined,
    },
  ])("sends $sent with $press", async ({ line, linkId }) => {
    const accounts = [offAccount(1), offAccount(2)];
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld(accounts),
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();

    if (line === null) pressConnect(github);
    else choose(accountItem(github, line), `Reconnect ${line}`);
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    expect(wire.prepares()).toHaveLength(1);
    expect(wire.prepares()[0].body.selection).toHaveProperty(
      "github",
      linkId === undefined ? { trip: "connect" } : { trip: "connect", linkId },
    );
  });

  it("names the pressed line's account when the press is refused", async () => {
    const accounts = [offAccount(1), offAccount(2)];
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld(accounts),
      "editor",
      {
        attempt: (call, operation) =>
          operation === "redeem"
            ? wireEnvelope(
                call,
                {
                  kind: "refused",
                  reason: null,
                  code: "github_linked_not_owner",
                  linkedLogin: "main-user",
                },
                WIRE_PHASE_ID,
              )
            : null,
      },
    );
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(accountItem(github, "octo-2")).getByRole("button", {
        name: "Reconnect octo-2",
      }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    comeBack(wire.prepares()[0].attemptId);

    await waitFor(() =>
      expect(standingOf(github)).toBe(
        "Your linked GitHub account, @main-user, doesn't own octo-2. An owner can reconnect it, or you can change your linked account in Account settings.",
      ),
    );
  });
});
