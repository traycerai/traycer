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
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { selectedPart } from "@/components/settings/environment/connector-selection";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  GITHUB_PATHS,
  GITHUB_RETURN_PATHS,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
  githubAccount,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  ACCESS_DENIED,
  ACCESS_LINE,
  CUSTOM_NAME,
  FIRST_AT,
  MOVED_AT,
  REFUSED_LINE,
  SERVICES_READ,
  answerWith,
  holdNext,
  mountSettings,
  openSettings,
  prepareRoute,
  press,
  requireSingleItem,
  rereadServices,
  settled,
  slackRow,
  slackServiceRow,
  startRoute,
  type HeldAnswer,
} from "./environment-connectors-plain-row-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const SERVERS_READ = `GET ${MCP_SERVERS_PATH}`;
const SAVED_ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";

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

/** Releases a held list reread and waits until its answer replaced the one on screen. */
async function landReread(harness: TeamPageHarness, reread: HeldAnswer) {
  const read = environmentARead(harness);
  const before = read.state.dataUpdateCount;
  reread.release(null);
  await waitFor(() =>
    expect(read.state.dataUpdateCount).toBeGreaterThan(before),
  );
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

  it("doesn't bring Slack's cleared line back when a later read of the list fails", async () => {
    const { harness, services, servers } = await refuseOnce("Slack", "slack");
    services.release(null);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
    servers.release(null);
    await within(requireSingleItem("Slack")).findByText(REFUSED_LINE);
    await settled(harness);

    answerWith(harness, SERVERS_READ, json(500, {}));
    await act(() =>
      harness.queryClient.refetchQueries({
        predicate: ({ queryKey }) =>
          queryKey.includes("environment.configuration.mcpServers.list"),
      }),
    );

    expect(
      await screen.findByText(/^Couldn't read .* MCP servers\.$/),
    ).toBeTruthy();
    expect(screen.queryByText(REFUSED_LINE)).toBeNull();
  });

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

describe("a Disconnect cancelled while another Connect is in the browser", () => {
  it("still opens the token form when that Connect is then refused", async () => {
    const { harness } = await mountSettings({});
    // Slack's events are connected, so its row offers Disconnect.
    answerWith(
      harness,
      SERVICES_READ,
      json(200, {
        connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, true)],
      }),
    );
    openSettings(harness);
    await waitFor(() => requireSingleItem(CUSTOM_NAME));
    const prepare = holdNext(harness, prepareRoute("mcp"));
    await press(CUSTOM_NAME, "Connect");
    await prepare.asked();

    await press("Slack", "Disconnect");
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    prepare.release(wireRefusal(409, "oauth_client_unconfigured", null));

    expect(
      within(await screen.findByRole("dialog")).getByText(
        "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.",
      ),
    ).toBeTruthy();
  });
});

describe("a GitHub removal on a list that was replaced", () => {
  it("refuses Disconnect without sending it", async () => {
    const button = "Disconnect octo-1";
    const path = GITHUB_PATHS.disconnect(githubAccount(1, {}).linkId);
    const world = newWorld([githubAccount(1, {})]);
    const harness = mountGithub(world, "editor", [], []);
    answerEnvironmentB(harness, world);
    openSettings(harness);
    await waitFor(() => requireSingleItem("GitHub"));
    const scope = requireSingleItem("GitHub");
    const reread = holdNext(harness, SERVICES_READ);
    void rereadServices(harness);
    await reread.asked();
    world.selectionVersion = MOVED_SELECTION_VERSION;

    await withHeldConnectorNotifications(async () => {
      await landReread(harness, reread);
      fireEvent.click(within(scope).getByRole("button", { name: button }));
      confirmDisconnect();
    });

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    await settled(harness);
    expect(posts(harness, path)).toEqual([]);
  });
});
