import {
  APPROVED_ACCOUNT,
  DISCONNECTED_ACCOUNT,
  FAILED_LINE,
  RECEIPT,
  WAITING_ACCOUNT,
  WAITING_LINE,
  newWorld,
  rowOf,
  topConnect,
  mountGithubReturns,
  renderPage,
  renderVisit,
  githubItem,
} from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { GithubFeedback } from "@/components/settings/environment/github-connector-row";
import {
  deliverConnectorReturn,
  refreshConnectorReturns,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { poolSource } from "./team-configuration-test-support";
import {
  githubAccount,
  githubRow,
  githubSelection,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
  type ConnectorReturnWire,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";

const LINK = "Link my account";
const UNLINK = "Unlink";
const OWNER_LINE =
  "Only an owner of this account on GitHub can connect it here.";
const MISMATCH_LINE =
  "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.";

const MISMATCH = {
  kind: "refused",
  code: "github_identity_mismatch",
  reason: null,
} as const;

function linkButtons(scope: HTMLElement) {
  return within(scope).queryAllByRole("button", { name: LINK });
}

/** The editor's page over `accounts`, whose answer to `operation` is `result`. */
async function mountAnswering(input: {
  readonly accounts: readonly GithubConnectorAccount[];
  readonly personLinked: boolean;
  readonly operation: "redeem" | "status";
  readonly result: unknown;
}) {
  const world = newWorld([...input.accounts]);
  world.personLinked = input.personLinked;
  const mounted = await mountGithubReturns(world, "editor", {
    attempt: (call, operation) =>
      operation === input.operation
        ? wireEnvelope(call, input.result, WIRE_PHASE_ID)
        : null,
  });
  return { world, ...mounted };
}

async function awaitLaunch(runtime: ConnectorRuntimeFixture) {
  await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
}

/** Hands the system browser's receipt to the one attempt the page prepared. */
function returnFromBrowser(wire: ConnectorReturnWire) {
  const attemptId = wire.prepares().at(0)?.attemptId;
  if (attemptId === undefined || attemptId === null)
    throw new Error("No attempt was prepared.");
  act(() => {
    deliverConnectorReturn({ attemptId, receipt: RECEIPT });
  });
}

/** The browser's focus brings the app back and reads each attempt's status. */
function refreshFromFocus() {
  act(() => {
    refreshConnectorReturns();
  });
}

/** The page under the configuration source of a team member with `role`. */
function pageAs(role: "editor" | "viewer") {
  return (
    <ConfigurationSourceContext.Provider value={poolSource(role)}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>
  );
}

describe("the relink offer on the Connectors page", () => {
  it("takes an editor from zero rows through Connect and a login-less identity mismatch to one Link my account, and starts the person link only when it is pressed", async () => {
    const { world, harness, wire, runtime } = await mountAnswering({
      accounts: [],
      personLinked: false,
      operation: "redeem",
      result: MISMATCH,
    });
    renderPage(harness);
    const github = await githubItem();
    // No account is connected and the viewer is not linked, so nothing offers a link yet.
    await waitFor(() => expect(topConnect(github).textContent).toBe("Connect"));
    expect(linkButtons(github)).toEqual([]);

    fireEvent.click(topConnect(github));
    await awaitLaunch(runtime);
    returnFromBrowser(wire);

    expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
    const link = await within(github).findByRole("button", { name: LINK });
    expect(linkButtons(github)).toEqual([link]);
    expect(link).toHaveProperty("disabled", false);
    // The offer itself starts nothing: one install attempt, no person link.
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
      "install",
    ]);
    expect(wire.starts()).toHaveLength(1);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);

    fireEvent.click(link);

    await waitFor(() => expect(wire.prepares()).toHaveLength(2));
    const person = wire.prepares().at(1);
    expect(person?.body).toMatchObject({
      purpose: "person-link",
      selection: githubSelection(rowOf(world), "person"),
    });
    await waitFor(() => expect(wire.starts()).toHaveLength(2));
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
    // The failed line and the offer are gone while the person link waits.
    expect(within(github).queryByText(FAILED_LINE)).toBeNull();
    expect(linkButtons(github)).toEqual([]);
  });

  it.each([
    { state: "a request waiting for an owner", accounts: [WAITING_ACCOUNT] },
    { state: "an approved account", accounts: [APPROVED_ACCOUNT] },
    { state: "a disconnected account", accounts: [DISCONNECTED_ACCOUNT] },
  ])(
    "offers Link my account after the mismatch beside $state, as nothing is connected",
    async ({ accounts }) => {
      const { harness, wire, runtime } = await mountAnswering({
        accounts,
        personLinked: false,
        operation: "redeem",
        result: MISMATCH,
      });
      renderPage(harness);
      const github = await githubItem();
      expect(linkButtons(github)).toEqual([]);

      fireEvent.click(topConnect(github));
      await awaitLaunch(runtime);
      returnFromBrowser(wire);

      expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
      expect(
        await within(github).findAllByRole("button", { name: LINK }),
      ).toHaveLength(1);
    },
  );

  it.each([
    {
      title: "an account is connected, which already offers Link my account",
      accounts: [githubAccount(1, {})],
      personLinked: false,
      operation: "redeem",
      arrive: returnFromBrowser,
      result: MISMATCH,
      line: FAILED_LINE,
      links: 1,
      unlinks: 0,
    },
    {
      title: "the viewer is linked",
      accounts: [],
      personLinked: true,
      operation: "redeem",
      arrive: returnFromBrowser,
      result: MISMATCH,
      line: FAILED_LINE,
      links: 0,
      unlinks: 1,
    },
    {
      title: "the refusal names the linked login",
      accounts: [],
      personLinked: false,
      operation: "redeem",
      arrive: returnFromBrowser,
      result: { ...MISMATCH, linkedLogin: "octo-1" },
      line: MISMATCH_LINE,
      links: 0,
      unlinks: 0,
    },
    {
      title: "GitHub refused for another reason",
      accounts: [],
      personLinked: false,
      operation: "redeem",
      arrive: returnFromBrowser,
      result: {
        kind: "refused",
        code: "github_owner_required",
        reason: null,
      },
      line: OWNER_LINE,
      links: 0,
      unlinks: 0,
    },
    {
      title: "only a status read carries the refusal",
      accounts: [],
      personLinked: false,
      operation: "status",
      arrive: refreshFromFocus,
      result: MISMATCH,
      line: FAILED_LINE,
      links: 0,
      unlinks: 0,
    },
  ] as const)(
    "shows the failed line without a second Link my account when $title",
    async ({
      accounts,
      personLinked,
      operation,
      arrive,
      result,
      line,
      links,
      unlinks,
    }) => {
      const { harness, wire, runtime } = await mountAnswering({
        accounts,
        personLinked,
        operation,
        result,
      });
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(topConnect(github));
      await awaitLaunch(runtime);

      arrive(wire);

      expect(await within(github).findByText(line)).toBeTruthy();
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      expect(linkButtons(github)).toHaveLength(links);
      expect(
        within(github).queryAllByRole("button", { name: UNLINK }),
      ).toHaveLength(unlinks);
      expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
        "install",
      ]);
    },
  );

  it("drops Link my account when the editor's role becomes viewer while the mismatch is open", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [],
      personLinked: false,
      operation: "redeem",
      result: MISMATCH,
    });
    const view = render(pageAs("editor"), { wrapper: harness.Wrapper });
    const github = await githubItem();
    await waitFor(() => expect(topConnect(github).textContent).toBe("Connect"));
    fireEvent.click(topConnect(github));
    await awaitLaunch(runtime);
    returnFromBrowser(wire);
    expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
    expect(
      await within(github).findAllByRole("button", { name: LINK }),
    ).toHaveLength(1);

    view.rerender(pageAs("viewer"));

    await waitFor(() => expect(linkButtons(document.body)).toEqual([]));
    // A viewer owns no install view, so the failed line goes with the offer.
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    expect(wire.prepares()).toHaveLength(1);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);
  });

  it("offers no Link my account on a focused Connect visit after the same mismatch", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [],
      personLinked: false,
      operation: "redeem",
      result: MISMATCH,
    });
    renderVisit(harness);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await awaitLaunch(runtime);

    returnFromBrowser(wire);

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: LINK })).toBeNull();
    expect(wire.prepares()).toHaveLength(1);
  });
});

describe("GithubFeedback", () => {
  function failedInstall(relink: boolean): ReturnView {
    return {
      github: true,
      key: "github-install",
      name: "GitHub",
      phase: 1,
      state: { kind: "failed" },
      busy: false,
      exhausted: false,
      copyLimit: false,
      line: FAILED_LINE,
      relink,
    };
  }

  function connectionOf(input: {
    readonly accounts: readonly GithubConnectorAccount[] | null;
    readonly personLinked: boolean;
    readonly relink: boolean;
    readonly busy: boolean;
    readonly link: () => void;
  }): GithubConnection {
    return {
      row:
        input.accounts === null
          ? undefined
          : githubRow(input.accounts, input.personLinked),
      isFetching: false,
      busy: input.busy,
      waiting: false,
      opener: null,
      message: null,
      install: failedInstall(input.relink),
      person: null,
      connect: () => undefined,
      link: input.link,
      unlink: () => undefined,
      disconnect: () => undefined,
    };
  }

  const OFFERED = {
    prop: true,
    accounts: [] as readonly GithubConnectorAccount[] | null,
    personLinked: false,
    relink: true,
  };

  it("shows Link my account beside the failed line when every condition holds", () => {
    render(
      <GithubFeedback
        connection={connectionOf({
          accounts: [],
          personLinked: false,
          relink: true,
          busy: false,
          link: () => undefined,
        })}
        relink
      />,
    );

    expect(screen.getByText(FAILED_LINE)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: LINK })).toHaveLength(1);
  });

  it.each([
    { title: "the surface does not allow it", ...OFFERED, prop: false },
    {
      title: "a connected account sits beside a waiting one",
      ...OFFERED,
      accounts: [
        githubAccount(1, {}),
        githubAccount(2, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
      ],
    },
    { title: "the row has not been read", ...OFFERED, accounts: null },
  ])(
    "shows the failed line and no Link my account when $title",
    ({ prop, accounts, personLinked, relink }) => {
      render(
        <GithubFeedback
          connection={connectionOf({
            accounts,
            personLinked,
            relink,
            busy: false,
            link: () => undefined,
          })}
          relink={prop}
        />,
      );

      expect(screen.getByText(FAILED_LINE)).toBeTruthy();
      expect(screen.queryByRole("button", { name: LINK })).toBeNull();
    },
  );

  it("calls link once for one press", () => {
    const link = vi.fn<() => void>();
    render(
      <GithubFeedback
        connection={connectionOf({
          accounts: [],
          personLinked: false,
          relink: true,
          busy: false,
          link,
        })}
        relink
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: LINK }));

    expect(link).toHaveBeenCalledTimes(1);
  });

  it("disables Link my account while the connection is busy, and calls nothing", () => {
    const link = vi.fn<() => void>();
    render(
      <GithubFeedback
        connection={connectionOf({
          accounts: [],
          personLinked: false,
          relink: true,
          busy: true,
          link,
        })}
        relink
      />,
    );
    const button = screen.getByRole("button", { name: LINK });

    fireEvent.click(button);

    expect(button).toHaveProperty("disabled", true);
    expect(link).not.toHaveBeenCalled();
  });
});
