import {
  CHANGED_LINE,
  MOVED_SELECTION_VERSION,
  accountItem,
  answerEnvironmentB,
  environmentARead,
  json,
  mountGithub,
  newWorld,
  posts,
} from "./environment-connectors-github-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_PATHS,
  GITHUB_RETURN_PATHS,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
  chooseDisconnect,
  githubAccount,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  ACCESS_LINE,
  CUSTOM_NAME,
  MOVED_AT,
  LIST_CHANGED_LINE,
  SERVICES_READ,
  answerWith,
  holdNext,
  mountSettings,
  openSettings,
  prepareRoute,
  press,
  rereadServices,
  settled,
  slackServiceRow,
  startRoute,
  type HeldAnswer,
} from "./environment-connectors-plain-row-support";
import { wireRefusal } from "./connector-return-runtime-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { chooseTrouble, connectorNamed } from "./connector-list-test-support";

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
      button: "Add account",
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
        await chooseTrouble("Slack", "Copy link");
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

        expect(
          await screen.findByText("Finish connecting in your browser"),
        ).toBeTruthy();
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
    await waitFor(() => connectorNamed("Discord"));
    const restore = answerWith(harness, SERVICES_READ, json(500, {}));
    await rereadServices(harness);
    expect(environmentARead(harness).state.status).toBe("error");
    restore();

    await press("Discord", "Connect");

    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    expect(wire.starts()).toHaveLength(1);
    expect(screen.queryByText(LIST_CHANGED_LINE)).toBeNull();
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
    await waitFor(() => connectorNamed("Slack"));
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
      expect(await waitFor(() => connectorNamed("Discord"))).toBeTruthy();
    },
  );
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
    await waitFor(() => connectorNamed(CUSTOM_NAME));
    const prepare = holdNext(harness, prepareRoute("mcp"));
    await press(CUSTOM_NAME, "Connect");
    await prepare.asked();

    await press("Slack", "Disconnect for Acme");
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
    const path = GITHUB_PATHS.disconnect(githubAccount(1, {}).linkId);
    const world = newWorld([githubAccount(1, {})]);
    const harness = mountGithub(world, "editor", [], []);
    answerEnvironmentB(harness, world);
    openSettings(harness);
    await waitFor(() => connectorNamed("GitHub"));
    const scope = connectorNamed("GitHub");
    const reread = holdNext(harness, SERVICES_READ);
    void rereadServices(harness);
    await reread.asked();
    world.selectionVersion = MOVED_SELECTION_VERSION;

    await withHeldConnectorNotifications(async () => {
      await landReread(harness, reread);
      chooseDisconnect(accountItem(scope, "octo-1"));
      confirmDisconnect();
    });

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    await settled(harness);
    expect(posts(harness, path)).toEqual([]);
  });
});
