import {
  APPROVED_ACCOUNT,
  CHANGED_LINE,
  DISCONNECTED_ACCOUNT,
  FAILED_LINE,
  RECEIPT,
  WAITING_ACCOUNT,
  WAITING_LINE,
  json,
  newWorld,
  rowOf,
  servicesReads,
  spinners,
  spinningButtons,
  topConnect,
  githubServicesAnswer,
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
import { describe, expect, it, onTestFinished } from "vitest";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { GithubFeedback } from "@/components/settings/environment/github-connector-row";
import {
  connectorKey,
  deliverConnectorReturn,
  refreshConnectorReturns,
  returnView,
  subscribeReturns,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import type { ConnectorAttemptRecord } from "@traycer-clients/shared/platform/connector-return";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { poolSource } from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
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
  readonly operation: "redeem" | "status" | "preview";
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

/** What the broker published for an install: its state, and whether it offered the relink. */
interface InstallSnapshot {
  readonly kind: string;
  readonly relink: boolean;
}

/**
 * Records, synchronously inside each broker publish, the state and `relink` of
 * env-a's GitHub install, so a `relink: true` that a nested publish clears
 * before React commits is still seen. Call it before the page mounts, so it
 * listens ahead of the page's own withdrawal.
 */
function watchInstall() {
  const key = connectorKey("env-a", "github", null);
  const snapshots: InstallSnapshot[] = [];
  const failed = Promise.withResolvers<void>();
  const stop = subscribeReturns(() => {
    const view = returnView(key);
    if (view === null) return;
    snapshots.push({ kind: view.state.kind, relink: view.relink });
    if (view.state.kind === "failed") failed.resolve();
  });
  onTestFinished(stop);
  return { snapshots, failed: failed.promise };
}

/** That the install failed, and that no publish along the way offered the relink. */
function expectNeverOffered(snapshots: readonly InstallSnapshot[]) {
  expect(snapshots.map((snapshot) => snapshot.kind)).toContain("failed");
  expect(snapshots.filter((snapshot) => snapshot.relink)).toEqual([]);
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
    // The offer itself starts nothing: one install attempt, no person link.
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(link).toHaveProperty("disabled", false);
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
    // The failed line and the offer are gone while the person link waits,
    // and the Connect nobody pressed shows no progress.
    expect(within(github).queryByText(FAILED_LINE)).toBeNull();
    expect(linkButtons(github)).toEqual([]);
    expect(spinningButtons(github)).toEqual([]);
  });

  it("holds Link my account disabled while the read that follows the failure refreshes, then sends one person-link prepare", async () => {
    const { world, harness, wire, runtime } = await mountAnswering({
      accounts: [],
      personLinked: false,
      operation: "redeem",
      result: MISMATCH,
    });
    renderPage(harness);
    const github = await githubItem();
    await waitFor(() => expect(topConnect(github).textContent).toBe("Connect"));
    fireEvent.click(topConnect(github));
    await awaitLaunch(runtime);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      () => held.promise,
    );

    returnFromBrowser(wire);

    const link = await within(github).findByRole("button", { name: LINK });
    expect(link).toHaveProperty("disabled", true);
    const sent = harness.cloudRequests.length;
    fireEvent.click(link);
    await act(() => Promise.resolve());
    expect(harness.cloudRequests).toHaveLength(sent);
    expect(wire.prepares()).toHaveLength(1);

    held.resolve(githubServicesAnswer(world.accounts, world));

    await waitFor(() => expect(link).toHaveProperty("disabled", false));
    fireEvent.click(link);
    await waitFor(() => expect(wire.prepares()).toHaveLength(2));
    await waitFor(() => expect(wire.starts()).toHaveLength(2));
    expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
    expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
      "install",
      "person-link",
    ]);
    expect(within(github).queryByText(CHANGED_LINE)).toBeNull();
  });

  it.each([
    { state: "zero accounts", accounts: [], connects: 1 },
    { state: "an approved account", accounts: [APPROVED_ACCOUNT], connects: 2 },
  ])(
    "replaces the failed line and the recovery Link with the person link's own waiting status and one spinner outside every button while its prepare is held, beside $state",
    async ({ accounts, connects }) => {
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const { harness, wire, runtime } = await mountGithubReturns(
        newWorld(accounts),
        "editor",
        {
          attempt: (call, operation) =>
            operation === "redeem"
              ? wireEnvelope(call, MISMATCH, WIRE_PHASE_ID)
              : null,
          prepare: (call) =>
            call.body.purpose === "person-link" ? held.promise : null,
        },
      );
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(topConnect(github));
      await awaitLaunch(runtime);
      returnFromBrowser(wire);
      expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      fireEvent.click(within(github).getByRole("button", { name: LINK }));

      await waitFor(() => expect(wire.prepares()).toHaveLength(2));
      expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
        "install",
        "person-link",
      ]);
      expect(linkButtons(github)).toEqual([]);
      expect(within(github).queryByText(FAILED_LINE)).toBeNull();
      expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
      const progress = spinners(github);
      expect(progress).toHaveLength(1);
      expect(progress.at(0)?.closest("button")).toBeNull();
      expect(spinningButtons(github)).toEqual([]);
      const connectButtons = within(github).getAllByRole("button", {
        name: "Connect",
      });
      expect(connectButtons).toHaveLength(connects);
      for (const button of connectButtons)
        expect(button).toHaveProperty("disabled", true);

      held.resolve(json(409, { code: "connector_app_update_required" }));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    },
  );

  it("offers no Link my account after a manual-code preview answers the mismatch, though the wire carries the linked login", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [],
      personLinked: false,
      operation: "preview",
      result: { ...MISMATCH, linkedLogin: "octo-1" },
    });
    renderPage(harness);
    const github = await githubItem();
    await waitFor(() => expect(topConnect(github).textContent).toBe("Connect"));
    fireEvent.click(topConnect(github));
    await awaitLaunch(runtime);

    fireEvent.click(
      await within(github).findByRole("button", { name: "Enter return code" }),
    );
    fireEvent.change(within(github).getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });

    expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(
      wire.attemptCalls().filter((call) => call.operation === "preview"),
    ).toHaveLength(1);
    expect(linkButtons(github)).toEqual([]);
    expect(wire.prepares()).toHaveLength(1);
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

  it("drops Link my account when the editor's role becomes viewer while the mismatch is open, and does not bring it back with the role", async () => {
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

    view.rerender(pageAs("editor"));

    // The failed Connect is back, but its offer was withdrawn for good.
    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(linkButtons(document.body)).toEqual([]);
    expect(wire.prepares()).toHaveLength(1);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);
  });

  it("does not offer Link my account for a mismatch that answers after the editor became a viewer, once the role returns", async () => {
    const release = Promise.withResolvers<undefined>();
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld([]),
      "editor",
      {
        attempt: (call, operation) =>
          operation === "redeem"
            ? release.promise.then(() =>
                wireEnvelope(call, MISMATCH, WIRE_PHASE_ID),
              )
            : null,
      },
    );
    const watch = watchInstall();
    const view = render(pageAs("editor"), { wrapper: harness.Wrapper });
    const github = await githubItem();
    await waitFor(() => expect(topConnect(github).textContent).toBe("Connect"));
    fireEvent.click(topConnect(github));
    await awaitLaunch(runtime);
    returnFromBrowser(wire);
    await waitFor(() =>
      expect(wire.attemptCalls().map((call) => call.operation)).toEqual([
        "redeem",
      ]),
    );

    view.rerender(pageAs("viewer"));
    release.resolve(undefined);

    // The claim answers while the person is a viewer: the attempt failed, and
    // the offer it would have made was withdrawn before it existed.
    await watch.failed;
    expect(returnView(connectorKey("env-a", "github", null))?.relink).toBe(
      false,
    );
    expect(linkButtons(document.body)).toEqual([]);

    view.rerender(pageAs("editor"));

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(linkButtons(document.body)).toEqual([]);
    // No publish ever carried the offer, not even for a moment.
    expectNeverOffered(watch.snapshots);
    expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
      "install",
    ]);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);
  });

  it("does not offer Link my account for a mismatch that settles an install restored after the viewer's page was up, once the role returns", async () => {
    const attemptId = "55555555-5555-4555-8555-555555555555";
    const world = newWorld([]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {
        attempt: (call, operation) =>
          operation === "redeem"
            ? wireEnvelope(call, MISMATCH, WIRE_PHASE_ID)
            : null,
      },
    );
    const watch = watchInstall();
    const view = render(pageAs("viewer"), { wrapper: harness.Wrapper });
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(0));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const key = connectorKey("env-a", "github", null);
    // The viewer's page is up and its effect has run: no Connection exists yet.
    expect(returnView(key)).toBeNull();
    const stored: ConnectorAttemptRecord = {
      environmentId: "env-a",
      provider: "github",
      attemptId,
      verifier: "E".repeat(43),
      selection: githubSelection(rowOf(world), "events"),
      phaseId: WIRE_PHASE_ID,
      expiresAtMs: Date.now() + 600_000,
      copies: 0,
    };
    wire.serve(attemptId, "github");
    await runtime.persist(stored);

    // The platform delivers the browser's return to this window, which owns
    // nothing: the mount restores the stored attempt, then claims with it.
    act(() => {
      runtime.receive({ attemptId, receipt: RECEIPT });
    });

    await watch.failed;
    expect(returnView(key)?.relink).toBe(false);
    expect(linkButtons(document.body)).toEqual([]);

    view.rerender(pageAs("editor"));

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(linkButtons(document.body)).toEqual([]);
    expectNeverOffered(watch.snapshots);
    expect(wire.prepares()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it.each([
    { how: "the same page regains the editor role", fresh: false },
    {
      how: "a fresh page opens as an editor after the viewer's was left",
      fresh: true,
    },
  ])(
    "does not offer Link my account for a mismatch that settles while the first connector read is held, once $how and the read lands",
    async ({ fresh }) => {
      const attemptId = "66666666-6666-4666-8666-666666666666";
      const world = newWorld([]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        {
          attempt: (call, operation) =>
            operation === "redeem"
              ? wireEnvelope(call, MISMATCH, WIRE_PHASE_ID)
              : null,
        },
      );
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      harness.cloudResponses.set(
        `GET ${CONNECTOR_SERVICES_PATH}`,
        () => held.promise,
      );
      const watch = watchInstall();
      const view = render(pageAs("viewer"), { wrapper: harness.Wrapper });
      await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(0));
      const key = connectorKey("env-a", "github", null);
      expect(returnView(key)).toBeNull();
      wire.serve(attemptId, "github");
      await runtime.persist({
        environmentId: "env-a",
        provider: "github",
        attemptId,
        verifier: "E".repeat(43),
        selection: githubSelection(rowOf(world), "events"),
        phaseId: WIRE_PHASE_ID,
        expiresAtMs: Date.now() + 600_000,
        copies: 0,
      });

      act(() => {
        runtime.receive({ attemptId, receipt: RECEIPT });
      });

      // The install settles while no GitHub row has been read, so only the
      // page itself can have withdrawn the offer.
      await watch.failed;
      expect(returnView(key)?.relink).toBe(false);
      expect(harness.queryClient.isFetching()).toBeGreaterThan(0);

      if (fresh) {
        view.unmount();
        render(pageAs("editor"), { wrapper: harness.Wrapper });
      } else {
        view.rerender(pageAs("editor"));
      }
      held.resolve(githubServicesAnswer(world.accounts, world));

      expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
      const github = await githubItem();
      await waitFor(() =>
        expect(topConnect(github).textContent).toBe("Connect"),
      );
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      expect(linkButtons(document.body)).toEqual([]);
      expectNeverOffered(watch.snapshots);
      expect(wire.prepares()).toEqual([]);
      expect(runtime.opened).toEqual([]);
    },
  );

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
  const FAILED_INSTALL: ReturnView = {
    github: true,
    key: "github-install",
    name: "GitHub",
    phase: 1,
    state: { kind: "failed" },
    busy: false,
    exhausted: false,
    copyLimit: false,
    line: FAILED_LINE,
    relink: true,
  };

  function connectionOf(input: {
    readonly accounts: readonly GithubConnectorAccount[] | null;
    readonly busy: boolean;
    readonly isFetching: boolean;
    readonly link: () => void;
  }): GithubConnection {
    return {
      row:
        input.accounts === null ? undefined : githubRow(input.accounts, false),
      isFetching: input.isFetching,
      busy: input.busy,
      waiting: false,
      opener: null,
      message: null,
      install: FAILED_INSTALL,
      person: null,
      connect: () => undefined,
      link: input.link,
      unlink: () => undefined,
      disconnect: () => undefined,
    };
  }

  it("shows Link my account beside the failed line when every condition holds", () => {
    render(
      <GithubFeedback
        connection={connectionOf({
          accounts: [],
          busy: false,
          isFetching: false,
          link: () => undefined,
        })}
        relink={() => undefined}
      />,
    );

    expect(screen.getByText(FAILED_LINE)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: LINK })).toHaveLength(1);
  });

  /** A feedback surface that must show the failed line and no Link. */
  interface WithoutLink {
    readonly title: string;
    readonly accounts: readonly GithubConnectorAccount[] | null;
    readonly marker: (() => void) | null;
  }

  const WITHOUT_LINK: readonly WithoutLink[] = [
    { title: "the surface does not allow it", accounts: [], marker: null },
    {
      title: "a connected account sits beside a waiting one",
      accounts: [
        githubAccount(1, {}),
        githubAccount(2, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
      ],
      marker: (): void => undefined,
    },
    {
      title: "the row has not been read",
      accounts: null,
      marker: (): void => undefined,
    },
  ];

  it.each(WITHOUT_LINK)(
    "shows the failed line and no Link my account when $title",
    ({ accounts, marker }) => {
      render(
        <GithubFeedback
          connection={connectionOf({
            accounts,
            busy: false,
            isFetching: false,
            link: () => undefined,
          })}
          relink={marker}
        />,
      );

      expect(screen.getByText(FAILED_LINE)).toBeTruthy();
      expect(screen.queryByRole("button", { name: LINK })).toBeNull();
    },
  );

  it("marks the person press and calls link once for one press", () => {
    const calls: string[] = [];
    render(
      <GithubFeedback
        connection={connectionOf({
          accounts: [],
          busy: false,
          isFetching: false,
          link: () => calls.push("link"),
        })}
        relink={() => calls.push("mark")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: LINK }));

    expect(calls).toEqual(["mark", "link"]);
  });

  it.each([
    { title: "the connection is busy", busy: true, isFetching: false },
    { title: "the services read is refreshing", busy: false, isFetching: true },
  ])(
    "disables Link my account while $title, and marks and calls nothing",
    ({ busy, isFetching }) => {
      const calls: string[] = [];
      render(
        <GithubFeedback
          connection={connectionOf({
            accounts: [],
            busy,
            isFetching,
            link: () => calls.push("link"),
          })}
          relink={() => calls.push("mark")}
        />,
      );
      const button = screen.getByRole("button", { name: LINK });

      fireEvent.click(button);

      expect(button).toHaveProperty("disabled", true);
      expect(calls).toEqual([]);
    },
  );
});
