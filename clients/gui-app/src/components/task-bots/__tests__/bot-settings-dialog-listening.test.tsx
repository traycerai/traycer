/**
 * `openBotListening`: the bot's settings opened on Channels with what it hears
 * beside them.
 */
import { fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { TEAMS_PAGE_STATES } from "@/__tests__/browser/bot-teams-app-states";
import {
  DISABLED_SLACK,
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { placesPage } from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  openBotListening,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BOT_ID,
  EPIC_ID,
  mountDialog,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";

setupDialogChannelsHooks();

function listeningServer(): Server {
  return createServer({
    channels: [DISABLED_SLACK],
    slackApp: {
      state: "connected",
      installKey: "22222222-2222-4222-8222-222222222222",
      name: "Triage Bot",
      openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
    },
    teamsApp: TEAMS_PAGE_STATES.on.app,
    places: placesPage({}),
  });
}

function showTab(name: string): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}

describe("opening a bot's listening", () => {
  it.each([
    {
      provider: "slack" as const,
      panel: "Listening in Slack",
      other: "Listening in Teams",
      row: "Slack",
    },
    {
      provider: "teams" as const,
      panel: "Listening in Teams",
      other: "Listening in Slack",
      row: "Teams settings",
    },
  ])(
    "opens Channels with $panel, once",
    async ({ provider, panel, other, row }) => {
      const user = userEvent.setup();
      mountDialog(listeningServer(), "user-1", false, () => {
        openBotListening(EPIC_ID, BOT_ID, provider, document.body);
      });
      await screen.findByRole("dialog", { name: panel });
      expect(screen.queryByRole("dialog", { name: other })).toBeNull();
      expect(
        screen
          .getByRole("tab", { name: "Channels", hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");

      await user.click(screen.getByRole("button", { name: `Close ${panel}` }));
      showTab("Profile");
      showTab("Channels");

      await screen.findByRole("button", { name: row });
      expect(screen.queryByRole("dialog", { name: panel })).toBeNull();
    },
  );

  it("does nothing while the bot's settings are already open", () => {
    mountDialog(listeningServer(), "user-1", false, () => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
      openBotListening(EPIC_ID, BOT_ID, "slack", document.body);
    });

    expect(
      screen
        .getByRole("tab", { name: "Profile" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(useBotSettingsDialogStore.getState().target?.listening).toBe(
      undefined,
    );
  });
});
