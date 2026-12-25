import {
  APPROVED_ACCOUNT,
  CHANGED_WHILE_CONNECTING_LINE,
  OTHER_USER_LINE,
  FAILED_LINE,
  DISCONNECTED_ACCOUNT,
  RECEIPT,
  WAITING_ACCOUNT,
  WAITING_LINE,
  json,
  newWorld,
  rowOf,
  servicesReads,
  type World,
  spinners,
  spinningButtons,
  githubHeld,
  pressConnect,
  troubleItems,
  githubServicesAnswer,
  mountGithubBoundary,
  mountGithubReturns,
  renderPage,
  renderVisit,
  githubItem,
  accountItem,
} from "./environment-connectors-github-test-support";
import {
  choose,
  isTile,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  ConfigurationSourceBoundary,
  type CloudConfigurationTarget,
} from "@/components/settings/environment/configuration-source-boundary";
import {
  connectorKey,
  deliverConnectorReturn,
  ownedAttempts,
  refreshConnectorReturns,
  returnView,
  subscribeReturns,
} from "@/components/settings/environment/connector-return-broker";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type {
  EnvironmentDescriptorV11,
  EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  poolSource,
  requireTeamHostBinding,
  requireTeamHostClient,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_PATHS,
  githubAccount,
  githubSelection,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  type ConnectorReturnWire,
  type ConnectorRuntimeFixture,
  type WireCall,
} from "./connector-return-runtime-test-support";

const OWNER_LINE = "Only an owner can connect it";
const MISMATCH_LINE = "Sign in to GitHub as octo-1";

const WAITING_ACCOUNT_TWO = githubAccount(2, {
  status: "awaiting_approval",
  statusReason: "github_install_requested",
});

const MISMATCH = {
  kind: "refused",
  code: "github_identity_mismatch",
  reason: null,
} as const;

/** What a failed Connect's row offers where nobody else has to act. */
const FAILED_ACTIONS = ["Try again", "Dismiss"];

/** GitHub's row, once its tile has given way to one. */
async function githubRowItem(): Promise<HTMLElement> {
  return waitFor(async () => {
    const github = await githubItem();
    expect(isTile(github)).toBe(false);
    return github;
  });
}

/** Waits for GitHub's row to say `line`, offering exactly `actions`. */
async function failedRow(
  line: string,
  actions: readonly string[],
): Promise<HTMLElement> {
  expect(await screen.findByText(line)).toBeTruthy();
  const row = await githubRowItem();
  await waitForOffer(() => expect(offeredBy(row)).toEqual(actions));
  return row;
}

/** Presses Try again on the failed row, twice before it can redraw. */
function pressTryAgain(row: HTMLElement): void {
  const again = within(row).getByRole("button", { name: "Try again" });
  fireEvent.click(again);
  fireEvent.click(again);
}

/** The editor's page over `accounts`, whose answer to `operation` is `result`. */
async function mountAnswering(input: {
  readonly accounts: readonly GithubConnectorAccount[];
  readonly operation: "redeem" | "status" | "preview";
  readonly result: unknown;
}) {
  const world = newWorld([...input.accounts]);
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

/**
 * Settles once env-a's GitHub install fails, on a page or off it. Call it before
 * the page mounts.
 */
function watchInstall() {
  const key = connectorKey("env-a", "github", null);
  const failed = Promise.withResolvers<void>();
  const stop = subscribeReturns(() => {
    if (returnView(key)?.state.kind === "failed") failed.resolve();
  });
  onTestFinished(stop);
  return { failed: failed.promise };
}

/**
 * An install an earlier window saved, handed back by the browser to a window
 * that owns nothing: the mount restores it, then claims with the receipt.
 */
async function deliverSavedInstall(input: {
  readonly world: World;
  readonly wire: ConnectorReturnWire;
  readonly runtime: ConnectorRuntimeFixture;
  readonly attemptId: string;
}) {
  const { world, wire, runtime, attemptId } = input;
  wire.serve(attemptId, "github");
  await runtime.persist({
    environmentId: "env-a",
    provider: "github",
    attemptId,
    verifier: "E".repeat(43),
    selection: githubSelection(rowOf(world)),
    phaseId: WIRE_PHASE_ID,
    expiresAtMs: Date.now() + 600_000,
    copies: 0,
  });
  act(() => {
    runtime.receive({ attemptId, receipt: RECEIPT });
  });
}

describe("a failed GitHub Connect on the Connectors page", () => {
  it("takes an editor from zero rows through Connect and a login-less identity mismatch to Try again and Dismiss, and starts one more attempt for two presses", async () => {
    const { world, harness, wire, runtime } = await mountAnswering({
      accounts: [],
      operation: "redeem",
      result: MISMATCH,
    });
    renderPage(harness);
    const github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));

    pressConnect(github);
    await awaitLaunch(runtime);
    returnFromBrowser(wire);

    const row = await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    // The failed row starts nothing by itself.
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);

    pressTryAgain(row);

    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(wire.prepares()).toHaveLength(2);
    expect(wire.starts()).toHaveLength(2);
    expect(wire.prepares().at(1)?.body).toMatchObject({
      purpose: "install",
      selection: githubSelection(rowOf(world)),
    });
    const waiting = await githubRowItem();
    expect(await within(waiting).findByText(WAITING_LINE)).toBeTruthy();
    expect(within(waiting).queryByText(OTHER_USER_LINE)).toBeNull();
    expect(spinningButtons(waiting)).toEqual([]);
  });

  it("sends one more prepare for a Try again pressed while the read that follows the failure refreshes", async () => {
    const { world, harness, wire, runtime } = await mountAnswering({
      accounts: [],
      operation: "redeem",
      result: MISMATCH,
    });
    renderPage(harness);
    const github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));
    pressConnect(github);
    await awaitLaunch(runtime);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      () => held.promise,
    );
    returnFromBrowser(wire);
    const row = await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);

    pressTryAgain(row);
    held.resolve(githubServicesAnswer(world.accounts, world));

    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(wire.prepares()).toHaveLength(2);
    expect(wire.starts()).toHaveLength(2);
    expect(screen.queryByText(CHANGED_WHILE_CONNECTING_LINE)).toBeNull();
  });

  it.each([
    { state: "zero accounts", accounts: [], connects: 0 },
    { state: "an approved account", accounts: [APPROVED_ACCOUNT], connects: 1 },
  ])(
    "replaces the failed line with the next attempt's status and one spinner outside every button while its prepare is held, beside $state",
    async ({ accounts, connects }) => {
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      let prepares = 0;
      const { harness, wire, runtime } = await mountGithubReturns(
        newWorld(accounts),
        "editor",
        {
          attempt: (call, operation) =>
            operation === "redeem"
              ? wireEnvelope(call, MISMATCH, WIRE_PHASE_ID)
              : null,
          prepare: () => {
            prepares += 1;
            return prepares > 1 ? held.promise : null;
          },
        },
      );
      renderPage(harness);
      let github = await githubItem();
      pressConnect(github);
      github = await githubRowItem();
      await awaitLaunch(runtime);
      returnFromBrowser(wire);
      const row = await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      pressTryAgain(row);

      await waitFor(() => expect(wire.prepares()).toHaveLength(2));
      github = await githubRowItem();
      expect(await within(github).findByText("Opening GitHub")).toBeTruthy();
      expect(within(github).queryByText(OTHER_USER_LINE)).toBeNull();
      const progress = spinners(github);
      expect(progress).toHaveLength(1);
      expect(progress.at(0)?.closest("button")).toBeNull();
      expect(spinningButtons(github)).toEqual([]);
      // Only an account's own Connect is left, and it is held.
      const connectButtons = within(github).queryAllByRole("button", {
        name: "Connect",
      });
      expect(connectButtons).toHaveLength(connects);
      for (const button of connectButtons)
        expect(button).toHaveProperty("disabled", true);

      held.resolve(json(409, { code: "connector_app_update_required" }));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    },
  );

  it("drops the failed row once another write of GitHub's starts, and holds GitHub's menu until it ends", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [WAITING_ACCOUNT],
      operation: "redeem",
      result: MISMATCH,
    });
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(WAITING_ACCOUNT.linkId)}`,
      () => held.promise,
    );
    renderPage(harness);
    const github = await githubItem();
    pressConnect(github);
    await awaitLaunch(runtime);
    returnFromBrowser(wire);
    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    choose(accountItem(github, "octo-1"), "Cancel request");

    await waitFor(() => expect(githubHeld(github)).toBe(true));
    expect(within(github).queryByText(OTHER_USER_LINE)).toBeNull();
    fireEvent.keyDown(
      within(github).getByRole("button", { name: "More for GitHub" }),
      { key: "Enter" },
    );
    expect(screen.queryByRole("menuitem")).toBeNull();
    expect(wire.prepares()).toHaveLength(1);

    held.resolve(json(409, { code: "connector_app_update_required" }));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
  });

  it("shows the failed row after a manual-code preview answers the mismatch, and never the login the wire carries", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [],
      operation: "preview",
      result: { ...MISMATCH, linkedLogin: "octo-1" },
    });
    renderPage(harness);
    let github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));
    pressConnect(github);
    github = await githubRowItem();
    await awaitLaunch(runtime);

    await within(github).findByRole("button", { name: "Having trouble?" });
    const enter = troubleItems(github).find(
      (item) => item.textContent === "Enter return code",
    );
    if (enter === undefined) throw new Error("No return code to enter.");
    fireEvent.click(enter);
    fireEvent.change(within(github).getByLabelText("Return code"), {
      target: { value: "abcd-efgh" },
    });

    expect(await within(github).findByText(OTHER_USER_LINE)).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(
      wire.attemptCalls().filter((call) => call.operation === "preview"),
    ).toHaveLength(1);
    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    expect(screen.queryByText(MISMATCH_LINE)).toBeNull();
    expect(wire.prepares()).toHaveLength(1);
  });

  it.each([
    { state: "a request waiting for an owner", accounts: [WAITING_ACCOUNT] },
    { state: "an approved account", accounts: [APPROVED_ACCOUNT] },
    { state: "a disconnected account", accounts: [DISCONNECTED_ACCOUNT] },
  ])(
    "shows exactly Try again and Dismiss on the failed row beside $state",
    async ({ accounts }) => {
      const { harness, wire, runtime } = await mountAnswering({
        accounts,
        operation: "redeem",
        result: MISMATCH,
      });
      renderPage(harness);
      const github = await githubItem();

      pressConnect(github);
      await awaitLaunch(runtime);
      returnFromBrowser(wire);

      await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    },
  );

  it.each([
    {
      title: "no login is named beside a connected account",
      accounts: [githubAccount(1, {}), WAITING_ACCOUNT_TWO],
      operation: "redeem",
      arrive: returnFromBrowser,
      result: MISMATCH,
      line: OTHER_USER_LINE,
      actions: FAILED_ACTIONS,
    },
    {
      title: "the refusal names the linked login",
      accounts: [],
      operation: "redeem",
      arrive: returnFromBrowser,
      result: { ...MISMATCH, linkedLogin: "octo-1" },
      line: MISMATCH_LINE,
      actions: FAILED_ACTIONS,
    },
    {
      title: "GitHub asks for an owner",
      accounts: [],
      operation: "redeem",
      arrive: returnFromBrowser,
      result: {
        kind: "refused",
        code: "github_owner_required",
        reason: null,
      },
      line: OWNER_LINE,
      actions: ["Copy message", "Try again", "Dismiss"],
    },
    {
      title: "only a status read carries the refusal",
      accounts: [],
      operation: "status",
      arrive: refreshFromFocus,
      result: MISMATCH,
      line: OTHER_USER_LINE,
      actions: FAILED_ACTIONS,
    },
  ] as const)(
    "says why on the failed row when $title",
    async ({ accounts, operation, arrive, result, line, actions }) => {
      const { harness, wire, runtime } = await mountAnswering({
        accounts,
        operation,
        result,
      });
      renderPage(harness);
      const github = await githubItem();
      pressConnect(github);
      await awaitLaunch(runtime);

      arrive(wire);

      await failedRow(line, actions);
      expect(wire.prepares()).toHaveLength(1);
    },
  );

  it("takes the failed row from a person who becomes a viewer, and shows it again with the role", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [],
      operation: "redeem",
      result: MISMATCH,
    });
    const view = render(pageAs("editor"), { wrapper: harness.Wrapper });
    let github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));
    pressConnect(github);
    github = await githubRowItem();
    await awaitLaunch(runtime);
    returnFromBrowser(wire);
    expect(await within(github).findByText(OTHER_USER_LINE)).toBeTruthy();
    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);

    view.rerender(pageAs("viewer"));

    // A viewer owns no install view, so the failed line goes.
    await waitFor(() => expect(screen.queryByText(OTHER_USER_LINE)).toBeNull());
    expect(
      screen.queryByRole("button", { name: "More for GitHub" }),
    ).toBeNull();

    view.rerender(pageAs("editor"));

    // The failed Connect is back, and nothing was sent for it.
    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    expect(wire.prepares()).toHaveLength(1);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);
  });

  it("shows a failure that answers after the editor became a viewer only once the role returns", async () => {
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
    let github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));
    pressConnect(github);
    github = await githubRowItem();
    await awaitLaunch(runtime);
    returnFromBrowser(wire);
    await waitFor(() =>
      expect(wire.attemptCalls().map((call) => call.operation)).toEqual([
        "redeem",
      ]),
    );

    view.rerender(pageAs("viewer"));
    release.resolve(undefined);

    // The claim answers while the person is a viewer: the page shows nothing.
    await watch.failed;
    expect(screen.queryByText(OTHER_USER_LINE)).toBeNull();

    view.rerender(pageAs("editor"));

    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
      "install",
    ]);
    expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);
  });

  it("shows a failure of an install restored under the viewer's page only once the role returns", async () => {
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
    // The platform delivers the browser's return to this window, which owns
    // nothing: the mount restores the stored attempt, then claims with it.
    await deliverSavedInstall({
      world,
      wire,
      runtime,
      attemptId: "55555555-5555-4555-8555-555555555555",
    });

    await watch.failed;
    expect(screen.queryByText(OTHER_USER_LINE)).toBeNull();

    view.rerender(pageAs("editor"));

    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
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
    "shows a failure that settles while the first connector read is held, once $how and the read lands",
    async ({ fresh }) => {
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
      await deliverSavedInstall({
        world,
        wire,
        runtime,
        attemptId: "66666666-6666-4666-8666-666666666666",
      });

      await watch.failed;
      expect(harness.queryClient.isFetching()).toBeGreaterThan(0);

      if (fresh) {
        view.unmount();
        render(pageAs("editor"), { wrapper: harness.Wrapper });
      } else {
        view.rerender(pageAs("editor"));
      }
      held.resolve(githubServicesAnswer(world.accounts, world));

      expect(await screen.findByText(OTHER_USER_LINE)).toBeTruthy();
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      expect(wire.prepares()).toEqual([]);
      expect(runtime.opened).toEqual([]);
    },
  );

  it("says a focused Connect visit couldn't connect after the same mismatch", async () => {
    const { harness, wire, runtime } = await mountAnswering({
      accounts: [],
      operation: "redeem",
      result: MISMATCH,
    });
    renderVisit(harness);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await awaitLaunch(runtime);

    returnFromBrowser(wire);

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(wire.prepares()).toHaveLength(1);
  });
});

describe("an older app's saved own-account attempt on the Connectors page", () => {
  it("draws nothing on GitHub's row, finishes on its receipt and leaves Connect free", async () => {
    const attemptId = "77777777-7777-4777-8777-777777777777";
    const redeemed = Promise.withResolvers<void>();
    const redeem = vi.fn((call: Parameters<typeof wireEnvelope>[0]) =>
      redeemed.promise.then(() =>
        wireEnvelope(call, { kind: "linked" }, WIRE_PHASE_ID),
      ),
    );
    const world = newWorld([]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {
        attempt: (call, operation) =>
          operation === "redeem" ? redeem(call) : null,
      },
    );
    wire.serve(attemptId, "github");
    await runtime.persist({
      environmentId: "env-a",
      provider: "github",
      attemptId,
      verifier: "E".repeat(43),
      selection: { ...githubSelection(rowOf(world)), part: "person" },
      phaseId: WIRE_PHASE_ID,
      expiresAtMs: Date.now() + 600_000,
      copies: 0,
    });
    renderPage(harness);
    act(() => {
      runtime.receive({ attemptId, receipt: RECEIPT });
    });
    await waitFor(() => expect(redeem).toHaveBeenCalledTimes(1));
    expect(ownedAttempts()).toEqual([attemptId]);

    const github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));
    expect(offeredBy(github)).toEqual(["Connect"]);
    expect(screen.queryByText(WAITING_LINE)).toBeNull();

    pressConnect(github);
    await awaitLaunch(runtime);
    expect(wire.prepares()).toHaveLength(1);
    const reads = servicesReads(harness);

    redeemed.resolve();

    await waitFor(() => expect(ownedAttempts()).not.toContain(attemptId));
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(runtime.saved().map((record) => record.attemptId)).not.toContain(
      attemptId,
    );
  });
});

describe("a failed GitHub Connect under the real configuration boundary", () => {
  const PERSONAL: CloudConfigurationTarget = { kind: "personal" };
  const TEAM: CloudConfigurationTarget = {
    kind: "team",
    environmentId: "env-a",
  };
  const MEMBERS = "/api/v3/environments/env-a/members";
  const READ_FAILED = "Couldn't read these settings.";
  const VIEWER_LINE = "You can see Acme's settings but not change them.";

  /** Personal's own row, named env-a so the page's one environment serves it. */
  const PERSONAL_ROW: EnvironmentDescriptorV11 = {
    environmentId: "env-a",
    ownerKind: "user",
    ownerId: "team-test-user",
    roomId: "room-a",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  };

  /** The team's directory row: the seat read, not this row, says the role and the handle. */
  const TEAM_ROW: EnvironmentDescriptorV11 = {
    environmentId: "env-a",
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
    effectiveRole: "viewer",
    kind: "team",
    hostCount: 1,
    providerHandle: "handle-a",
  };

  /** Answers the person's own seat read, or fails it as the degraded row does. */
  function answerSeat(
    harness: TeamPageHarness,
    seat: "editor" | "viewer" | "fails",
  ) {
    harness.cloudResponses.set(`GET ${MEMBERS}`, () =>
      seat === "fails"
        ? json(500, { code: "unavailable" })
        : json(200, { members: [], viewer: { effectiveRole: seat } }),
    );
  }

  /** The list the page reads, until a test makes its next read fail. */
  function listing(row: EnvironmentDescriptorV11) {
    const state = { fails: false };
    const read = (): EnvironmentListResponseV11 => {
      if (state.fails) throw new Error("The list read failed.");
      return { environments: [row] };
    };
    return { state, read };
  }

  async function rereadList(harness: TeamPageHarness) {
    await harness.queryClient.refetchQueries({
      queryKey: hostQueryKeys.methodScope(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
      ),
    });
  }

  /** The window's registry stays unanswered until `release`, so its ownership is unknown. */
  function holdRegistry(harness: TeamPageHarness) {
    const held = Promise.withResolvers<HostListResponse>();
    vi.spyOn(harness.auth, "fetchRegisteredHosts").mockImplementation(
      () => held.promise,
    );
    return {
      release: () => {
        held.resolve({ hosts: [] });
      },
    };
  }

  /** The page under the real boundary, on this window's own host. */
  function underBoundary(target: CloudConfigurationTarget) {
    return (
      <HostRuntimeContext.Provider
        value={{
          ...requireTeamHostBinding(),
          hostClient: requireTeamHostClient(),
          hostId: mockLocalHostEntry.hostId,
        }}
      >
        <ConfigurationSourceBoundary target={target} section="providers">
          <EnvironmentMcpServersPage />
        </ConfigurationSourceBoundary>
      </HostRuntimeContext.Provider>
    );
  }

  /** The wire answers a claim with the login-less identity mismatch, once `gate` settles. */
  function claimAnswering(gate: Promise<undefined>) {
    return {
      attempt: (call: WireCall, operation: string) =>
        operation === "redeem"
          ? gate.then(() => wireEnvelope(call, MISMATCH, WIRE_PHASE_ID))
          : null,
    };
  }

  it.each([
    { order: "the claim answers while the registry is held", claimFirst: true },
    { order: "the registry answers before the claim", claimFirst: false },
  ])(
    "shows the failed row on Personal only once the window's host is known not to be a team's, when $order",
    async ({ claimFirst }) => {
      const world = newWorld([]);
      const harness = mountGithubBoundary(world, listing(PERSONAL_ROW).read);
      const registry = holdRegistry(harness);
      const { wire, runtime } = await mountConnectorReturns(
        harness,
        claimAnswering(Promise.resolve(undefined)),
      );
      const watch = watchInstall();
      render(underBoundary(PERSONAL), { wrapper: harness.Wrapper });
      const github = await githubItem();
      const attempt = {
        world,
        wire,
        runtime,
        attemptId: "77777777-7777-4777-8777-777777777777",
      };
      if (claimFirst) {
        await deliverSavedInstall(attempt);
        await watch.failed;
        // Ownership is unknown, so Personal reads as a team computer's: the
        // claim has settled and not even its failed line shows.
        expect(screen.queryByText(OTHER_USER_LINE)).toBeNull();
        registry.release();
      } else {
        registry.release();
        await waitFor(() => expect(isTile(github)).toBe(true));
        await deliverSavedInstall(attempt);
      }

      const row = await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      expect(wire.prepares()).toEqual([]);

      pressTryAgain(row);

      await waitFor(() => expect(wire.prepares()).toHaveLength(1));
      expect(wire.prepares().map((call) => call.body.purpose)).toEqual([
        "install",
      ]);
    },
  );

  it("shows the failed row for a mismatch that answers while a failed list re-read has no role, once the re-read succeeds as editor", async () => {
    const world = newWorld([]);
    const team = listing(TEAM_ROW);
    const harness = mountGithubBoundary(world, team.read);
    answerSeat(harness, "editor");
    const claim = Promise.withResolvers<undefined>();
    const { wire, runtime } = await mountConnectorReturns(
      harness,
      claimAnswering(claim.promise),
    );
    const watch = watchInstall();
    render(underBoundary(TEAM), { wrapper: harness.Wrapper });
    const github = await githubItem();
    await waitFor(() => expect(isTile(github)).toBe(true));
    await deliverSavedInstall({
      world,
      wire,
      runtime,
      attemptId: "88888888-8888-4888-8888-888888888888",
    });
    await waitFor(() =>
      expect(wire.attemptCalls().map((call) => call.operation)).toContain(
        "redeem",
      ),
    );

    team.state.fails = true;
    await rereadList(harness);
    expect(await screen.findByText(READ_FAILED)).toBeTruthy();
    claim.resolve(undefined);
    await watch.failed;
    // A failed install refreshes the directory too. Let that read fail before repairing it.
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    // The cached descriptor still lists the team, but its role is unknown.
    expect(screen.queryByText(OTHER_USER_LINE)).toBeNull();

    team.state.fails = false;
    await rereadList(harness);

    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    expect(screen.queryByText(READ_FAILED)).toBeNull();
    expect(wire.prepares()).toEqual([]);
  });

  it("shows the failed row for a mismatch that answers on a degraded team row whose seat read failed, once the seat answers editor", async () => {
    const world = newWorld([]);
    const team = listing(TEAM_ROW);
    const harness = mountGithubBoundary(world, team.read);
    answerSeat(harness, "fails");
    const { wire, runtime } = await mountConnectorReturns(
      harness,
      claimAnswering(Promise.resolve(undefined)),
    );
    const watch = watchInstall();
    render(underBoundary(TEAM), { wrapper: harness.Wrapper });
    await githubItem();
    // The row lists as a viewer with no provider handle.
    expect(await screen.findByText(VIEWER_LINE)).toBeTruthy();
    await deliverSavedInstall({
      world,
      wire,
      runtime,
      attemptId: "99999999-9999-4999-8999-999999999999",
    });
    await watch.failed;
    expect(screen.queryByText(OTHER_USER_LINE)).toBeNull();

    answerSeat(harness, "editor");
    await rereadList(harness);

    await failedRow(OTHER_USER_LINE, FAILED_ACTIONS);
    expect(screen.queryByText(VIEWER_LINE)).toBeNull();
    expect(wire.prepares()).toEqual([]);
  });
});
