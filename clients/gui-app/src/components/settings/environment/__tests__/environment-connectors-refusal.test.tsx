import {
  CHANGED_LINE,
  MOVED_SELECTION_VERSION,
  RECEIPT,
  answerEnvironmentB,
  environmentARead,
  json,
  mountGithub,
  newWorld,
  posts,
  spinners,
} from "./environment-connectors-github-test-support";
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
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { selectedPart } from "@/components/settings/environment/connector-selection";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_PATHS,
  GITHUB_RETURN_PATHS,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  githubAccount,
  githubRow,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import { EnvironmentBPerson } from "./environment-connectors-github-probes";
import {
  catalogueEntryById,
  expectPlainConnectRow,
  mountEnvPage,
  requireSingleItem,
  serverDeclaration,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import {
  controlTeamSignIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const REFUSED_LINE = "This connector changed. Try again.";
const ACCESS_LINE = /Couldn't read/u;
const ACCESS_DENIED = wireRefusal(403, "forbidden", null);
const SERVICES_READ = `GET ${CONNECTOR_SERVICES_PATH}`;
const SERVERS_READ = `GET ${MCP_SERVERS_PATH}`;
const CUSTOM_NAME = "my-tools";
const CUSTOM_SERVER_ID = "33333333-3333-4333-8333-333333333333";
const SAVED_ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";
const FIRST_AT = "2026-12-12T09:00:00.000Z";
const MOVED_AT = "2026-12-12T09:05:00.000Z";

const discordRow: EnvironmentConnectorSummary = {
  catalogueId: "discord",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

function prepareRoute(provider: string): string {
  return `POST ${GITHUB_RETURN_PATHS.prepare.replace("github", provider)}`;
}

function startRoute(provider: string): string {
  return `POST ${GITHUB_RETURN_PATHS.start.replace("github", provider)}`;
}

/** When Slack and the hand-added connector last changed, as every read answers it. */
interface World {
  updatedAt: string;
}

function slackRow(world: World): EnvironmentConnectorSummary {
  return {
    ...slackServiceRow(SELECTED_TOOLS_SERVER_ID, false),
    actionSnapshot: {
      tools: {
        serverId: SELECTED_TOOLS_SERVER_ID,
        updatedAt: world.updatedAt,
      },
      install: null,
    },
  };
}

/** Settings over Slack, Discord, GitHub and a hand-added connector, on the real connect-return runtime. */
async function mountSettings(overrides: Partial<ConnectorReturnWireOptions>) {
  const world: World = { updatedAt: FIRST_AT };
  const declared = [
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "slack",
      catalogueEntryById("slack").url,
      null,
    ),
    serverDeclaration(
      CUSTOM_SERVER_ID,
      CUSTOM_NAME,
      "https://mcp.example.test/mcp",
      null,
    ),
  ];
  const harness = mountEnvPage({
    servers: () => declared,
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: declared.map((server) => ({
        ...startedOAuthAuthnServer(server),
        updatedAt: Date.parse(world.updatedAt),
      })),
    }),
    services: () => ({
      connectors: [
        slackRow(world),
        discordRow,
        githubRow([githubAccount(1, {})], false),
      ],
    }),
  });
  // Rows outlive a closed page as in the app's cache window, and a failed read retries at once.
  harness.queryClient.setQueryDefaults(
    connectorServicesEnvironmentKey("env-a"),
    { gcTime: Infinity, retryDelay: 0 },
  );
  answerEnvironmentB(harness, newWorld([]));
  const signIn = controlTeamSignIn(harness);
  const returns = await mountConnectorReturns(harness, overrides);
  return { world, harness, signIn, ...returns };
}

/** Settings beside another environment's reader, so closing it isn't the last services listener leaving. */
function openSettings(harness: TeamPageHarness) {
  const tree = (open: boolean) => (
    <>
      {open ? <EnvironmentMcpServersPage /> : null}
      <EnvironmentBPerson />
    </>
  );
  const view = render(tree(true), { wrapper: harness.Wrapper });
  return {
    close: () => view.rerender(tree(false)),
    reopen: () => view.rerender(tree(true)),
  };
}

interface HeldAnswer {
  readonly asked: () => Promise<void>;
  /** Answers with `answer`, or as the route would now for null. */
  readonly release: (answer: EnvironmentTransportAnswer | null) => void;
}

/** Holds the next request to `route`; the ones after it are answered as before. */
function holdNext(harness: TeamPageHarness, route: string): HeldAnswer {
  const served = harness.cloudResponses.get(route);
  if (served === undefined) throw new Error(`${route} is not served.`);
  let arrived = false;
  const answer = Promise.withResolvers<EnvironmentTransportAnswer | null>();
  harness.cloudResponses.set(route, async (request) => {
    harness.cloudResponses.set(route, served);
    arrived = true;
    const chosen = await answer.promise;
    // The route still runs, so the wire records the request either way.
    const usual = await served(request);
    return chosen ?? usual;
  });
  return {
    asked: () => waitFor(() => expect(arrived).toBe(true)),
    release: answer.resolve,
  };
}

/** Holds every request to `route` until the returned release. */
function holdAll(harness: TeamPageHarness, route: string): () => void {
  const served = harness.cloudResponses.get(route);
  if (served === undefined) throw new Error(`${route} is not served.`);
  const open = Promise.withResolvers<void>();
  harness.cloudResponses.set(route, async (request) => {
    await open.promise;
    return served(request);
  });
  return open.resolve;
}

/** Answers every request to `route` with `answer` until the returned restore. */
function answerWith(
  harness: TeamPageHarness,
  route: string,
  answer: EnvironmentTransportAnswer,
): () => void {
  const served = harness.cloudResponses.get(route);
  if (served === undefined) throw new Error(`${route} is not served.`);
  harness.cloudResponses.set(route, () => answer);
  return () => void harness.cloudResponses.set(route, served);
}

/** Releases a held list reread and waits until its answer replaced the one on screen. */
async function landReread(harness: TeamPageHarness, reread: HeldAnswer) {
  const read = environmentARead(harness);
  const before = read.state.dataUpdateCount;
  reread.release(null);
  await waitFor(() =>
    expect(read.state.dataUpdateCount).toBeGreaterThan(before),
  );
}

async function rereadServices(harness: TeamPageHarness): Promise<void> {
  await act(() =>
    harness.queryClient.invalidateQueries({
      queryKey: connectorServicesEnvironmentKey("env-a"),
    }),
  );
}

/** Every press and every refresh it started has finished. */
async function settled(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => {
    expect(harness.queryClient.isMutating()).toBe(0);
    expect(harness.queryClient.isFetching()).toBe(0);
  });
}

async function press(row: string, button: string): Promise<void> {
  const control = await waitFor(() => {
    const found = within(requireSingleItem(row)).getByRole("button", {
      name: button,
    });
    expect(found).toHaveProperty("disabled", false);
    return found;
  });
  fireEvent.click(control);
}

describe("Connect on one service while another one's change is reread", () => {
  describe.each([
    {
      target: "Discord",
      provider: "discord",
      row: "Discord",
      button: "Connect",
    },
    {
      target: "a GitHub install",
      provider: "github",
      row: "GitHub",
      button: "Connect another account",
    },
    {
      target: "a GitHub person link",
      provider: "github",
      row: "GitHub",
      button: "Link my account",
    },
  ])("$target", ({ provider, row, button }) => {
    it.each([
      { moment: "before the press, not yet rendered", route: null },
      { moment: "during its service read", route: SERVICES_READ },
      {
        moment: "during its capability read",
        route: `GET ${GITHUB_RETURN_PATHS.capabilities}`,
      },
      {
        moment: "during its start",
        route: startRoute(provider),
      },
      { moment: "after its start answered", route: "launch" },
    ])(
      "starts once with no line after Slack's Cancel when the reread lands $moment",
      async ({ route }) => {
        let launch = Promise.resolve();
        const { world, harness, wire, runtime } = await mountSettings({
          launch: () => launch,
        });
        openSettings(harness);
        await press("Slack", "Connect");
        await press("Slack", "Copy link");
        const reread = holdNext(harness, SERVICES_READ);
        await press("Slack", "Cancel");
        await reread.asked();
        world.updatedAt = MOVED_AT;

        if (route === null) {
          await withHeldConnectorNotifications(async () => {
            await landReread(harness, reread);
            await press(row, button);
            await waitFor(() => expect(runtime.opened).toHaveLength(2));
          });
        } else if (route === "launch") {
          const held = Promise.withResolvers<void>();
          launch = held.promise;
          await press(row, button);
          await waitFor(() => expect(runtime.opened).toHaveLength(2));
          await landReread(harness, reread);
          held.resolve();
        } else {
          const held = holdNext(harness, route);
          await press(row, button);
          await held.asked();
          await landReread(harness, reread);
          held.release(null);
        }

        expect(await screen.findByText(`Waiting for ${row}`)).toBeTruthy();
        await settled(harness);
        expect(runtime.opened).toHaveLength(2);
        expect(
          wire.starts().filter((call) => call.provider === provider),
        ).toHaveLength(1);
        expect(screen.queryByRole("alert")).toBeNull();
      },
    );
  });

  it("starts Discord after a background reread failed with a 500 while the rows still show", async () => {
    const { harness, wire, runtime } = await mountSettings({});
    openSettings(harness);
    await waitFor(() => requireSingleItem("Discord"));
    const restore = answerWith(harness, SERVICES_READ, json(500, {}));
    await rereadServices(harness);
    expect(environmentARead(harness).state.status).toBe("error");
    restore();

    await press("Discord", "Connect");

    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    expect(wire.starts()).toHaveLength(1);
    expect(screen.queryByText(REFUSED_LINE)).toBeNull();
  });
});

describe("a Connect that fails after Settings closed", () => {
  /** Slack's `route` answers `refusal` once the page is gone, then the page opens on a held read. */
  async function failWhileClosed(
    route: string,
    refusal: EnvironmentTransportAnswer,
  ) {
    const settings = await mountSettings({});
    const { harness } = settings;
    const page = openSettings(harness);
    await waitFor(() => requireSingleItem("Slack"));
    const sent = holdNext(harness, route);
    await press("Slack", "Connect");
    await sent.asked();
    page.close();
    sent.release(refusal);
    await settled(harness);
    const reread = holdNext(harness, SERVICES_READ);
    page.reopen();
    await reread.asked();
    return { ...settings, reread };
  }

  it("leaves Discord's Connect working when the failure is an ordinary one", async () => {
    const { runtime } = await failWhileClosed(
      startRoute("slack"),
      wireRefusal(503, "broker_unavailable", null),
    );

    expect(screen.queryByText(ACCESS_LINE)).toBeNull();
    await press("Discord", "Connect");
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
  });

  it.each([
    { call: "prepare", route: prepareRoute("slack") },
    { call: "start", route: startRoute("slack") },
  ])(
    "offers no service when its $call was denied access, until a read succeeds",
    async ({ route }) => {
      const { reread } = await failWhileClosed(
        route,
        wireRefusal(403, "environment_action_forbidden", null),
      );

      expect(await screen.findByText(ACCESS_LINE)).toBeTruthy();
      expect(screen.queryByText("Discord")).toBeNull();

      reread.release(null);
      expect(await waitFor(() => requireSingleItem("Discord"))).toBeTruthy();
    },
  );
});

describe("a Connect whose sign-in, access or page goes away mid-start", () => {
  describe.each([
    { stage: "its service read", route: SERVICES_READ, starts: 0 },
    { stage: "its start", route: startRoute("slack"), starts: 1 },
  ])("during $stage", ({ route, starts }) => {
    it.each(["the sign-in changes", "access is lost", "the page closes"])(
      "opens nothing and leaves no line when %s",
      async (cause) => {
        const { harness, signIn, wire, runtime } = await mountSettings({});
        const page = openSettings(harness);
        await waitFor(() => requireSingleItem("Slack"));
        const held = holdNext(harness, route);
        await press("Slack", "Connect");
        await held.asked();

        if (cause === "the sign-in changes") signIn.switchTo("another-user");
        else if (cause === "the page closes") page.close();
        else {
          answerWith(harness, SERVICES_READ, ACCESS_DENIED);
          await rereadServices(harness);
          expect(await screen.findByText(ACCESS_LINE)).toBeTruthy();
        }
        held.release(null);
        await settled(harness);

        expect(runtime.opened).toEqual([]);
        expect(wire.starts()).toHaveLength(starts);
        // Only a start the server already took has anything to cancel.
        expect(wire.attemptCalls().map((call) => call.operation)).toEqual(
          starts === 1 && cause !== "the sign-in changes" ? ["cancel"] : [],
        );
        if (cause === "the page closes") {
          page.reopen();
          expectPlainConnectRow(
            await waitFor(() => requireSingleItem("Slack")),
            "Slack",
          );
        }
        expect(screen.queryByText(REFUSED_LINE)).toBeNull();
      },
    );
  });

  it("shows the line when the same person's session refreshes during its service read", async () => {
    const { harness, wire, runtime } = await mountSettings({});
    openSettings(harness);
    await waitFor(() => requireSingleItem("Slack"));
    const read = holdNext(harness, SERVICES_READ);
    await press("Slack", "Connect");
    await read.asked();

    await runtime.refreshSession();
    read.release(null);

    expect(await screen.findByText(REFUSED_LINE)).toBeTruthy();
    expect(wire.prepares()).toEqual([]);
  });

  it("keeps the changed line for a service that really changed while the page closed", async () => {
    const { world, harness, wire } = await mountSettings({});
    const page = openSettings(harness);
    await waitFor(() => requireSingleItem("Slack"));
    const start = holdNext(harness, startRoute("slack"));
    await press("Slack", "Connect");
    await start.asked();
    world.updatedAt = MOVED_AT;
    page.close();
    start.release(wireRefusal(409, "revision_conflict", null));
    await settled(harness);

    page.reopen();

    expect(
      await within(await waitFor(() => requireSingleItem("Slack"))).findByText(
        REFUSED_LINE,
      ),
    ).toBeTruthy();
    expect(wire.starts()).toHaveLength(1);
  });
});

describe("the reread before a changed connector's line", () => {
  const rows = [
    // The services list builds a service's row, the connector list a hand-added one's.
    { row: "Slack", provider: "slack", decides: SERVICES_READ },
    { row: CUSTOM_NAME, provider: "mcp", decides: SERVERS_READ },
  ];

  /** Presses Connect on `row`, whose prepare is refused once, with both list rereads held. */
  async function refuseOnce(row: string, provider: string) {
    const settings = await mountSettings({});
    const { harness, world } = settings;
    const page = openSettings(harness);
    await waitFor(() => requireSingleItem(row));
    const prepare = holdNext(harness, prepareRoute(provider));
    await press(row, "Connect");
    await prepare.asked();
    const services = holdNext(harness, SERVICES_READ);
    const servers = holdNext(harness, SERVERS_READ);
    world.updatedAt = MOVED_AT;
    prepare.release(wireRefusal(409, "revision_conflict", null));
    await services.asked();
    await servers.asked();
    return { ...settings, page, services, servers };
  }

  /** The row waits: a spinner, no line, and nothing left to press but its own details. */
  function expectRereading(name: string): void {
    const item = requireSingleItem(name);
    expect(spinners(item)).toHaveLength(1);
    expect(within(item).queryByRole("alert")).toBeNull();
    expect(
      within(item)
        .queryAllByRole("button")
        .filter((button) => !button.hasAttribute("aria-expanded")),
    ).toEqual([]);
  }

  it.each(rows)(
    "shows $row only a spinner until both lists landed, then the line, and one press starts from the new snapshot",
    async ({ row, provider, decides }) => {
      const { harness, wire, runtime, services, servers } = await refuseOnce(
        row,
        provider,
      );
      const [early, late] =
        decides === SERVICES_READ ? [servers, services] : [services, servers];
      expectRereading(row);
      act(() =>
        runtime.receive({
          attemptId: wire.prepares()[0].attemptId ?? "",
          receipt: RECEIPT,
        }),
      );

      early.release(null);
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
      expectRereading(row);

      late.release(null);
      expect(
        await within(requireSingleItem(row)).findByText(REFUSED_LINE),
      ).toBeTruthy();
      expect(spinners(requireSingleItem(row))).toEqual([]);
      expect(wire.attemptCalls()).toEqual([]);

      await press(row, "Connect");
      await waitFor(() => expect(runtime.opened).toHaveLength(1));
      expect(wire.prepares().map((call) => call.body.selection)).toMatchObject([
        { actionSnapshot: { tools: { updatedAt: FIRST_AT } } },
        { actionSnapshot: { tools: { updatedAt: MOVED_AT } } },
      ]);
      expect(screen.queryByText(REFUSED_LINE)).toBeNull();
    },
  );

  it.each(rows)(
    "keeps $row waiting when Discord's Connect replaces the connector list read, until the newer read answers",
    async ({ row, provider }) => {
      const { harness, wire, runtime, services, servers } = await refuseOnce(
        row,
        provider,
      );
      services.release(null);
      const newer = holdNext(harness, SERVERS_READ);
      await press("Discord", "Connect");
      await newer.asked();
      servers.release(null);
      await screen.findByText("Waiting for Discord");
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
      expectRereading(row);

      newer.release(null);
      expect(
        await within(requireSingleItem(row)).findByText(REFUSED_LINE),
      ).toBeTruthy();
      await press(row, "Connect");
      await waitFor(() => expect(runtime.opened).toHaveLength(2));
      expect(
        wire
          .prepares()
          .filter((call) => call.provider === provider)
          .at(-1)?.body.selection,
      ).toMatchObject({ actionSnapshot: { tools: { updatedAt: MOVED_AT } } });
    },
  );

  it.each(rows)(
    "shows $row's line after its list failed to reread",
    async ({ row, provider, decides }) => {
      const { harness, services, servers } = await refuseOnce(row, provider);
      const failed = json(500, {});
      answerWith(harness, decides, failed);
      services.release(decides === SERVICES_READ ? failed : null);
      servers.release(decides === SERVERS_READ ? failed : null);

      expect(await screen.findByText(REFUSED_LINE)).toBeTruthy();
      await settled(harness);
      expect(screen.getAllByText(REFUSED_LINE)).toHaveLength(1);
      expect(spinners(document.body)).toEqual([]);
    },
  );

  it.each(rows)(
    "lets $row start again after the page closed during the reread",
    async ({ row, provider }) => {
      const { harness, runtime, page, services, servers } = await refuseOnce(
        row,
        provider,
      );
      page.close();
      services.release(null);
      servers.release(null);
      await settled(harness);

      page.reopen();

      expect(await screen.findByText(REFUSED_LINE)).toBeTruthy();
      await press(row, "Connect");
      await waitFor(() => expect(runtime.opened).toHaveLength(1));
    },
  );

  it.each(rows)(
    "shows only the page's own message for $row when both lists are denied",
    async ({ row, provider }) => {
      const { harness, services, servers } = await refuseOnce(row, provider);
      answerWith(harness, SERVICES_READ, ACCESS_DENIED);
      answerWith(harness, SERVERS_READ, ACCESS_DENIED);
      services.release(ACCESS_DENIED);
      servers.release(ACCESS_DENIED);
      await settled(harness);

      expect(await screen.findByText(ACCESS_LINE)).toBeTruthy();
      expect(screen.queryByText(REFUSED_LINE)).toBeNull();
      expect(screen.queryByText(row)).toBeNull();
    },
  );

  it("blocks nobody while a restored attempt rereads", async () => {
    const { world, harness, wire, runtime } = await mountSettings({
      attempt: (call, operation) =>
        call.attemptId === SAVED_ATTEMPT_ID && operation === "status"
          ? wireEnvelope(
              call,
              { kind: "refused", code: "revision_conflict", reason: null },
              WIRE_PHASE_ID,
            )
          : null,
    });
    wire.serve(SAVED_ATTEMPT_ID, "slack");
    await runtime.persist({
      environmentId: "env-a",
      provider: "slack",
      attemptId: SAVED_ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: selectedPart(slackRow(world), false),
      phaseId: WIRE_PHASE_ID,
      expiresAtMs: Date.now() + 600_000,
      copies: 0,
    });
    openSettings(harness);
    await waitFor(() => requireSingleItem("Slack"));
    const status = holdNext(
      harness,
      `POST ${GITHUB_RETURN_PATHS.status(SAVED_ATTEMPT_ID)}`,
    );
    // The app restores its saved attempts each time the sign-in is confirmed.
    act(() => useAuthStore.setState({ status: "unverified" }));
    act(() => useAuthStore.setState({ status: "signed-in" }));
    await status.asked();
    await waitFor(() => requireSingleItem("Slack"));
    const releaseServers = holdAll(harness, SERVERS_READ);
    status.release(null);
    await waitFor(() => expectRereading("Slack"));

    await press("Discord", "Connect");
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    const { attemptId } = wire.starts()[0];
    await screen.findByText("Waiting for Discord");
    act(() =>
      runtime.receive({ attemptId: attemptId ?? "", receipt: RECEIPT }),
    );
    await waitFor(() =>
      expect(wire.attemptCalls().map((call) => call.operation)).toContain(
        "redeem",
      ),
    );

    releaseServers();
    expect(
      await within(requireSingleItem("Slack")).findByText(REFUSED_LINE),
    ).toBeTruthy();
  });
});

describe("a GitHub removal on a list that was replaced", () => {
  it.each([
    {
      button: "Disconnect octo-1",
      path: GITHUB_PATHS.disconnect(githubAccount(1, {}).linkId),
    },
    { button: "Unlink", path: GITHUB_PATHS.unlink },
  ])("refuses $button without sending it", async ({ button, path }) => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    answerEnvironmentB(harness, world);
    openSettings(harness);
    await waitFor(() => requireSingleItem("GitHub"));
    // Unlink sends from its confirmation, which opens before the list moves.
    if (button === "Unlink") await press("GitHub", button);
    const scope =
      button === "Unlink"
        ? await screen.findByRole("dialog")
        : requireSingleItem("GitHub");
    const reread = holdNext(harness, SERVICES_READ);
    void rereadServices(harness);
    await reread.asked();
    world.selectionVersion = MOVED_SELECTION_VERSION;

    await withHeldConnectorNotifications(async () => {
      await landReread(harness, reread);
      fireEvent.click(within(scope).getByRole("button", { name: button }));
    });

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    await settled(harness);
    expect(posts(harness, path)).toEqual([]);
  });
});
