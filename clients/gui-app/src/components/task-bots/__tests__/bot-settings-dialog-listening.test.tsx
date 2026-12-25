/**
 * `openBotListening`: the bot's settings opened on Channels with what it hears
 * beside them.
 */
import { fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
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

const PANEL = "Listening in Slack";

function listeningServer(): Server {
  return createServer({
    channels: [DISABLED_SLACK],
    slackApp: {
      state: "connected",
      installKey: "22222222-2222-4222-8222-222222222222",
      name: "Triage Bot",
      openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
    },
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
  it("opens Channels with the panel, once", async () => {
    const user = userEvent.setup();
    mountDialog(listeningServer(), "user-1", false, () => {
      openBotListening(EPIC_ID, BOT_ID, "slack", document.body);
    });
    await screen.findByRole("dialog", { name: PANEL });
    expect(
      screen
        .getByRole("tab", { name: "Channels", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");

    await user.click(screen.getByRole("button", { name: `Close ${PANEL}` }));
    showTab("Profile");
    showTab("Channels");

    await screen.findByRole("button", { name: "Slack" });
    expect(screen.queryByRole("dialog", { name: PANEL })).toBeNull();
  });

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
