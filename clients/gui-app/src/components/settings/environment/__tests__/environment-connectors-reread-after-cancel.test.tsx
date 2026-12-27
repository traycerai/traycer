import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  GITHUB_RETURN_PATHS,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  MOVED_AT,
  SERVICES_READ,
  holdNext,
  mountSettings,
  openSettings,
  press,
  settled,
  startRoute,
  landReread,
} from "./environment-connectors-plain-row-support";
import { chooseTrouble } from "./connector-list-test-support";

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
      button: "Use another account",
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
});
