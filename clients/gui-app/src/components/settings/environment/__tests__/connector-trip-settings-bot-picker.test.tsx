import {
  EPIC,
  BOT,
  OTHER_BOT,
  RELEASE_BOT,
  settings,
  page,
  stored,
  connectWithNothingTyped,
  pickInSettings,
  openBot,
  toSentry,
  connectButton,
  waitForSentryPage,
  connectFromBot,
  windowShown,
  slackAdds,
  askForOtherBot,
  otherWindow,
  unsavedQuestion,
  answerUnsaved,
} from "./connector-trip-support";
import { taskHandle } from "./bot-over-settings-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { DISABLED_SLACK } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { HOST_ID } from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { ALERTS } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { connectorNamed } from "./connector-list-test-support";
import { TEAM_TEST_VIEWER } from "./team-configuration-test-support";

describe("Settings while a bot is connecting", () => {
  it("brings a Settings left behind forward to ask about unsaved text", async () => {
    page.openedFrom = "settings";
    await connectFromBot();
    expect(windowShown()).toBe(false);
    act(() => settings.setState({ open: "behind" }));

    askForOtherBot();

    await waitFor(() => expect(unsavedQuestion()).not.toBeNull());
    expect(settings.getState().open).toBe(true);
  });

  it("keeps Edit and Add a bot enabled in Settings while a window is aside", async () => {
    page.listsBot = true;
    await connectFromBot();

    for (const name of ["Edit Release Bot", "Add a bot"])
      expect(
        screen.getByRole("button", { name }).getAttribute("aria-disabled"),
      ).toBeNull();
  });

  it("opens a bot picked in Settings over Settings after Discard", async () => {
    const bot = await connectFromBot();
    // A task held for Settings is held on the computer the fixture makes ready.
    handleHostIds.set(taskHandle(), HOST_ID);

    act(() => pickInSettings(OTHER_BOT, "Release Bot"));
    await answerUnsaved(bot.user, "Discard");
    act(bot.readChats);

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(true);
    expect(useBotSettingsDialogStore.getState().target?.holderId).toBeDefined();
  });

  async function pickForSlack(user: UserEvent, name: string): Promise<void> {
    await user.click(screen.getByRole("button", { name: "Add bot to Slack" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  }

  it("opens a bot picked for Slack in its task, adding it, when nothing is unsaved", async () => {
    page.offersSlack = true;
    const bot = await connectWithNothingTyped();

    await pickForSlack(bot.user, "Release Bot");

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    expect(unsavedQuestion()).toBeNull();
    await waitFor(() => expect(slackAdds(bot)).toEqual([OTHER_BOT]));
  });

  it("asks about unsaved text before a bot picked for Slack opens", async () => {
    page.offersSlack = true;
    const bot = await connectFromBot();

    await pickForSlack(bot.user, "Release Bot");
    await answerUnsaved(bot.user, "Discard");

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    await waitFor(() => expect(slackAdds(bot)).toEqual([OTHER_BOT]));
  });

  it("starts the Slack add for the bot whose own window is aside", async () => {
    page.offersSlack = true;
    const bot = await connectWithNothingTyped();

    await pickForSlack(bot.user, "Triage Bot");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    await waitFor(() => expect(slackAdds(bot)).toEqual([BOT]));
  });

  it("opens a bot picked for a webhook in its task, adding one, when nothing is unsaved", async () => {
    const bot = await connectWithNothingTyped();
    act(() => {
      warmTask(EPIC, [
        chatProjection(OTHER_BOT, {
          title: RELEASE_BOT.title,
          userId: TEAM_TEST_VIEWER,
          hostId: "host-a",
          chatKind: "bot",
        }),
      ]).store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: true,
        permissionRole: "owner",
      });
    });

    const webhook = await waitFor(() => connectorNamed("Webhook"));
    await bot.user.click(within(webhook).getByRole("button"));
    const list = await screen.findByRole("dialog", {
      name: "Which bot should get the webhook?",
    });
    await bot.user.click(
      within(list).getByRole("button", { name: /Release Bot/u }),
    );

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    expect(
      await screen.findByRole("textbox", { name: "What to do" }),
    ).toBeTruthy();
  });

  it("lets go of the other bot's row on Keep editing over a webhook's text", async () => {
    stored.webhooks = [ALERTS];
    const release = vi.fn();
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    const connect = await connectButton();
    const row = await screen.findByRole("region", { name: "Alerts" });
    await bot.user.click(within(row).getByRole("button", { name: "Alerts" }));
    fireEvent.change(within(row).getByRole("textbox", { name: "What to do" }), {
      target: { value: "Half typed" },
    });
    await bot.user.click(connect);
    await waitForSentryPage();

    act(() => openBotSettings(EPIC, OTHER_BOT, null, release));
    const question = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    expect(release).not.toHaveBeenCalled();
    await bot.user.click(
      within(question).getByRole("button", { name: "Keep editing" }),
    );

    await waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(windowShown()).toBe(true);
    expect(otherWindow()).toBeNull();
  });
});
